import { createRoot } from "react-dom/client";
import { MockWorkspace } from "./MockWorkspace";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
createRoot(root).render(<MockWorkspace />);
