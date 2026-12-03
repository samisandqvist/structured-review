// The component map a repository commits: `component-map.json` at its root,
// where a component can link to the map file that holds its parts. The files
// are joined into one model: a linked file's paths are relative to its own
// directory, and its ids are local to it, so a service's map does not depend
// on where the service lives or on what other maps name their parts.
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

export const MAP_FILE = "component-map.json";

export interface RepositoryMap {
  /** The joined model, in the form `parseMapModel` reads. */
  model: unknown;
  /** The map files read, repository-relative, the root file first. */
  files: string[];
  /** Why a file could not be joined. */
  problems: string[];
}

type Json = Record<string, unknown>;

/** One map file being joined: where it is, and the component its top-level parts belong to. */
interface Scope {
  file: string;
  /** Prefix of the ids the file defines; empty for the root file. */
  prefix: string;
  /** The component that links to the file; null for the root file. */
  owner: string | null;
}

const QUALIFIED_BIND = /^(.+\.[A-Za-z0-9]+):(.+)$/;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const directoryOf = (file: string) => (file.includes("/") ? posix.dirname(file) : "");

/** A function over the strings of a model value that leaves anything else for the model check to report. */
const onStrings =
  (change: (text: string) => string) =>
  (value: unknown): unknown => {
    if (typeof value === "string") return change(value);
    return Array.isArray(value) ? value.map((v: unknown) => (typeof v === "string" ? change(v) : v)) : value;
  };

/** Renames the ids a file defines; an id it does not define names something outside the file. */
function renamer(prefix: string, entries: unknown[]): (value: unknown) => unknown {
  const own = new Set(entries.flatMap((e) => (isObject(e) && typeof e.id === "string" ? [e.id] : [])));
  return onStrings((id) => (own.has(id) ? prefix + id : id));
}

/** Turns paths relative to a map file's directory into repository-relative ones. */
function rebaser(dir: string): { path: (value: unknown) => unknown; bind: (value: unknown) => unknown } {
  const path = (p: string) => (dir === "" ? p : p === "" ? `${dir}/` : posix.join(dir, p));
  const bind = (entry: string) => {
    const qualified = entry.match(QUALIFIED_BIND);
    return qualified ? `${path(qualified[1]!)}:${qualified[2]!}` : entry;
  };
  return { path: onStrings(path), bind: onStrings(bind) };
}

/** The entry with the given fields rewritten; a field the entry lacks stays absent. */
function rewrite(entry: Json, fields: Record<string, (value: unknown) => unknown>): Json {
  const out: Json = { ...entry };
  for (const [field, change] of Object.entries(fields)) if (field in entry) out[field] = change(entry[field]);
  return out;
}

class Joiner {
  readonly files: string[] = [];
  readonly problems: string[] = [];
  readonly components: unknown[] = [];
  readonly interfaces: unknown[] = [];
  readonly undeclared: unknown[] = [];

  constructor(private root: string) {}

  /** Adds a map file and the files it links to; returns the file's content when it could be read. */
  join(scope: Scope): Json | undefined {
    const json = this.read(scope.file);
    if (!json) return undefined;
    this.files.push(scope.file);
    const component = renamer(scope.prefix, list(json.components));
    const iface = renamer(scope.prefix, list(json.interfaces));
    const at = rebaser(directoryOf(scope.file));
    const links: { id: string; map: unknown }[] = [];
    for (const entry of list(json.components)) {
      if (!isObject(entry)) {
        this.components.push(entry);
        continue;
      }
      const { map, ...rest } = entry;
      const parent = (value: unknown) => (value === null ? scope.owner : component(value));
      const joined = rewrite(rest, { id: component, parent, paths: at.path });
      this.components.push(joined);
      if (map !== undefined) links.push({ id: String(joined.id), map });
    }
    for (const entry of list(json.interfaces)) {
      this.interfaces.push(
        isObject(entry)
          ? rewrite(entry, {
              id: iface,
              provider: component,
              requirers: component,
              handledBy: component,
              usedBy: component,
              evidence: at.path,
              bind: at.bind,
            })
          : entry,
      );
    }
    for (const entry of list(json.undeclared)) {
      this.undeclared.push(
        isObject(entry) ? rewrite(entry, { interface: iface, requirer: component, component }) : entry,
      );
    }
    for (const link of links) this.follow(scope, link.id, link.map);
    return json;
  }

  private follow(from: Scope, id: string, map: unknown): void {
    const problem = (text: string) => this.problems.push(`${from.file}: the map of component '${id}' ${text}`);
    if (typeof map !== "string" || map === "") return void problem("must be the path of a map file");
    const file = posix.normalize(posix.join(directoryOf(from.file), map));
    if (posix.isAbsolute(map) || file === ".." || file.startsWith("../")) {
      return void problem(`('${map}') is outside the repository`);
    }
    if (this.files.includes(file)) return void problem(`('${file}') is already part of the map`);
    this.join({ file, prefix: `${id}.`, owner: id });
  }

  private read(file: string): Json | undefined {
    let text: string;
    try {
      text = readFileSync(join(this.root, file), "utf8");
    } catch {
      this.problems.push(`${file}: the map file cannot be read`);
      return undefined;
    }
    try {
      const json: unknown = JSON.parse(text);
      if (isObject(json)) return json;
      this.problems.push(`${file}: the map file must hold a JSON object`);
    } catch (e) {
      this.problems.push(`${file}: the map file is not valid JSON: ${(e as Error).message}`);
    }
    return undefined;
  }
}

/** The map the repository at `root` commits, joined into one model; null when it commits none. */
export function loadRepositoryMap(root: string): RepositoryMap | null {
  if (!existsSync(join(root, MAP_FILE))) return null;
  const joiner = new Joiner(root);
  const top = joiner.join({ file: MAP_FILE, prefix: "", owner: null });
  return {
    model: {
      ...(top && "title" in top ? { title: top.title } : {}),
      components: joiner.components,
      interfaces: joiner.interfaces,
      undeclared: joiner.undeclared,
    },
    files: joiner.files,
    problems: joiner.problems,
  };
}
