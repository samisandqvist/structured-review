import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  componentFor,
  contractKindFor,
  inferComponents,
  loadComponentMap,
  MANIFEST_FILE,
  parseManifest,
  REPOSITORY_ROOT,
  type ComponentMap,
} from "../src/component-map.js";

const manifest = (components: unknown[]) => JSON.stringify({ components });

describe("parseManifest", () => {
  it("fills defaults for optional fields", () => {
    const { components, warnings } = parseManifest(manifest([{ id: "api", paths: ["api/**"] }]));
    expect(warnings).toEqual([]);
    expect(components).toEqual([{ id: "api", paths: ["api/**"], criticality: "normal", contracts: [], consumers: [] }]);
  });

  it("keeps description, criticality, contracts and consumers", () => {
    const { components } = parseManifest(
      manifest([
        {
          id: "api",
          description: "Public HTTP API",
          paths: ["api/**"],
          criticality: "high",
          contracts: [{ kind: "http", paths: ["api/routes/**"] }],
          consumers: ["web"],
        },
        { id: "web", paths: ["web/**"] },
      ]),
    );
    expect(components[0]).toEqual({
      id: "api",
      description: "Public HTTP API",
      paths: ["api/**"],
      criticality: "high",
      contracts: [{ kind: "http", paths: ["api/routes/**"] }],
      consumers: ["web"],
    });
  });

  it("reports text that is not JSON", () => {
    const { components, warnings } = parseManifest("{ nope");
    expect(components).toEqual([]);
    expect(warnings[0]).toContain(`${MANIFEST_FILE} is not valid JSON`);
  });

  it("requires a components array", () => {
    expect(parseManifest("{}").warnings).toEqual([`${MANIFEST_FILE} needs a "components" array`]);
  });

  it("skips invalid entries and duplicate ids with a warning each", () => {
    const { components, warnings } = parseManifest(
      manifest([
        { id: "api", paths: [] },
        { id: "web", paths: ["web/**"], criticality: "urgent" },
        "not an object",
        { id: "ok", paths: ["ok/**"] },
        { id: "ok", paths: ["other/**"] },
      ]),
    );
    expect(components.map((c) => c.id)).toEqual(["ok"]);
    expect(warnings).toHaveLength(4);
    expect(warnings[0]).toMatch(/component 1 skipped: paths: /);
    expect(warnings[1]).toMatch(/component 2 skipped: criticality: /);
    expect(warnings[2]).toMatch(/component 3 skipped: /);
    expect(warnings[3]).toContain('duplicate component id "ok"');
  });

  it("drops unknown and self consumers", () => {
    const { components, warnings } = parseManifest(
      manifest([
        { id: "api", paths: ["api/**"], consumers: ["api", "ghost", "web"] },
        { id: "web", paths: ["web/**"] },
      ]),
    );
    expect(components[0]!.consumers).toEqual(["web"]);
    expect(warnings).toEqual([`${MANIFEST_FILE}: "api" lists unknown consumer "ghost"`]);
  });
});

describe("componentFor", () => {
  const manifestMap: ComponentMap = {
    source: "manifest",
    warnings: [],
    components: [
      { id: "auth", paths: ["api/auth/**"], criticality: "high", contracts: [], consumers: [] },
      {
        id: "api",
        paths: ["api/**", ".github/workflows/api.yml"],
        criticality: "normal",
        contracts: [],
        consumers: [],
      },
    ],
  };

  it("picks the first component in map order with a matching glob", () => {
    expect(componentFor("api/auth/token.ts", manifestMap)).toBe("auth");
    expect(componentFor("api/users.ts", manifestMap)).toBe("api");
    expect(componentFor(".github/workflows/api.yml", manifestMap)).toBe("api");
  });

  it("leaves unclaimed files unassigned under a manifest", () => {
    expect(componentFor("docs/readme.md", manifestMap)).toBeNull();
  });

  it("falls back to the top-level directory, or the repository root, in an inferred map", () => {
    const inferred: ComponentMap = { ...manifestMap, source: "inferred" };
    expect(componentFor("docs/guide/readme.md", inferred)).toBe("docs");
    expect(componentFor("README.md", inferred)).toBe(REPOSITORY_ROOT);
  });
});

describe("contractKindFor", () => {
  it("names the contract whose glob matches", () => {
    const spec = {
      id: "api",
      paths: ["api/**"],
      criticality: "normal" as const,
      contracts: [
        { kind: "http", paths: ["api/routes/**"] },
        { kind: "schema", paths: ["api/migrations/**"] },
      ],
      consumers: [],
    };
    expect(contractKindFor("api/migrations/001.sql", spec)).toBe("schema");
    expect(contractKindFor("api/service.ts", spec)).toBeNull();
    expect(contractKindFor("api/service.ts", undefined)).toBeNull();
  });
});

/** A repository with project roots at three depths; returns its path once a test runs. */
function useProjectRoots(): () => string {
  let root = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "srev-components-"));
    for (const dir of ["services/api", "services/api/packages/client", "web"])
      mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, "package.json"), "{}");
    writeFileSync(join(root, "services/api/pyproject.toml"), "");
    writeFileSync(join(root, "services/api/packages/client/package.json"), "{}");
    writeFileSync(join(root, "web/package.json"), "{}");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  return () => root;
}

describe("loadComponentMap", () => {
  const at = useProjectRoots();

  it("infers components from project roots below the repository root, deepest first", () => {
    expect(inferComponents(at()).map((c) => c.id)).toEqual(["services/api/packages/client", "services/api", "web"]);
    const map = loadComponentMap(at());
    expect(map.source).toBe("inferred");
    expect(map.warnings).toEqual([]);
    expect(componentFor("services/api/packages/client/index.ts", map)).toBe("services/api/packages/client");
  });

  it("uses a usable manifest", () => {
    writeFileSync(join(at(), MANIFEST_FILE), manifest([{ id: "web", paths: ["web/**"] }]));
    const map = loadComponentMap(at());
    expect(map.source).toBe("manifest");
    expect(map.components.map((c) => c.id)).toEqual(["web"]);
  });

  it("falls back to inference, with the reasons, when the manifest has no usable component", () => {
    writeFileSync(join(at(), MANIFEST_FILE), manifest([{ id: "web" }]));
    const map = loadComponentMap(at());
    expect(map.source).toBe("inferred");
    expect(map.components.length).toBe(3);
    expect(map.warnings).toHaveLength(2);
    expect(map.warnings[1]).toContain("inferred from project roots");
  });
});

describe("loadComponentMap with a committed map", () => {
  const at = useProjectRoots();

  const MAP = {
    title: "Platform",
    components: [
      { id: "api", name: "API", parent: null, paths: ["services/api/src/"], meaning: "Public HTTP API" },
      { id: "api.routes", name: "Routes", parent: "api", paths: ["services/api/src/routes/"], meaning: "Routes" },
      { id: "shop", name: "Shop", parent: null, external: true, meaning: "Calls the API" },
    ],
    interfaces: [
      {
        id: "orders",
        name: "Orders",
        provider: "api",
        requirers: ["shop"],
        kind: "http",
        meaning: "POST /orders",
        evidence: ["services/api/src/routes/orders.py"],
      },
    ],
  };

  it("uses the map the repository commits, by its own ownership rule", () => {
    writeFileSync(join(at(), "component-map.json"), JSON.stringify(MAP));
    const map = loadComponentMap(at());
    expect(map.source).toBe("map");
    expect(map.warnings).toEqual([]);
    expect(componentFor("services/api/src/routes/orders.py", map)).toBe("api.routes");
    expect(componentFor("services/api/src/main.py", map)).toBe("api");
    const routes = map.components.find((c) => c.id === "api.routes")!;
    expect(routes).toMatchObject({ within: ["api"], consumers: ["shop"] });
    expect(contractKindFor("services/api/src/routes/orders.py", routes)).toBe("Orders (http)");
  });

  it("leaves the files a committed map does not claim to inferred components", () => {
    writeFileSync(join(at(), "component-map.json"), JSON.stringify(MAP));
    const map = loadComponentMap(at());
    expect(componentFor("services/api/README.md", map)).toBe("services/api");
    expect(componentFor("web/index.ts", map)).toBe("web");
    expect(componentFor("docs/guide.md", map)).toBe("docs");
    expect(componentFor("LICENSE", map)).toBe(REPOSITORY_ROOT);
  });

  it("keeps one component when the map and a project root share an id", () => {
    const sameId = { ...MAP, components: [{ ...MAP.components[0], id: "web", paths: ["web/src/"] }], interfaces: [] };
    writeFileSync(join(at(), "component-map.json"), JSON.stringify(sameId));
    const map = loadComponentMap(at());
    expect(map.components.filter((c) => c.id === "web")).toEqual([
      expect.objectContaining({ description: "Public HTTP API" }),
    ]);
    expect(componentFor("web/package.json", map)).toBe("web");
  });

  it("prefers the manifest to a committed map", () => {
    writeFileSync(join(at(), "component-map.json"), JSON.stringify(MAP));
    writeFileSync(join(at(), MANIFEST_FILE), manifest([{ id: "web", paths: ["web/**"] }]));
    expect(loadComponentMap(at()).source).toBe("manifest");
  });

  it("infers components, with the reason, when the committed map cannot be used", () => {
    writeFileSync(join(at(), "component-map.json"), JSON.stringify({ ...MAP, title: undefined }));
    const invalid = loadComponentMap(at());
    expect(invalid.source).toBe("inferred");
    expect(invalid.components.length).toBe(3);
    expect(invalid.warnings).toEqual([
      expect.stringMatching(/^component-map\.json is not used: title: .*; components are inferred from project roots$/),
    ]);
    writeFileSync(join(at(), "component-map.json"), "{");
    expect(loadComponentMap(at()).warnings[0]).toContain("the map file is not valid JSON");
  });
});
