import { createElement } from "react";
import { createRoot } from "react-dom/client";
import type { SyncSession } from "../../../../packages/sync/src/session.mjs";
import { BattleWorkspace } from "../BattleWorkspace";
import {
  type BattleWorkspaceInitialState,
  prepareInitialBattle,
} from "../battlePreparation";
import "../styles.css";
import { createDemoBattleStore } from "./battles";
import { createDemoBattleCatalog } from "./catalog";
import { createDemoData } from "./data";
import { demoBattleSelectionPolicy } from "./selection";

export async function start(root: HTMLElement) {
  if (!import.meta.env.DEV || location.pathname !== "/demo.html") {
    throw new Error("開発用の専用URLで起動してください。");
  }
  await createDemoData();
  const store = await createDemoBattleStore();
  let initialBattle: BattleWorkspaceInitialState;
  try {
    const [row] = await store.list();
    if (!row) throw new Error("Demo battle required");
    initialBattle = prepareInitialBattle(row, await createDemoBattleCatalog());
  } catch (error) {
    store.close();
    throw error;
  }
  createRoot(root).render(
    createElement(BattleWorkspace, {
      session: {} as SyncSession,
      owner: "demo",
      onEditing: () => {},
      onBattleState: () => {},
      localBattle: store,
      initialBattle,
      selectionPolicy: demoBattleSelectionPolicy,
    }),
  );
}
