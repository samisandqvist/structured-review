// Comparing a review's head with the base map: crossings that appear,
// disappear or change, new surfaces, touched contracts, changed components
// and files the base model cannot place.
import { describe, it, expect } from "vitest";
import { checkMap } from "../src/map/check.js";
import { compareVersions, type ChangeInput } from "../src/map/change.js";
import type { ReferenceIndex, SymbolDef } from "../src/graph/references.js";

const S = (file: string, name: string) => `scip-typescript npm fx 1.0 ${file.replace(/([^/]+)$/, "`$1`")}/${name}().`;

type Def = [file: string, name: string, line: number];
type Ref = [file: string, target: string, caller: string, line: number];
const DEFS: Def[] = [
  ["src/store/jobs.ts", "getJob", 1],
  ["src/store/jobs.ts", "saveJob", 5],
  ["src/api/handler.ts", "handle", 3],
  ["src/core/run.ts", "run", 2],
  ["src/core/run.ts", "tick", 8],
];
const BASE_REFS: Ref[] = [
  ["src/api/handler.ts", "src/store/jobs.ts:getJob", "handle", 4],
  ["src/api/handler.ts", "src/core/run.ts:run", "handle", 5],
  ["src/core/run.ts", "src/store/jobs.ts:getJob", "run", 3],
  ["src/core/run.ts", "src/store/jobs.ts:saveJob", "run", 4],
];

function index(refs: Ref[], defs: Def[] = DEFS): ReferenceIndex {
  const definitions = new Map<string, SymbolDef>();
  for (const [file, name, line] of defs)
    definitions.set(S(file, name), { symbol: S(file, name), file, line, name, kind: "function" });
  const symbolOf = (target: string) => {
    const [file, name] = target.split(":");
    return S(file!, name!);
  };
  return {
    files: [...new Set(defs.map((d) => d[0]))].sort(),
    definitions,
    references: refs.map(([file, target, caller, line]) => ({
      file,
      symbol: symbolOf(target),
      caller,
      line,
      typeOnly: false,
    })),
    implementations: new Map(),
    barrels: [],
    gaps: [],
  };
}

const MODEL = {
  title: "Fixture",
  components: [
    { id: "app", name: "App", parent: null, paths: ["src/"], meaning: "root" },
    { id: "feeds", name: "Feeds", parent: null, external: true, meaning: "upstream" },
    { id: "store", name: "Store", parent: "app", paths: ["src/store/"], meaning: "persistence" },
    { id: "api", name: "API", parent: "app", paths: ["src/api/"], meaning: "operator API" },
    { id: "core", name: "Core", parent: "app", paths: ["src/core/"], meaning: "engine" },
  ],
  interfaces: [
    { id: "reads", name: "Reads", provider: "store", requirers: ["api", "core"], meaning: "reads", bind: ["getJob"] },
    { id: "writes", name: "Writes", provider: "store", requirers: ["core"], meaning: "writes", bind: ["saveJob"] },
    { id: "runs", name: "Runs", provider: "core", requirers: ["api"], meaning: "runs", bind: ["run"] },
    {
      id: "hook",
      name: "Hook",
      provider: "app",
      requirers: ["feeds"],
      kind: "webhook",
      meaning: "POST /hook",
      evidence: ["src/api/handler.ts"],
    },
  ],
  undeclared: [],
};

const checked = checkMap(MODEL, index(BASE_REFS), () => true);

/** The fixture's source files that hold calls or bound symbols, all changed: the
 *  guard against index artefacts keeps sites whose caller or target changed. */
const CHANGED_CODE = ["src/store/jobs.ts", "src/core/run.ts", "src/core/clock.ts"].map((path) => ({
  path,
  status: "modified",
}));

function compare(over: Partial<Omit<ChangeInput, "model" | "base">> = {}) {
  return compareVersions(
    {
      model: checked.model,
      base: checked.map,
      head: index(BASE_REFS),
      nodes: [],
      files: CHANGED_CODE,
      changedLines: () => [],
      fileExists: () => true,
      ...over,
    },
    "abc123",
  );
}

describe("compareVersions", () => {
  it("starts from a base map that passes the check", () => {
    expect(checked.map.report.ok).toBe(true);
    expect(compare({ files: [] })).toEqual({
      baseSha: "abc123",
      components: [],
      addedComponents: [],
      removedComponents: [],
      nodeComponents: {},
      crossings: [],
      surfaces: [],
      delegations: [],
      removedDelegations: [],
      touched: [],
      unmapped: [],
    });
  });

  it("marks a crossing the head adds as new", () => {
    const change = compare({
      head: index([...BASE_REFS, ["src/api/handler.ts", "src/store/jobs.ts:saveJob", "handle", 6]]),
    });
    expect(change.crossings).toEqual([
      {
        interface: "writes",
        requirer: "api",
        status: "new",
        added: [expect.objectContaining({ file: "src/api/handler.ts", line: 6, caller: "handle", symbol: "saveJob" })],
        removed: [],
      },
    ]);
  });

  it("marks a crossing the head drops as removed", () => {
    const change = compare({ head: index(BASE_REFS.filter((r) => r[1] !== "src/core/run.ts:run")) });
    expect(change.crossings).toEqual([
      expect.objectContaining({
        interface: "runs",
        requirer: "api",
        status: "removed",
        added: [],
        removed: [expect.objectContaining({ line: 5 })],
      }),
    ]);
  });

  it("marks a crossing with a new caller as changed", () => {
    const change = compare({ head: index([...BASE_REFS, ["src/core/run.ts", "src/store/jobs.ts:getJob", "tick", 9]]) });
    expect(change.crossings).toEqual([
      expect.objectContaining({
        interface: "reads",
        requirer: "core",
        status: "changed",
        added: [expect.objectContaining({ caller: "tick" })],
        removed: [],
      }),
    ]);
  });

  it("does not mark a call that only moved within its file", () => {
    const moved = BASE_REFS.map((r): Ref => (r[2] === "handle" && r[3] === 4 ? [r[0], r[1], r[2], 8] : r));
    expect(compare({ head: index(moved) }).crossings).toEqual([]);
  });
});

describe("compareVersions renames", () => {
  it("reports a renamed bound symbol as a lost binding and its uses as a new surface", () => {
    const defs = DEFS.map((d): Def => (d[1] === "getJob" ? [d[0], "fetchJob", d[2]] : d));
    const refs = BASE_REFS.map((r): Ref =>
      r[1].endsWith(":getJob") ? [r[0], "src/store/jobs.ts:fetchJob", r[2], r[3]] : r,
    );
    const change = compare({ head: index(refs, defs) });
    expect(change.touched).toEqual([{ interface: "reads", reasons: ["binding-lost"], symbols: ["getJob"] }]);
    expect(change.surfaces).toEqual([
      {
        id: "new:store:src/store/jobs.ts:fetchJob",
        provider: "store",
        requirers: ["api", "core"],
        symbol: "fetchJob",
        file: "src/store/jobs.ts",
        line: 1,
        references: 2,
        where: ["src/api/handler.ts:4 (handle)", "src/core/run.ts:3 (run)"],
        sites: [
          expect.objectContaining({ file: "src/api/handler.ts", requirer: "api" }),
          expect.objectContaining({ file: "src/core/run.ts", requirer: "core" }),
        ],
      },
    ]);
    expect(change.crossings.map((c) => [c.interface, c.requirer, c.status])).toEqual([
      ["reads", "api", "removed"],
      ["reads", "core", "removed"],
    ]);
  });
});

describe("compareVersions contracts and placement", () => {
  it("marks a contract touched when a bound function's body or line changed", () => {
    const change = compare({
      nodes: [
        {
          id: "n1",
          file: "src/store/jobs.ts",
          startLine: 5,
          endLine: 7,
          isTest: false,
          residual: false,
          changed: true,
        },
      ],
      changedLines: (file) => (file === "src/store/jobs.ts" ? [{ start: 1, end: 1 }] : []),
    });
    expect(change.touched).toEqual([
      { interface: "reads", reasons: ["body"], symbols: ["getJob"] },
      { interface: "writes", reasons: ["body"], symbols: ["saveJob"] },
    ]);
  });

  it("does not take a residual's span for a function body", () => {
    const change = compare({
      nodes: [
        { id: "r1", file: "src/store/jobs.ts", startLine: 1, endLine: 9, isTest: false, residual: true, changed: true },
      ],
    });
    expect(change.touched).toEqual([]);
  });

  it("marks a cross-process contract touched when an evidence file changed", () => {
    const change = compare({ files: [{ path: "src/api/handler.ts", status: "modified" }] });
    expect(change.touched).toEqual([{ interface: "hook", reasons: ["evidence"], symbols: [] }]);
  });

  it("counts changed items on their component and its ancestors", () => {
    const change = compare({
      nodes: [
        { id: "n1", file: "src/core/run.ts", startLine: 8, endLine: 9, isTest: false, residual: false, changed: true },
        { id: "n2", file: "src/core/run.ts", startLine: 2, endLine: 6, isTest: false, residual: false, changed: false },
        { id: "t1", file: "test/run.test.ts", startLine: 1, endLine: 4, isTest: true, residual: false, changed: true },
      ],
      files: [
        { path: "src/core/run.ts", status: "modified" },
        { path: "test/run.test.ts", status: "modified" },
      ],
    });
    expect(change.nodeComponents).toEqual({ n1: "core", t1: null });
    expect(change.components).toEqual([
      { id: "app", items: 1, files: 1 },
      { id: "core", items: 1, files: 1 },
    ]);
  });

  it("lists changed files the base model cannot place and marks owners of deleted files", () => {
    const change = compare({
      files: [
        { path: "src/new.ts", status: "added" },
        { path: "scripts/tool.ts", status: "added" },
        { path: "src/core/old.ts", status: "deleted" },
        { path: "src/core/moved.ts", status: "renamed", oldPath: "src/store/moved.ts" },
      ],
    });
    expect(change.unmapped).toEqual([
      { component: "app", files: ["src/new.ts"] },
      { component: null, files: ["scripts/tool.ts"] },
    ]);
    expect(change.components).toEqual([
      { id: "app", items: 0, files: 4 },
      { id: "core", items: 0, files: 2 },
      { id: "store", items: 0, files: 1 },
    ]);
  });
});

describe("compareVersions delegations", () => {
  const nested = {
    ...MODEL,
    components: [
      ...MODEL.components,
      { id: "engine", name: "Engine", parent: "core", paths: ["src/core/run.ts"], meaning: "runs" },
      { id: "clock", name: "Clock", parent: "core", paths: ["src/core/clock.ts"], meaning: "ticks" },
      { id: "repo", name: "Repo", parent: "store", paths: ["src/store/jobs.ts"], meaning: "rows" },
      { id: "cache", name: "Cache", parent: "store", paths: ["src/store/cache.ts"], meaning: "memo" },
    ],
  };
  const defs: Def[] = [...DEFS, ["src/core/clock.ts", "tock", 1], ["src/store/cache.ts", "warm", 1]];
  const base = checkMap(nested, index(BASE_REFS, defs), () => true);

  it("derives where new crossings and new surfaces enter and leave nested parts", () => {
    const head = index(
      [
        ...BASE_REFS,
        ["src/core/clock.ts", "src/store/jobs.ts:getJob", "tock", 2],
        ["src/core/clock.ts", "src/store/jobs.ts:saveJob", "tock", 3],
        ["src/api/handler.ts", "src/store/cache.ts:warm", "handle", 7],
      ],
      defs,
    );
    expect(base.map.report.ok).toBe(true);
    const change = compareVersions(
      {
        model: base.model,
        base: base.map,
        head,
        nodes: [],
        files: [...CHANGED_CODE, { path: "src/store/cache.ts", status: "modified" }],
        changedLines: () => [],
        fileExists: () => true,
      },
      "abc123",
    );
    expect(change.surfaces).toEqual([
      expect.objectContaining({
        id: "new:store:src/store/cache.ts:warm",
        sites: [expect.objectContaining({ file: "src/api/handler.ts", line: 7, requirer: "api", component: "api" })],
      }),
    ]);
    expect(change.delegations).toEqual([
      { interface: "reads", side: "required", outer: "core", inner: "clock" },
      { interface: "writes", side: "required", outer: "core", inner: "clock" },
      { interface: "new:store:src/store/cache.ts:warm", side: "provided", outer: "store", inner: "cache" },
    ]);
  });
  it("reports delegations the head no longer has", () => {
    const withClock: Ref[] = [...BASE_REFS, ["src/core/clock.ts", "src/store/jobs.ts:getJob", "tock", 2]];
    const before = checkMap(nested, index(withClock, defs), () => true);
    expect(before.map.report.ok).toBe(true);
    const change = compareVersions(
      {
        model: before.model,
        base: before.map,
        head: index(BASE_REFS, defs),
        nodes: [],
        files: CHANGED_CODE,
        changedLines: () => [],
        fileExists: () => true,
      },
      "abc123",
    );
    expect(change.removedDelegations).toEqual([
      { interface: "reads", side: "required", outer: "core", inner: "clock" },
    ]);
    expect(change.delegations).toEqual([]);
  });
});

describe("compareVersions review fixes", () => {
  const withVersion = (idx: ReferenceIndex, version: string): ReferenceIndex => {
    const swap = (sym: string) => sym.replace("fx 1.0", `fx ${version}`);
    return {
      ...idx,
      definitions: new Map([...idx.definitions].map(([k, d]) => [swap(k), { ...d, symbol: swap(k) }])),
      references: idx.references.map((r) => ({ ...r, symbol: swap(r.symbol) })),
    };
  };

  it("keeps bindings whose symbols only changed their package version", () => {
    const change = compare({ head: withVersion(index(BASE_REFS), "2.0") });
    expect(change.touched).toEqual([]);
    expect(change.crossings).toEqual([]);
    expect(change.surfaces).toEqual([]);
  });

  it("marks a contract touched when a line inside the bound definition changed", () => {
    const head = index(BASE_REFS);
    const save = head.definitions.get(S("src/store/jobs.ts", "saveJob"))!;
    head.definitions.set(save.symbol, { ...save, endLine: 9 });
    const change = compare({ head, changedLines: (f) => (f === "src/store/jobs.ts" ? [{ start: 8, end: 8 }] : []) });
    expect(change.touched).toEqual([{ interface: "writes", reasons: ["body"], symbols: ["saveJob"] }]);
  });

  it("ignores call sites that appear or vanish where neither end changed", () => {
    const head = index([...BASE_REFS, ["src/api/handler.ts", "src/store/jobs.ts:saveJob", "handle", 6]]);
    const change = compare({ head, files: [{ path: "src/core/run.ts", status: "modified" }] });
    expect(change.crossings).toEqual([]);
  });
});

describe("components the change adds or removes", () => {
  const SCHED = ["src/sched/plan.ts", "plan", 1] as Def;
  const withSched = {
    ...MODEL,
    components: [
      ...MODEL.components,
      { id: "sched", name: "Scheduler", parent: "app", paths: ["src/sched/"], meaning: "added by the change" },
    ],
  };
  const base = checkMap(withSched, index(BASE_REFS), () => true);
  const headRefs: Ref[] = [
    ...BASE_REFS,
    ["src/api/handler.ts", "src/sched/plan.ts:plan", "handle", 7],
    ["src/sched/plan.ts", "src/store/jobs.ts:getJob", "plan", 2],
  ];
  const files = [...CHANGED_CODE, { path: "src/sched/plan.ts", status: "added" }];

  it("accepts a component whose paths match no base file and marks it added", () => {
    expect(base.map.report.ok).toBe(true);
    const change = compareVersions(
      {
        model: base.model,
        base: base.map,
        head: index(headRefs, [...DEFS, SCHED]),
        nodes: [],
        files,
        changedLines: () => [],
        fileExists: () => true,
      },
      "abc123",
    );
    expect(change.addedComponents).toEqual(["sched"]);
    expect(change.removedComponents).toEqual([]);
    expect(change.surfaces.map((s) => s.id)).toEqual(["new:sched:src/sched/plan.ts:plan"]);
    expect(change.crossings).toContainEqual(
      expect.objectContaining({ interface: "reads", requirer: "sched", status: "new" }),
    );
  });

  it("marks a component whose files the head no longer has as removed", () => {
    const defs = DEFS.filter(([file]) => !file.startsWith("src/core/"));
    const refs = BASE_REFS.filter(([file, target]) => !file.startsWith("src/core/") && !target.startsWith("src/core/"));
    const change = compare({ head: index(refs, defs) });
    expect(change.removedComponents).toEqual(["core"]);
    expect(change.addedComponents).toEqual([]);
  });
});

describe("compareVersions evidence the change adds", () => {
  const nested = {
    ...MODEL,
    components: [
      ...MODEL.components,
      { id: "hooks", name: "Hooks", parent: "api", paths: ["src/api/hooks.ts"], meaning: "webhook" },
      { id: "routes", name: "Routes", parent: "api", paths: ["src/api/handler.ts"], meaning: "routes" },
    ],
    interfaces: MODEL.interfaces.map((i) => (i.id === "hook" ? { ...i, evidence: ["src/api/hooks.ts"] } : i)),
  };
  const atBase = (file: string) => file !== "src/api/hooks.ts";
  const base = checkMap(nested, index(BASE_REFS), atBase);
  const compareWith = (fileExists: (file: string) => boolean) =>
    compareVersions(
      {
        model: base.model,
        base: base.map,
        head: index(BASE_REFS),
        nodes: [],
        files: [{ path: "src/api/hooks.ts", status: "added" }],
        changedLines: () => [],
        fileExists,
      },
      "abc123",
    );

  it("places an interface in the part that holds its evidence at the head", () => {
    expect(base.map.delegations.filter((d) => d.interface === "hook")).toEqual([]);
    expect(compareWith(() => true).delegations).toEqual([
      { interface: "hook", side: "provided", outer: "api", inner: "hooks" },
      { interface: "hook", side: "provided", outer: "app", inner: "api" },
    ]);
  });

  it("adds no delegation for evidence the head lacks too", () => {
    expect(compareWith(atBase).delegations).toEqual([]);
  });
});
