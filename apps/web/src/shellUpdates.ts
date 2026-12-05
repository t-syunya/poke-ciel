// Discover a release after reconnecting or returning to the app. Discovery
// never activates it: the existing battle/outbox/other-tab barrier still owns
// activation. Coalesce events so a slow update does not accumulate requests.
export function watchShellUpdates(
  registration: { update: () => Promise<unknown> },
  connection: EventTarget,
  visibility: EventTarget,
  available: () => boolean,
) {
  let stopped = false;
  let checking = false;
  let pending = false;
  const check = async () => {
    if (stopped || !available()) return;
    if (checking) {
      pending = true;
      return;
    }
    checking = true;
    try {
      do {
        pending = false;
        try {
          await registration.update();
        } catch {
          // Preserve the shell on failure. A reconnect during this request
          // still needs discovery after the obsolete request has settled.
        }
      } while (pending && !stopped && available());
    } finally {
      checking = false;
      pending = false;
    }
  };
  connection.addEventListener("online", check);
  visibility.addEventListener("visibilitychange", check);
  return () => {
    stopped = true;
    connection.removeEventListener("online", check);
    visibility.removeEventListener("visibilitychange", check);
  };
}
// A page can reopen with a waiting worker and no installer. Track both workers,
// including their transition/replacement, without attaching twice to one worker.
export function watchShellWaiting(
  registration: EventTarget & {
    installing: EventTarget | null;
    waiting?: EventTarget | null;
  },
  inspect: () => void,
) {
  let workers = new Set<EventTarget>();
  let stopped = false;
  const track = () => {
    if (stopped) return;
    const next = new Set(
      [registration.installing, registration.waiting].filter(
        (worker): worker is EventTarget => worker != null,
      ),
    );
    for (const worker of workers)
      if (!next.has(worker)) worker.removeEventListener("statechange", track);
    for (const worker of next)
      if (!workers.has(worker)) worker.addEventListener("statechange", track);
    workers = next;
    inspect();
  };
  registration.addEventListener("updatefound", track);
  track();
  return () => {
    stopped = true;
    registration.removeEventListener("updatefound", track);
    for (const worker of workers)
      worker.removeEventListener("statechange", track);
    workers.clear();
  };
}
