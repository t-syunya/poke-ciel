// Vite emits trusted, version-specific classic Worker bundles at fixed URLs.
declare module "*?worker" {
  const createWorker: new (options?: WorkerOptions) => Worker;
  export default createWorker;
}
