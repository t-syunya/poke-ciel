import { createDemoBattleStore } from "./battles";
import { createDemoData } from "./data";

export async function start(root: HTMLElement) {
  if (!import.meta.env.DEV || location.pathname !== "/demo.html") {
    throw new Error("開発用の専用URLで起動してください。");
  }
  const [, store] = await Promise.all([
    createDemoData(),
    createDemoBattleStore(),
  ]);
  await store.list();
  root.textContent = "デモの準備ができました。";
}
