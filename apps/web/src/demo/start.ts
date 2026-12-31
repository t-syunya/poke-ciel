import { createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  type BattleWorkspaceInitialState,
  prepareInitialBattle,
} from "../battlePreparation";
import "../styles.css";
import { createDemoBattleStore } from "./battles";
import { createDemoBattleCatalog } from "./catalog";
import { DemoEntry } from "./DemoEntry";
import { createDemoData } from "./data";

export async function start(root: HTMLElement) {
  if (!import.meta.env.DEV || location.pathname !== "/demo.html") {
    throw new Error("開発用の専用URLで起動してください。");
  }
  await createDemoData();
  const store = await createDemoBattleStore();
  let battleIds: string[];
  let initialBattle: BattleWorkspaceInitialState;
  let catalog: Awaited<ReturnType<typeof createDemoBattleCatalog>>;
  try {
    const rows = await store.list();
    const [row] = rows;
    if (!row) throw new Error("Demo battle required");
    catalog = await createDemoBattleCatalog();
    initialBattle = prepareInitialBattle(row, catalog);
    battleIds = rows.map(({ id }) => id);
  } catch (error) {
    store.close();
    throw error;
  }
  createRoot(root).render(
    createElement(DemoEntry, {
      store,
      battleIds,
      initialBattle,
      catalog,
    }),
  );
}
