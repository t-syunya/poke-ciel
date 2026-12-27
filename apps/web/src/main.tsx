import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { shellGate } from "./shellGate";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing root element");
root.textContent = "画面を準備しています。更新中の場合は完了を待っています。";

void shellGate.start().then(
  () => {
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  },
  () => {
    root.textContent = "画面を安全に準備できませんでした。再読込してください。";
  },
);
