// The map a repository commits: one root file whose components link to the
// files holding their parts, joined into a single model.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseMapModel } from "../src/map/model.js";
import { loadRepositoryMap, MAP_FILE } from "../src/map/repository.js";

let root: string;
const write = (path: string, content: unknown) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "srev-repo-map-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const ROOT = {
  title: "Platform",
  components: [
    {
      id: "orders",
      name: "Orders",
      parent: null,
      paths: ["services/orders/"],
      meaning: "Takes orders",
      map: "services/orders/component-map.json",
    },
    { id: "shop", name: "Shop", parent: null, external: true, meaning: "Places orders" },
  ],
  interfaces: [
    {
      id: "order-intake",
      name: "Order intake",
      provider: "orders",
      requirers: ["shop"],
      kind: "http",
      meaning: "POST /orders",
      evidence: ["services/orders/src/api/routes.ts"],
    },
  ],
};
const ORDERS = {
  title: "Orders",
  components: [
    { id: "api", name: "Intake", parent: null, paths: ["src/api/"], meaning: "Accepts orders" },
    { id: "forms", name: "Forms", parent: "api", paths: ["src/api/forms/"], meaning: "Order forms" },
    { id: "store", name: "Order book", parent: null, paths: ["src/store/", "src/db.ts"], meaning: "Keeps orders" },
    { id: "rows", name: "Rows", parent: "store", paths: ["src/store/rows/**"], meaning: "Row types" },
    { id: "all", name: "Everything else", parent: null, paths: [""], utility: true, meaning: "Helpers" },
  ],
  interfaces: [
    {
      id: "order-book",
      name: "Order book",
      provider: "store",
      requirers: ["api"],
      meaning: "Saves and reads orders",
      bind: ["saveOrder", "src/store/read.ts:OrderReader#*"],
    },
    {
      id: "planned-audit",
      name: "Audit trail",
      provider: "store",
      requirers: ["api"],
      planned: true,
      meaning: "Who changed an order",
      handledBy: ["rows"],
      usedBy: ["forms"],
    },
  ],
  undeclared: [{ interface: "order-book", requirer: "api", component: "forms", reason: "design" }],
};

describe("loadRepositoryMap", () => {
  it("answers null when the repository commits no map", () => {
    expect(loadRepositoryMap(root)).toBeNull();
  });

  it("reads a single map file as it is", () => {
    const model = { ...ROOT, components: [ROOT.components[1]], interfaces: [] };
    write(MAP_FILE, model);
    expect(loadRepositoryMap(root)).toEqual({
      model: { ...model, undeclared: [] },
      files: [MAP_FILE],
      problems: [],
    });
  });

  it("joins a linked file under the component that links to it", () => {
    write(MAP_FILE, ROOT);
    write("services/orders/component-map.json", ORDERS);
    const loaded = loadRepositoryMap(root)!;
    expect(loaded.files).toEqual([MAP_FILE, "services/orders/component-map.json"]);
    expect(loaded.problems).toEqual([]);
    const { model, issues } = parseMapModel(loaded.model);
    expect(issues).toEqual([]);
    expect(model.title).toBe("Platform");
    expect(model.components.map((c) => [c.id, c.parent, c.paths])).toEqual([
      ["orders", null, ["services/orders/"]],
      ["shop", null, []],
      ["orders.api", "orders", ["services/orders/src/api/"]],
      ["orders.forms", "orders.api", ["services/orders/src/api/forms/"]],
      ["orders.store", "orders", ["services/orders/src/store/", "services/orders/src/db.ts"]],
      ["orders.rows", "orders.store", ["services/orders/src/store/rows/**"]],
      ["orders.all", "orders", ["services/orders/"]],
    ]);
  });

  it("renames the ids a linked file defines and rebases its paths", () => {
    write(MAP_FILE, ROOT);
    write("services/orders/component-map.json", ORDERS);
    const { model } = parseMapModel(loadRepositoryMap(root)!.model);
    expect(model.interfaces.find((i) => i.id === "orders.order-book")).toMatchObject({
      provider: "orders.store",
      requirers: ["orders.api"],
      bind: ["saveOrder", "services/orders/src/store/read.ts:OrderReader#*"],
    });
    expect(model.interfaces.find((i) => i.id === "orders.planned-audit")).toMatchObject({
      handledBy: ["orders.rows"],
      usedBy: ["orders.forms"],
    });
    expect(model.interfaces.find((i) => i.id === "order-intake")).toMatchObject({
      provider: "orders",
      evidence: ["services/orders/src/api/routes.ts"],
    });
    expect(model.undeclared).toEqual([
      { interface: "orders.order-book", requirer: "orders.api", component: "orders.forms", reason: "design" },
    ]);
  });
});

describe("loadRepositoryMap across several files", () => {
  it("follows links from a linked file, relative to that file", () => {
    write(MAP_FILE, ROOT);
    write("services/orders/component-map.json", {
      components: [{ ...ORDERS.components[2], map: "src/store/map.json" }],
    });
    write("services/orders/src/store/map.json", {
      components: [{ id: "rows", name: "Rows", parent: null, paths: ["rows/"], meaning: "Row types" }],
    });
    const loaded = loadRepositoryMap(root)!;
    expect(loaded.files).toEqual([
      MAP_FILE,
      "services/orders/component-map.json",
      "services/orders/src/store/map.json",
    ]);
    const { model, issues } = parseMapModel(loaded.model);
    expect(issues).toEqual([]);
    expect(model.components.at(-1)).toMatchObject({
      id: "orders.store.rows",
      parent: "orders.store",
      paths: ["services/orders/src/store/rows/"],
    });
  });

  it("leaves an id the file does not define as a name from outside it", () => {
    write(MAP_FILE, ROOT);
    write("services/orders/component-map.json", {
      components: [ORDERS.components[0]],
      interfaces: [{ ...ORDERS.interfaces[0], requirers: ["shop"] }],
    });
    const model = loadRepositoryMap(root)!.model as { interfaces: { id: string; requirers: string[] }[] };
    expect(model.interfaces.find((i) => i.id === "orders.order-book")!.requirers).toEqual(["shop"]);
  });
});

describe("loadRepositoryMap with files it cannot join", () => {
  const linked = (map: unknown) => ({ ...ROOT, components: [{ ...ROOT.components[0], map }, ROOT.components[1]] });

  it("reports a root file that is not a JSON object", () => {
    write(MAP_FILE, "{ not json");
    expect(loadRepositoryMap(root)).toMatchObject({
      model: { components: [] },
      files: [],
      problems: [expect.stringMatching(/^component-map\.json: the map file is not valid JSON: /)],
    });
    write(MAP_FILE, "[]");
    expect(loadRepositoryMap(root)!.problems).toEqual(["component-map.json: the map file must hold a JSON object"]);
  });

  it("reports a link to a file that is missing", () => {
    write(MAP_FILE, ROOT);
    expect(loadRepositoryMap(root)).toMatchObject({
      files: [MAP_FILE],
      problems: ["services/orders/component-map.json: the map file cannot be read"],
    });
  });

  it("refuses a link that is not a path inside the repository", () => {
    for (const map of ["../elsewhere.json", "/etc/passwd", "..", "", 7]) {
      write(MAP_FILE, linked(map));
      expect(loadRepositoryMap(root)!.problems).toEqual([
        expect.stringMatching(/^component-map\.json: the map of component 'orders' /),
      ]);
    }
    write(MAP_FILE, linked("../elsewhere.json"));
    expect(loadRepositoryMap(root)!.problems[0]).toContain("('../elsewhere.json') is outside the repository");
    write(MAP_FILE, linked(7));
    expect(loadRepositoryMap(root)!.problems[0]).toContain("must be the path of a map file");
  });

  it("refuses a file that is linked twice, so a cycle ends", () => {
    write(MAP_FILE, linked("component-map.json"));
    expect(loadRepositoryMap(root)!.problems).toEqual([
      "component-map.json: the map of component 'orders' ('component-map.json') is already part of the map",
    ]);
  });

  it("passes entries it cannot read on to the model check", () => {
    write(MAP_FILE, { components: ["orders", { id: 4, paths: "src/" }], interfaces: [3], undeclared: [null] });
    const loaded = loadRepositoryMap(root)!;
    expect(loaded.problems).toEqual([]);
    expect(loaded.model).toEqual({
      components: ["orders", { id: 4, paths: "src/" }],
      interfaces: [3],
      undeclared: [null],
    });
    expect(parseMapModel(loaded.model).issues.length).toBeGreaterThan(0);
  });

  it("keeps a value that is not a string inside a list of ids or paths", () => {
    write(MAP_FILE, ROOT);
    write("services/orders/component-map.json", {
      components: [{ id: "api", name: "Intake", parent: null, paths: ["src/api/", 3], meaning: "m" }],
    });
    const model = loadRepositoryMap(root)!.model as { components: { paths?: unknown }[] };
    expect(model.components.at(-1)!.paths).toEqual(["services/orders/src/api/", 3]);
  });
});
