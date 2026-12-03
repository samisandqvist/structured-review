// `srev map …`: the component-map client, its pretty output and the CLI commands.
import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("node:child_process", () => ({ spawn: vi.fn(() => ({ unref: vi.fn() })), execFileSync: vi.fn() }));

import { spawn } from "node:child_process";
import {
  mapUrl,
  prettyChange,
  prettyEvidence,
  prettyReport,
  submitMap,
  type MapChangeSummary,
  type MapCheckReport,
  type MapEvidence,
} from "../src/map.js";
import { runCli } from "../src/cli.js";

const BASE = "http://127.0.0.1:4999";
const REPORT: MapCheckReport = {
  ok: false,
  coverage: { references: 10, covered: 8, undeclared: 1 },
  issues: [
    { rule: "coverage", message: "'store' symbol 'getJob' is unbound", where: ["src/api/a.ts:3 (handle)"] },
    { rule: "requirer", message: "declared requirer 'x' has no call sites" },
  ],
  unclaimedFiles: [{ component: "app", files: ["src/main.ts"] }],
  unattributedReferences: 2,
  utilities: [{ id: "infra", references: 12 }],
  typeDependencies: [{ from: "api", to: "store", count: 3, symbols: ["Job"] }],
  gaps: ["cs root 'x' is not yet mapped"],
};
const EVIDENCE: MapEvidence = {
  scope: "src",
  full: false,
  tree: [{ path: "src", files: 3 }],
  roots: [{ language: "ts", root: "" }],
  candidates: [
    { id: "src/api/", files: 1 },
    { id: "src/store/", files: 2 },
  ],
  matrix: [{ from: "src/api/", to: "src/store/", references: 4 }],
  surfaces: [
    { candidate: "src/store/", symbols: 1, groups: [{ usedBy: ["src/api/"], symbols: ["getJob (src/store/a.ts:1)"] }] },
  ],
  signals: {
    implementations: [{ type: "Store", file: "src/store/a.ts", implementations: ["MemoryStore (src/store/m.ts)"] }],
    barrels: [{ file: "src/store/index.ts", exports: [{ from: "src/store/a.ts", names: ["getJob"] }] }],
    headers: [{ file: "src/store/a.ts", comment: "Persistence." }],
    entryPoints: [{ file: "src/cli.ts", reason: "runs as a script (shebang)" }],
    registrations: [{ file: "src/api/a.ts", line: 2, text: 'app.get("/x")' }],
  },
  gaps: [],
};

function respond(status: number, body: unknown) {
  return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
}
function stubFetch(...responses: ReturnType<typeof respond>[]) {
  const fetchSpy = vi.fn();
  for (const r of responses) fetchSpy.mockResolvedValueOnce(r);
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}
function captureLog() {
  return vi.spyOn(console, "log").mockImplementation(() => {});
}
const dir = mkdtempSync(join(tmpdir(), "srev-map-cli-"));
const modelFile = join(dir, "model.json");
writeFileSync(modelFile, JSON.stringify({ title: "T", components: [] }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe("map client", () => {
  it("builds map URLs", () => {
    expect(mapUrl(BASE, "s1")).toBe(`${BASE}/?session=s1&view=map`);
    expect(mapUrl(BASE, "s1", "engine")).toBe(`${BASE}/?session=s1&view=map&level=engine`);
  });

  it("returns the report when the hub refuses a map", async () => {
    stubFetch(respond(422, { error: "the map fails the fidelity check", report: REPORT }));
    expect(await submitMap(BASE, "s1", { model: {} })).toEqual({ ok: false, report: REPORT });
  });

  it("throws on other hub errors", async () => {
    stubFetch(respond(404, { error: "not found" }));
    await expect(submitMap(BASE, "s1", { model: {} })).rejects.toThrow("API error 404");
  });
});

describe("pretty output", () => {
  it("lists issues by rule with locations and the coverage line", () => {
    const text = prettyReport(REPORT);
    expect(text).toContain("fidelity check: FAILED (2 issues)");
    expect(text).toContain("coverage: 8/10 cross-component references are call sites (1 undeclared call site)");
    expect(text).toContain("  [coverage] 'store' symbol 'getJob' is unbound\n      src/api/a.ts:3 (handle)");
    expect(text).toContain("unclaimed files under app: src/main.ts");
    expect(text).toContain("unattributed references: 2");
    expect(text).toContain("utility infra hides 12 references");
    expect(text).toContain("type-only: api -> store (3: Job)");
    expect(text).toContain("! cs root 'x' is not yet mapped");
    expect(
      prettyReport({ ...REPORT, ok: true, issues: [], unclaimedFiles: [{ component: null, files: ["x"] }] }),
    ).toContain("fidelity check: passed");
  });

  it("says how many planned elements the check could not compare", () => {
    expect(prettyReport(REPORT)).not.toContain("planned");
    expect(prettyReport({ ...REPORT, planned: { components: 0, interfaces: 0 } })).not.toContain("planned");
    expect(prettyReport({ ...REPORT, planned: { components: 3, interfaces: 1 } })).toContain(
      "planned (from the design, not checked against code): 3 components, 1 interface",
    );
  });

  it("summarizes evidence", () => {
    const text = prettyEvidence(EVIDENCE);
    expect(text).toContain("scope: src (brief)");
    expect(text).toContain("  src/store/ (2 files)");
    expect(text).toContain("  src/api/ -> src/store/: 4");
    expect(text).toContain("  used by src/api/: getJob (src/store/a.ts:1)");
    expect(text).toContain("  src/store/a.ts: Persistence.");
    expect(text).toContain('  src/api/a.ts:2 app.get("/x")');
    expect(text).toContain("  Store (src/store/a.ts): MemoryStore (src/store/m.ts)");
    expect(text).toContain("  src/store/index.ts: getJob from src/store/a.ts");
    expect(text).toContain("  src/cli.ts: runs as a script (shebang)");
    expect(text).toContain("(outside) = files outside the scope");
  });
});

describe("srev map commands", () => {
  it("prints evidence with --within and --full", async () => {
    const fetchSpy = stubFetch(respond(200, EVIDENCE));
    const log = captureLog();
    await runCli(["map", "evidence", "--session", "s1", "--port", "4999", "--within", "src/store", "--full"]);
    expect(fetchSpy.mock.calls[0]![0]).toBe(`${BASE}/api/sessions/s1/map/evidence?within=src%2Fstore&full=1`);
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toEqual(EVIDENCE);
  });

  it("checks a model file and fails the exit code when the check fails", async () => {
    const fetchSpy = stubFetch(respond(200, { report: REPORT }));
    captureLog();
    await runCli(["map", "check", "--session", "s1", "--port", "4999", "--model", modelFile]);
    const [url, init] = fetchSpy.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(`${BASE}/api/sessions/s1/map/check`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ title: "T", components: [] });
    expect(process.exitCode).toBe(1);
  });

  it("submits a model, prints the URL and opens it on request", async () => {
    stubFetch(respond(200, { report: { ...REPORT, ok: true, issues: [] } }));
    const log = captureLog();
    await runCli(["map", "submit", "--session", "s1", "--port", "4999", "--model", modelFile, "--open"]);
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toMatchObject({
      ok: true,
      url: `${BASE}/?session=s1&view=map`,
    });
    expect(spawn).toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it("reports a refused submit", async () => {
    stubFetch(respond(422, { error: "the map fails the fidelity check", report: REPORT }));
    const log = captureLog();
    await runCli(["map", "submit", "--session", "s1", "--port", "4999", "--model", modelFile, "--pretty"]);
    expect(log.mock.calls[0]![0]).toContain("map not stored");
    expect(process.exitCode).toBe(1);
  });

  it("gets the stored map", async () => {
    const stored = {
      model: { title: "T" },
      map: { report: REPORT },
      headSha: "abc",
      createdAt: 1,
      stale: true,
      staleReason: "head-moved",
    };
    stubFetch(respond(200, stored));
    const log = captureLog();
    await runCli(["map", "get", "--session", "s1", "--port", "4999"]);
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toEqual({
      model: { title: "T" },
      url: `${BASE}/?session=s1&view=map`,
      stale: true,
      staleReason: "head-moved",
      report: REPORT,
    });
  });

  it("requires a JSON model file when --model names one", async () => {
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{");
    await expect(runCli(["map", "check", "--session", "s1", "--model", bad])).rejects.toThrow(/is not valid JSON/);
    rmSync(bad);
  });
});

describe("srev map commands without --model", () => {
  const FILES = ["component-map.json", "orders/component-map.json"];
  const PASSED = { ...REPORT, ok: true, issues: [] };

  it("checks the map the repository commits", async () => {
    const fetchSpy = stubFetch(respond(200, { report: REPORT, files: FILES }));
    const log = captureLog();
    await runCli(["map", "check", "--session", "s1", "--port", "4999"]);
    const [url, init] = fetchSpy.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(`${BASE}/api/sessions/s1/map/repository/check`);
    expect(init).toMatchObject({ method: "POST" });
    expect(init.body).toBeUndefined();
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toEqual({ report: REPORT, files: FILES });
    expect(process.exitCode).toBe(1);
  });

  it("names the joined files before the report", async () => {
    stubFetch(respond(200, { report: PASSED, files: FILES }));
    const log = captureLog();
    await runCli(["map", "check", "--session", "s1", "--port", "4999", "--pretty"]);
    expect(log.mock.calls[0]![0]).toMatch(
      /^map files: component-map\.json, orders\/component-map\.json\nfidelity check: passed/,
    );
  });

  it("submits the map the repository commits", async () => {
    const fetchSpy = stubFetch(respond(200, { report: PASSED, files: FILES }));
    const log = captureLog();
    await runCli(["map", "submit", "--session", "s1", "--port", "4999", "--pretty"]);
    const [url, init] = fetchSpy.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(`${BASE}/api/sessions/s1/map/repository`);
    expect(init).toMatchObject({ method: "PUT" });
    expect(init.body).toBeUndefined();
    expect(log.mock.calls[0]![0]).toContain(`map stored: ${BASE}/?session=s1&view=map\nmap files: component-map.json`);
  });

  it("reports a refused submit with the files that were joined", async () => {
    stubFetch(respond(422, { error: "the map fails the fidelity check", report: REPORT, files: FILES }));
    const log = captureLog();
    await runCli(["map", "submit", "--session", "s1", "--port", "4999", "--pretty"]);
    expect(log.mock.calls[0]![0]).toMatch(/^map not stored\nmap files: component-map\.json, /);
    expect(process.exitCode).toBe(1);
  });

  it("says when the repository commits no map", async () => {
    stubFetch(respond(404, { error: "the repository has no component-map.json", phase: "map" }));
    await expect(runCli(["map", "check", "--session", "s1", "--port", "4999"])).rejects.toThrow(
      "the repository has no component-map.json",
    );
  });
});

describe("srev map export", () => {
  it("exports the stored map as a page file", async () => {
    const out = join(dir, "map.html");
    const fetchSpy = stubFetch({ ...respond(200, {}), text: async () => "<!doctype html>ünï" });
    const log = captureLog();
    await runCli(["map", "export", "--session", "s1", "--port", "4999", "--out", out]);
    expect(fetchSpy.mock.calls[0]![0]).toBe(`${BASE}/api/sessions/s1/map/export`);
    expect(readFileSync(out, "utf8")).toBe("<!doctype html>ünï");
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toEqual({ file: out, bytes: 20 });
  });

  it("exports to component-map.html by default and reports hub errors", async () => {
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      stubFetch({ ...respond(200, {}), text: async () => "x".repeat(2048) });
      const log = captureLog();
      await runCli(["map", "export", "--session", "s1", "--port", "4999", "--pretty"]);
      expect(log.mock.calls[0]![0]).toBe(`map exported: ${join(dir, "component-map.html")} (2 KB)`);
      stubFetch(respond(404, { error: "no component map for this session" }));
      await expect(runCli(["map", "export", "--session", "s1", "--port", "4999"])).rejects.toThrow(
        /^API error 404: .*no component map/,
      );
    } finally {
      process.chdir(cwd);
    }
  });
});

describe("srev map pretty commands", () => {
  it("prints brief evidence without query flags", async () => {
    const fetchSpy = stubFetch(respond(200, { ...EVIDENCE, scope: "", full: true, gaps: ["g"] }));
    const log = captureLog();
    await runCli(["map", "evidence", "--session", "s1", "--port", "4999", "--pretty"]);
    expect(fetchSpy.mock.calls[0]![0]).toBe(`${BASE}/api/sessions/s1/map/evidence`);
    expect(log.mock.calls[0]![0]).toContain("scope: . (full)");
    expect(log.mock.calls[0]![0]).toContain("! g");
  });

  it("prints a passing check and a stored submit", async () => {
    const passed = { ...REPORT, ok: true, issues: [] };
    stubFetch(respond(200, { report: passed }), respond(200, { report: passed }));
    const log = captureLog();
    await runCli(["map", "check", "--session", "s1", "--port", "4999", "--model", modelFile, "--pretty"]);
    await runCli(["map", "submit", "--session", "s1", "--port", "4999", "--model", modelFile, "--pretty"]);
    expect(log.mock.calls[0]![0]).toContain("fidelity check: passed");
    expect(log.mock.calls[1]![0]).toContain(`map stored: ${BASE}/?session=s1&view=map`);
    expect(process.exitCode).toBeUndefined();
  });

  it("prints a stored map with and without staleness", async () => {
    const stored = { model: {}, map: { report: REPORT }, headSha: "a", createdAt: 1 };
    stubFetch(respond(200, { ...stored, stale: true, staleReason: "head-moved" }), respond(200, stored));
    const log = captureLog();
    await runCli(["map", "get", "--session", "s1", "--port", "4999", "--pretty"]);
    await runCli(["map", "get", "--session", "s1", "--port", "4999"]);
    expect(log.mock.calls[0]![0]).toContain("(stale: head-moved)");
    expect(JSON.parse(log.mock.calls[1]![0] as string)).not.toHaveProperty("stale");
  });
});

const CHANGE: MapChangeSummary = {
  baseSha: "0123456789abcdef",
  components: [
    { id: "app", items: 3, files: 2 },
    { id: "core", items: 2, files: 1 },
  ],
  addedComponents: ["sched"],
  removedComponents: ["legacy"],
  crossings: [
    { interface: "writes", requirer: "api", status: "new", added: [{}], removed: [] },
    { interface: "help", requirer: "engine", status: "removed", added: [], removed: [{}, {}] },
    { interface: "reads", requirer: "core", status: "changed", added: [{}], removed: [{}] },
  ],
  surfaces: [{ provider: "store", requirers: ["core"], symbol: "warm", references: 2 }],
  touched: [{ interface: "reads", reasons: ["body", "binding-lost"], symbols: ["getJob"] }],
  unmapped: [
    { component: "app", files: ["src/main.ts"] },
    { component: null, files: ["scripts/x.ts"] },
  ],
};

describe("change output", () => {
  it("summarizes a review's change", () => {
    expect(prettyChange(CHANGE).split("\n")).toEqual([
      "change against base 0123456",
      "  changed components: app (3 items, 2 files), core (2 items, 1 file)",
      "  added components: sched",
      "  removed components: legacy",
      "  new dependency: api -> writes (1 call site)",
      "  removed dependency: engine -> help (2 call sites)",
      "  changed dependency: core -> reads (+1 / -1 call sites)",
      "  new surface: warm of store, used by core (2 references)",
      "  contract touched: reads (body, binding-lost: getJob)",
      "  not placed under app: src/main.ts",
      "  not placed in any component: scripts/x.ts",
    ]);
  });

  it("lists the directories of the files a review adds", () => {
    const text = prettyEvidence({
      ...EVIDENCE,
      baseSha: "0123456789abcdef",
      addedFiles: ["src/sched/a.ts", "src/sched/b.ts", "README.md"],
    });
    expect(text).toContain("added by the change:\n  . (1 file)\n  src/sched/ (2 files)");
  });

  it("marks evidence read from a review's base", () => {
    expect(prettyEvidence({ ...EVIDENCE, baseSha: "0123456789abcdef" })).toContain("scope: src (brief), base 0123456");
  });

  it("prints the change of a stored and a submitted review map", async () => {
    const passed = { ...REPORT, ok: true, issues: [] };
    const stored = { model: {}, map: { report: passed, change: CHANGE }, headSha: "a", createdAt: 1 };
    stubFetch(respond(200, stored), respond(200, { report: passed, change: CHANGE }));
    const log = captureLog();
    await runCli(["map", "get", "--session", "s1", "--port", "4999", "--pretty"]);
    await runCli(["map", "submit", "--session", "s1", "--port", "4999", "--model", modelFile]);
    expect(log.mock.calls[0]![0]).toContain("change against base 0123456");
    expect(JSON.parse(log.mock.calls[1]![0] as string)).toMatchObject({ change: { baseSha: CHANGE.baseSha } });
  });
});
