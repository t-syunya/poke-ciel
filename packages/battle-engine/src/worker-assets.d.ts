// Vite bundles each trusted entry into the host so a fresh Worker does not
// require a separate script fetch. Each constructor still creates a new Worker.
declare module "*?worker&inline" {
  const createWorker: new (options?: WorkerOptions) => Worker;
  export default createWorker;
}
