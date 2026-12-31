import { createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import "../styles.css";
import {
  WorkspaceNavigation,
  type WorkspacePage,
} from "../WorkspaceNavigation";

function Components() {
  const [current, setCurrent] = useState<WorkspacePage>("battle");
  return createElement(WorkspaceNavigation, {
    current,
    onNavigate: setCurrent,
    battle: createElement("p", null, "対戦の内容"),
    history: createElement("input", {
      "aria-label": "履歴の未送信入力",
      defaultValue: "",
    }),
    collection: createElement("p", null, "管理の内容"),
    calculation: createElement("p", null, "計算の内容"),
    statistics: createElement("p", null, "統計の内容"),
    data: createElement("p", null, "データの内容"),
  });
}

export function start(root: HTMLElement) {
  if (!import.meta.env.DEV || location.pathname !== "/components.html") {
    throw new Error("開発用の専用URLで起動してください。");
  }
  createRoot(root).render(createElement(Components));
}
