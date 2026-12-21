# Component map

The component map describes a codebase's structure as a nested UML component
diagram. Components provide interfaces (lollipops) and require them (sockets);
each component can be opened to show its parts and which part handles each
outer interface (delegation). Interfaces are named responsibilities bound to
the functions that implement them, and every connector is backed by call sites.

The map is built per session by the `component-map` skill. An LLM writes the
model from index evidence; the hub checks it against the code's references and
stores it only when it matches. The hub never calls a model. Parts of a design
that are not built yet can be drawn as
[planned](#planned-components-and-interfaces).

The skill builds the model top-down. It first lists what the system does, from
the repository's design when there is one (OpenSpec specs and change designs,
architecture documents, ADRs, the component manifest) and otherwise from the
docs and the system's entry points, and then assigns the code to those
responsibilities. Components are named for what they do; interfaces are named
for the information that crosses them, with the transport recorded as `kind`.
It decides where state lives, resolves siblings that require each other (by
merging them, moving the edge, or recording the wrong direction as a fault), and
reviews the names for channels and layers before it submits. The check proves
the model matches the code; this process keeps it at a logical level. Where
the code departs from the repository's design, the skill reports it.

## Using it

Ask your agent, for example: "Use component-map to map this codebase and open
the map." The skill runs:

```bash
srev serve
srev session create --branch HEAD --base empty
srev map evidence --session <id> [--within <path>] [--full]
srev map check --session <id> --model model.json
srev map submit --session <id> --model model.json --open
```

To correct the map, tell the agent what is wrong. It reads the stored model
(`srev map get --session <id>`), revises it, checks it and resubmits; a
resubmission replaces the session's map.

The page is at `/?session=<id>&view=map`, with `&level=<component>` for one
level (`level=system` for the level above the top components). The review's
status bar links to it once a map exists. The map remembers, per session in
the browser tab, the level, the selected element and the pan and zoom: after a
visit to the code, the status bar link or the back button returns to the same
view. A URL naming a different level opens that level at its default view.

To share a map outside the hub, export it:

```bash
srev map export --session <id> --out component-map.html
```

The file is one self-contained HTML page (`GET /api/sessions/<id>/map/export`):
the web build's export bundle (`packages/web/dist/export/`) inlined with the
stored map, so it draws the map with no hub and no network access beyond the
optional web fonts. It shows exactly what the check accepted; levels are kept
in memory rather than in the URL, and a review map shows its change marks
without the review's items.

## The model

```json
{
  "title": "Job orchestrator",
  "components": [
    {
      "id": "orchestrator",
      "name": "Job orchestrator",
      "parent": null,
      "paths": [""],
      "meaning": "Runs scheduled jobs"
    },
    { "id": "feeds", "name": "Feed service", "parent": null, "external": true, "meaning": "Publishes new items" },
    {
      "id": "store",
      "name": "Persistence",
      "parent": "orchestrator",
      "paths": ["src/store/"],
      "meaning": "Facade over repositories"
    },
    {
      "id": "infra",
      "name": "Infrastructure",
      "parent": "orchestrator",
      "paths": ["src/lib/"],
      "utility": true,
      "meaning": "Helpers"
    }
  ],
  "interfaces": [
    {
      "id": "read-models",
      "name": "Read models",
      "provider": "store",
      "requirers": ["api"],
      "meaning": "Paged and point reads",
      "bind": ["getJob", "JobRepository#find", "src/store/page.ts:listPage"]
    },
    {
      "id": "feed-hook",
      "name": "Feed notification",
      "provider": "orchestrator",
      "requirers": ["feeds"],
      "kind": "webhook",
      "meaning": "POST /hooks/feed",
      "evidence": ["src/api/hooks.ts"]
    }
  ],
  "undeclared": [{ "interface": "job-state", "requirer": "api", "reason": "the core owns all state transitions" }]
}
```

- **Components** form a tree. `paths` are repository-relative prefixes ending
  in `/`, files, or globs; `""` claims everything. A file belongs to the
  deepest component whose paths match it; at equal depth the longer pattern
  wins. External systems have no paths. Ids use lowercase letters, digits, `.`,
  `_` and `-`; `system` is reserved.
- **Utility components** hold configuration, helpers and shared types. They are
  leaves, provide no interfaces and may not call visible components. References
  into a utility from its siblings and their parts are exempt from coverage and
  hidden from diagrams; the page lists how many each one hides. A reference
  from further out crosses the utility's parent and needs an interface of that
  parent.
- **In-process interfaces** bind provider symbols: `name`, `Type#member`,
  `Type#*` (the type and all its members) or `path/file.ts:name`. Requirers are
  siblings of the provider.
- **Cross-process interfaces** set `kind` (`http`, `mcp`, `webhook`, `queue`,
  `database` or any other word) and cite `evidence` files inside the components
  they connect.
- **Undeclared uses** keep a requirer that uses an interface off its declared
  requirers, with a reason. They are drawn in red.
- **Scoped undeclared uses** add `component`: a part inside a declared requirer
  that should not use the interface. Only call sites from that part (or its own
  parts) are undeclared; the requirer stays declared and its other call sites
  stay ordinary. The requirer must be declared, and `component` must lie
  strictly inside it.

## A map the repository commits

A model can live in the repository instead of in one session. The hub reads
`component-map.json` at the repository root, and a component in it can link to
the file that holds its parts:

```json
{
  "title": "Platform",
  "components": [
    {
      "id": "orders",
      "name": "Orders",
      "parent": null,
      "paths": ["services/orders/src/"],
      "meaning": "Takes orders",
      "map": "services/orders/component-map.json"
    },
    { "id": "shop", "name": "Shop", "parent": null, "external": true, "meaning": "Places orders" }
  ],
  "interfaces": [
    {
      "id": "order-intake",
      "name": "Order intake",
      "provider": "orders",
      "requirers": ["shop"],
      "kind": "http",
      "meaning": "POST /orders",
      "evidence": ["services/orders/src/api/routes.ts"]
    }
  ]
}
```

`services/orders/component-map.json` describes only the inside of `orders`:

```json
{
  "components": [
    { "id": "api", "name": "Intake", "parent": null, "paths": ["src/api/"], "meaning": "Accepts orders" },
    { "id": "store", "name": "Order book", "parent": null, "paths": ["src/store/"], "meaning": "Keeps orders" }
  ],
  "interfaces": [
    {
      "id": "order-book",
      "name": "Order book",
      "provider": "store",
      "requirers": ["api"],
      "meaning": "Saves and reads orders",
      "bind": ["saveOrder", "src/store/read.ts:OrderReader#*"]
    }
  ]
}
```

The hub joins the files into one model:

- `map` is a path relative to the directory of the file that holds it. It must
  stay inside the repository, and a file can be linked once.
- A linked file's top-level components (`"parent": null`) become parts of the
  linking component.
- A linked file's `paths`, `evidence` files and `path/file.ts:name` bind
  entries are relative to its own directory; `""` claims that directory.
- A linked file's component and interface ids are prefixed with the linking
  component's id and a dot (`orders.api`, `orders.order-book`). An id the file
  does not define is left as it is.
- The root file's title is the map's title. A linked file can link further.

The root file alone is a valid model of the top level, so the overview does
not depend on any service's internals. A linked file moves with its directory.

`srev map check --session <id>` and `srev map submit --session <id>` without
`--model` use the committed map and print the files they joined
(`POST /api/sessions/<id>/map/repository/check`,
`PUT /api/sessions/<id>/map/repository`). A file that cannot be joined is
reported as a `model` issue. The page marks a stored committed map as
"repository map" and names its files.

The committed map describes the working tree and is checked against it. In a
review session the hub applies the same model to the base commit as well,
without requiring it to pass there, and stores the difference as the change:
a part whose files the base lacks is added, a call the base lacks is a new
dependency. A call across parts that the committed map does not declare fails
the check, so the change has to update the map.

Without a component manifest, the [shape of a change](component-manifest.md)
takes its components from the committed map.

## Planned components and interfaces

A map can hold parts of a design that the code does not hold yet: a new
component with its OpenSpec proposal, drawn alone or beside the existing
system. The page draws planned parts in their own colour with a dashed
outline.

```json
{ "id": "billing", "name": "Billing", "parent": "orchestrator", "planned": true, "meaning": "Invoices customers" },
{ "id": "invoicing", "name": "Invoicing", "parent": "billing", "meaning": "Builds invoices" }
```

```json
{
  "id": "invoices",
  "name": "Invoices",
  "provider": "billing",
  "requirers": ["api"],
  "planned": true,
  "meaning": "A customer's invoices",
  "handledBy": ["invoicing"]
}
```

- **Planned components** set `planned`. Their parts are planned with them.
  `paths` are optional and say where the code will live.
- **Planned interfaces** set `planned` and have no `bind` or `evidence`; their
  requirers need no call sites. Every interface of a planned component is
  planned.
- **Declared delegation.** `handledBy` lists the parts inside the provider that
  will handle a planned interface. `usedBy` lists the parts inside a requirer
  that will use an interface; it is allowed on a planned interface, and on an
  implemented one for parts that are planned.
- **Planned requirers.** A planned component can be a declared requirer of an
  implemented interface without call sites.

The check has no code to compare planned elements with. It verifies their
structure, refuses a planned component that owns indexed files, and reports
how many components and interfaces are planned. Everything that is not planned
is checked as usual. When the code exists, remove `planned` and add the
bindings; the model then checks the implementation.

A repository that holds only a design needs one commit for a session. Roots
without sources of their language are not indexed, so the index is empty and
the map consists of planned parts.

## The check

A reference is a use of a function, method or value defined in another file,
or a use of a class as a value (construction, a call, static access,
`instanceof`, passing it as an argument). Type annotations, generic arguments
and member accesses on data (object fields, literal properties) are type-only;
type-only dependencies between components are reported separately. Import
statements and `export … from` re-exports are not references. For each reference the hub finds the level where it crosses
between two sibling components.

The hub stores a map only when the check finds no issue:

| Rule       | Issue                                                                                                                               |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| model      | The model's structure: unknown ids, parent cycles, requirers that are not siblings, the utility and external rules                  |
| coverage   | A reference between sibling components that no interface of the provider binds                                                      |
| binding    | A bind entry that matches nothing or several files, or a symbol bound by two interfaces of one provider                             |
| requirer   | A declared requirer of an in-process interface with no call sites, or with only call sites that scoped undeclared entries cover     |
| undeclared | A requirer using an interface without being declared or listed as undeclared with a reason, or an undeclared entry with no such use |
| evidence   | A cross-process interface without evidence files, or with files that do not exist or lie outside the components it connects         |
| utility    | A utility calling a visible component                                                                                               |
| planned    | A planned component that owns indexed files                                                                                         |

The report also lists, without blocking: unclaimed files (files under the
mapped directories that no component claims, or that fall through to a
component with parts), references starting in them, hidden utility references,
type-only dependencies, and index gaps.

Delegation is derived: when a component provides an interface, the parts whose
files hold its bindings (or its provider-side evidence) receive it; when a
component requires one, the parts holding the call sites (or requirer-side
evidence) receive the socket.

## Reviewing a change on the map

In a review session (one created with a base branch or commit), the map
describes the code before the change, and the page marks the change on top
of it. The hub checks out the session's base commit as a shared clone in a
per-user cache directory (nothing is written into the reviewed repository),
indexes it, and runs the evidence and the check there. The clone runs no git
hooks and leaves LFS files as pointers. The agent models the base as it would
any codebase; the change never enters the model, except for components for
code the change adds. The evidence lists the directories of added files, and
the agent can add a component for a new module there: its paths match no base
file, so the check accepts it, and it carries no interfaces.

On submit the hub applies the model to the working tree and compares:

| Mark               | Meaning                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| Changed part       | The part owns changed review items or changed files; the box shows "N changed · M reviewed".                  |
| Added part         | The part has files in the working tree and none at the base.                                                  |
| Removed part       | The part has files at the base and none in the working tree.                                                  |
| New dependency     | A requirer calls an interface it did not call at the base.                                                    |
| Removed dependency | A requirer no longer calls an interface it called at the base.                                                |
| Changed dependency | The calling functions differ between base and head.                                                           |
| New surface        | A call across parts reaches a symbol no interface binds; drawn as an extra interface of the provider.         |
| Contract touched   | A bound function changed, a binding no longer resolves, or a cross-process interface's evidence file changed. |
| Not placed         | A changed file no part claims; listed at the level it falls to.                                               |

Selecting a part with no parts of its own lists its changed items in the
review's walk order, tests with the item they are attached to. Selecting an
item opens it in the review view, where marks and comments work as in the
walk; the walk and the map share the same progress.

Calls are compared by calling function and called symbol, so code that only
moved within a file is not marked. A call is marked only when its calling file
or the called definition's file changed; a difference between files the change
did not touch can only come from indexing the two checkouts (a workspace
package that resolves in one of them) and is left out. A new or removed cross-process connection
is not detected; only changes to its evidence files are. A cross-process
interface is placed in the part that holds its evidence in the working tree.

## Languages and limits

TypeScript/JavaScript and Python are mapped. Java and C# roots appear as index
gaps marked "not yet mapped". Failed indexer roots, skipped toolchains and
tracked source files that no indexed project includes (a script outside every
`tsconfig.json`) are gaps too; the page shows every gap.

References come from SCIP indexes and are static: dynamic dispatch, dependency
injection and string-keyed registries can hide calls. Cross-process interfaces
come from reading code and are not traced.

The map is stored per session. When the working tree changes, the page marks
it stale; recreate the session and the map for the current code. A
whole-repository session (`--base empty`) maps the working tree.

## Third-party software

The page lays out diagrams with [elkjs](https://github.com/kieler/elkjs) 0.12.2,
licensed under the Eclipse Public License 2.0. The web build ships its notice
in `THIRD-PARTY-NOTICES.txt`, and an exported map page carries it in an HTML
comment.
