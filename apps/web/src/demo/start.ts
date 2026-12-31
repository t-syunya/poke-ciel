export function start(root: HTMLElement) {
  if (!import.meta.env.DEV || location.pathname !== "/demo.html") {
    throw new Error("開発用の専用URLで起動してください。");
  }
  root.textContent = "デモの準備ができました。";
}
