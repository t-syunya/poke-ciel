// Vite emits a trusted, version-specific asset with a stable cacheable URL.
// Each constructor still creates a new Worker.
declare module "*?worker" {
  const createWorker: new (options?: WorkerOptions) => Worker;
  export default createWorker;
}
