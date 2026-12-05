// Vite embeds the trusted, version-specific script in the host bundle.
// Each constructor still creates a new Worker.
declare module "*?worker&inline" {
  const createWorker: new (options?: WorkerOptions) => Worker;
  export default createWorker;
}
