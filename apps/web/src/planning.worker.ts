import { planBuilds } from "../../../packages/planning/src/index";

self.onmessage = async (event) => {
  const { requestId, master, input } = event.data;
  try {
    const report = await planBuilds(
      master,
      input,
      (completed, total) =>
        self.postMessage({ requestId, kind: "progress", completed, total }),
      () => new Promise((resolve) => setTimeout(resolve, 0)),
    );
    self.postMessage({ requestId, kind: "result", report });
  } catch {
    self.postMessage({ requestId, kind: "failed" });
  }
};
