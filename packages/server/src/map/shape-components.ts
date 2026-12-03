// The components of a repository's committed map, in the form the shape of a
// change uses: every part with its meaning, the cross-process interfaces it
// serves as its contracts, and the requirers of those interfaces as its
// consumers. In-process interfaces are bound to symbols, which only the index
// can place in files, so they are left to the map view.
import { ComponentTree } from "./ownership.js";
import type { MapModel } from "./types.js";

interface ModelComponent {
  id: string;
  description?: string;
  paths: string[];
  criticality: "normal";
  contracts: { kind: string; paths: string[] }[];
  consumers: string[];
  /** The components this one is a part of, nearest first. */
  within: string[];
}

export interface ModelComponents {
  components: ModelComponent[];
  /** The deepest component whose paths claim the file. */
  ownerOf: (file: string) => string | undefined;
}

export function componentsOfModel(model: MapModel): ModelComponents {
  const tree = new ComponentTree(model.components);
  const components = new Map(
    model.components.map((c): [string, ModelComponent] => [
      c.id,
      {
        id: c.id,
        ...(c.meaning ? { description: c.meaning } : {}),
        paths: [],
        criticality: "normal",
        contracts: [],
        consumers: [],
        within: tree.ancestors(c.id).slice(1),
      },
    ]),
  );
  for (const iface of model.interfaces.filter((i) => i.kind !== undefined)) {
    const kind = `${iface.name} (${iface.kind})`;
    for (const file of iface.evidence) {
      const owner = tree.ownerOf(file);
      if (!owner || !tree.within(owner, iface.provider)) continue;
      const serving = components.get(owner)!;
      const contract = serving.contracts.find((c) => c.kind === kind);
      if (contract) contract.paths.push(file);
      else serving.contracts.push({ kind, paths: [file] });
      serving.consumers = [...new Set([...serving.consumers, ...iface.requirers])];
    }
  }
  return { components: [...components.values()], ownerOf: (file) => tree.ownerOf(file) };
}
