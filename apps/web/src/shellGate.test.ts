import { expect, it } from "vitest";
import { ShellGate } from "./shellGate";

// Node 24 provides the real Web Locks implementation. These tests exercise
// lock ownership/ordering; browser controller replacement remains an e2e check.
const locks = globalThis.navigator.locks as unknown as LockManager;

it("close中の再起動は解放を待って新しい共有lockを取得する", async () => {
  const gate = new ShellGate(locks);
  const other = new ShellGate(locks);
  await gate.start();
  const closing = Promise.all([gate.close(), gate.close()]);
  const restarting = gate.start();
  await expect(gate.beginUpdate()).rejects.toThrow("shell_update_unavailable");
  await closing;
  await restarting;
  await other.start();
  // A resolved restart must own a shared lock and block another tab's update.
  await expect(other.beginUpdate()).rejects.toThrow("shell_update_blocked");
  await gate.close();
  await other.beginUpdate();
  await other.endUpdate();
  await other.close();
});

it("同じ画面の並行起動は共有lockを一つだけ取得し、更新時に全て解放する", async () => {
  const gate = new ShellGate(locks);
  await Promise.all([gate.start(), gate.start(), gate.start()]);
  await gate.beginUpdate();
  await gate.endUpdate();
  await gate.close();
  const next = new ShellGate(locks);
  await next.start();
  await next.beginUpdate();
  await next.endUpdate();
  await next.close();
});

it("別タブの更新中の並行起動をcloseすると、取得完了後に共有lockを返す", async () => {
  const updating = new ShellGate(locks);
  const opening = new ShellGate(locks);
  await updating.start();
  await updating.beginUpdate();
  const starts = Promise.all([opening.start(), opening.start()]);
  let closed = false;
  const closing = opening.close().then(() => {
    closed = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(closed).toBe(false);
  await updating.endUpdate();
  await starts;
  await closing;
  await updating.beginUpdate();
  await updating.endUpdate();
  await updating.close();
});

it("別タブの実行中は更新を拒否し、共有lockを戻して再試行できる", async () => {
  const first = new ShellGate(locks);
  const other = new ShellGate(locks);
  await first.start();
  await other.start();
  await expect(first.beginUpdate()).rejects.toThrow("shell_update_blocked");
  await expect(other.beginUpdate()).rejects.toThrow("shell_update_blocked");
  await other.close();
  await first.beginUpdate();
  await expect(first.beginUpdate()).rejects.toThrow("shell_update_unavailable");
  await expect(first.close()).rejects.toThrow("shell_update_in_progress");
  await first.endUpdate();
  await first.close();
});

it("更新中に開いたタブは起動を待ち、明示失敗から再開すると更新を妨げる", async () => {
  const updating = new ShellGate(locks);
  const opening = new ShellGate(locks);
  await updating.start();
  await updating.beginUpdate();
  let started = false;
  const pending = opening.start().then(() => {
    started = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(started).toBe(false);
  // The update owns the exclusive lock until a known failure or page teardown.
  await expect(updating.close()).rejects.toThrow("shell_update_in_progress");
  expect(started).toBe(false);
  await updating.endUpdate();
  await pending;
  expect(started).toBe(true);
  await expect(updating.beginUpdate()).rejects.toThrow("shell_update_blocked");
  await opening.close();
  await updating.beginUpdate();
  await updating.endUpdate();
  await updating.close();
});

it("Web Locksなしでは通常起動だけ許可し強制更新を拒否する", async () => {
  const gate = new ShellGate(undefined);
  await gate.start();
  await expect(gate.beginUpdate()).rejects.toThrow("shell_update_unavailable");
  await gate.endUpdate();
  await gate.close();
});

it("並行起動の取得失敗を全呼出元に返し、次の起動は再取得する", async () => {
  let requests = 0;
  const manager = {
    request(...args: Parameters<LockManager["request"]>) {
      requests++;
      if (requests === 1)
        return Promise.reject(new Error("lock service unavailable"));
      return locks.request(...args);
    },
  } as LockManager;
  const gate = new ShellGate(manager);
  const results = await Promise.allSettled([gate.start(), gate.start()]);
  expect(requests).toBe(1);
  for (const result of results) {
    expect(result.status).toBe("rejected");
    if (result.status === "rejected")
      expect(result.reason.message).toBe("lock service unavailable");
  }
  await gate.start();
  expect(requests).toBe(2);
  await gate.beginUpdate();
  await gate.endUpdate();
  await gate.close();
});

it("close待機中の取得失敗は再起動にも伝播し、次回は回復する", async () => {
  let requests = 0;
  let rejectAcquisition: (reason: Error) => void = () => {};
  const manager = {
    request(...args: Parameters<LockManager["request"]>) {
      if (++requests === 1)
        return new Promise<void>((_resolve, reject) => {
          rejectAcquisition = reject;
        });
      return locks.request(...args);
    },
  } as LockManager;
  const gate = new ShellGate(manager);
  const starting = gate.start();
  const closing = gate.close();
  const restarting = gate.start();
  const results = Promise.allSettled([starting, closing, restarting]);
  rejectAcquisition(new Error("lock service unavailable"));
  for (const result of await results) {
    expect(result.status).toBe("rejected");
    if (result.status === "rejected")
      expect(result.reason.message).toBe("lock service unavailable");
  }
  await gate.start();
  expect(requests).toBe(2);
  await gate.beginUpdate();
  await gate.endUpdate();
  await gate.close();
});

it("lock取得失敗を伝播し、lockが復旧すれば通常起動できる", async () => {
  let broken = true;
  const manager = {
    request(...args: Parameters<LockManager["request"]>) {
      if (broken) return Promise.reject(new Error("lock service unavailable"));
      return locks.request(...args);
    },
  } as LockManager;
  const gate = new ShellGate(manager);
  await expect(gate.start()).rejects.toThrow("lock service unavailable");
  broken = false;
  await gate.start();
  broken = true;
  await expect(gate.beginUpdate()).rejects.toThrow("lock service unavailable");
  broken = false;
  await gate.start();
  // A failed reacquisition must not make a later update think it is still busy.
  await gate.beginUpdate();
  await gate.endUpdate();
  await gate.close();
});

it("更新終了時の共有lock再取得に失敗しても明示的に再起動して次の更新ができる", async () => {
  let broken = false;
  const manager = {
    request(...args: Parameters<LockManager["request"]>) {
      if (broken) return Promise.reject(new Error("lock service unavailable"));
      return locks.request(...args);
    },
  } as LockManager;
  const gate = new ShellGate(manager);
  const other = new ShellGate(locks);
  await gate.start();
  await gate.beginUpdate();
  broken = true;
  await expect(gate.endUpdate()).rejects.toThrow("lock service unavailable");
  await expect(gate.beginUpdate()).rejects.toThrow("shell_update_unavailable");
  // The failed reacquisition must not retain the exclusive update lock.
  await other.start();
  await other.beginUpdate();
  await other.endUpdate();
  broken = false;
  await gate.start();
  await expect(gate.beginUpdate()).rejects.toThrow("shell_update_blocked");
  await other.close();
  await gate.beginUpdate();
  await gate.endUpdate();
  await gate.close();
});

it("更新の所有確認lockを実行lockと同じ所有者で保持し、終了時に解放する", async () => {
  const gate = new ShellGate(locks);
  await gate.start();
  const witness = await gate.beginUpdate();
  expect(witness).toMatch(/^poke-ciel-shell-owner-[0-9a-f-]{36}$/);
  const held = (await locks.query()).held ?? [];
  const execution = held.find(
    (lock) => lock.name === "poke-ciel-shell-execution",
  );
  const proof = held.find((lock) => lock.name === witness);
  expect(execution?.mode).toBe("exclusive");
  expect(proof?.mode).toBe("exclusive");
  expect(proof?.clientId).toBe(execution?.clientId);
  await gate.endUpdate();
  expect(
    (await locks.query()).held?.some((lock) => lock.name === witness),
  ).toBe(false);
  const next = await gate.beginUpdate();
  expect(next).not.toBe(witness);
  await gate.endUpdate();
  await gate.close();
});
