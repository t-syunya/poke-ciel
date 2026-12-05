// All cooperating releases use the same origin-wide lock. A newly opened tab
// waits here before mounting private UI or starting synchronization.
const LOCK = "poke-ciel-shell-execution";
type Held = { release: () => Promise<void> };

export class ShellGate {
  private shared: Held | null = null;
  private exclusive: Held | null = null;
  private witness: Held | null = null;
  private changing = false;
  private starting: Promise<void> | null = null;
  private closing: Promise<void> | null = null;

  constructor(private locks: LockManager | undefined) {}

  private hold(
    mode: LockMode,
    ifAvailable = false,
    name = LOCK,
  ): Promise<Held | null> {
    const locks = this.locks;
    if (!locks) return Promise.reject(new Error("shell_update_unavailable"));
    return new Promise((resolve, reject) => {
      let unlock: () => void;
      const lifetime = new Promise<void>((done) => {
        unlock = done;
      });
      const request = locks.request(
        name,
        { mode, ifAvailable },
        async (lock) => {
          if (!lock) {
            resolve(null);
            return;
          }
          resolve({
            async release() {
              unlock();
              await request;
            },
          });
          await lifetime;
        },
      );
      void request.catch(reject);
    });
  }

  async start() {
    // A start during release must acquire a new lock, not reuse the handle
    // whose release has already begun.
    if (this.closing) await this.closing;
    // Browsers without Web Locks can use the app, but cannot force activation.
    if (!this.locks || this.shared) return;
    // Coalesce callers even while acquisition waits behind another tab's
    // update. Otherwise the second result overwrites an unreleasable lock.
    if (!this.starting) {
      this.starting = this.hold("shared")
        .then((held) => {
          this.shared = held;
        })
        .finally(() => {
          this.starting = null;
        });
    }
    await this.starting;
  }

  async close() {
    if (this.changing) throw new Error("shell_update_in_progress");
    if (!this.closing) {
      this.closing = (async () => {
        await this.starting;
        await this.shared?.release();
        this.shared = null;
      })().finally(() => {
        this.closing = null;
      });
    }
    await this.closing;
  }

  async beginUpdate() {
    if (!this.locks || !this.shared || this.changing || this.closing)
      throw new Error("shell_update_unavailable");
    this.changing = true;
    try {
      await this.shared.release();
      this.shared = null;
      this.exclusive = await this.hold("exclusive", true);
      if (!this.exclusive) throw new Error("shell_update_blocked");
      const witness = `poke-ciel-shell-owner-${crypto.randomUUID()}`;
      this.witness = await this.hold("exclusive", true, witness);
      if (!this.witness) throw new Error("shell_update_blocked");
      return witness;
    } catch (error) {
      await this.witness?.release();
      this.witness = null;
      await this.exclusive?.release();
      this.exclusive = null;
      try {
        await this.start();
      } finally {
        this.changing = false;
      }
      throw error;
    }
  }

  async endUpdate() {
    await this.witness?.release();
    this.witness = null;
    if (this.exclusive) {
      await this.exclusive.release();
      this.exclusive = null;
    }
    // The exclusive lock has been released. A failed shared reacquisition
    // must still end the update operation, so a later start can recover and
    // authorize another explicit update. Keep release failures locked above.
    try {
      await this.start();
    } finally {
      this.changing = false;
    }
  }
}

export const shellGate = new ShellGate(globalThis.navigator?.locks);
