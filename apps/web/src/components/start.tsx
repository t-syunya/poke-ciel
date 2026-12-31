import { createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import "../styles.css";
import { workspaceStyles } from "../battlePresentationStyles";
import "./ComponentCatalog.css";
import { ComponentCatalog } from "./ComponentCatalog";
import { componentExamples } from "./examples";

export function start(root: HTMLElement) {
  if (!import.meta.env.DEV || location.pathname !== "/components.html") {
    throw new Error("開発用の専用URLで起動してください。");
  }
  createRoot(root).render(
    createElement(
      Fragment,
      null,
      createElement("style", null, workspaceStyles),
      createElement(ComponentCatalog, { examples: componentExamples }),
    ),
  );
}
