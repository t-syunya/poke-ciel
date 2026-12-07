import { readMaster } from "../../../scripts/master/catalog.mjs";
import { createMetaCatalog } from "./catalog";

type NamedEntry = { id: string; nameJa: string; aliases: string[] };

// Node/offline composition only. Reuse M01's hash and version checks before
// exposing its names to statistics. Nature names remain an explicit reviewed
// table: M01 does not provide them, and inference would invent provenance.
export async function readMetaMaster(
  storage: Parameters<typeof readMaster>[0],
  pointer: Parameters<typeof readMaster>[1],
  natures: NamedEntry[],
) {
  const master = await readMaster(storage, pointer);
  const bridge = createMetaCatalog({
    species: master.species,
    move: master.moves,
    held_item: master.items,
    ability: master.abilities,
    stat_alignment: natures,
  });
  return { ...bridge, dataVersion: master.dataVersion };
}
