import { expect, it, vi } from "vitest";
import { watchShellUpdates, watchShellWaiting } from "./shellUpdates";

it("待機版を初回とinstall状態変更で検査し、旧installerと停止後のイベントを解除する", () => {
  const first = new EventTarget();
  const second = new EventTarget();
  const registration = Object.assign(new EventTarget(), {
    installing: first as EventTarget | null,
  });
  const inspect = vi.fn();
  const stop = watchShellWaiting(registration, inspect);
  expect(inspect).toHaveBeenCalledTimes(1);
  first.dispatchEvent(new Event("statechange"));
  expect(inspect).toHaveBeenCalledTimes(2);
  registration.installing = second;
  registration.dispatchEvent(new Event("updatefound"));
  expect(inspect).toHaveBeenCalledTimes(3);
  first.dispatchEvent(new Event("statechange"));
  expect(inspect).toHaveBeenCalledTimes(3);
  second.dispatchEvent(new Event("statechange"));
  expect(inspect).toHaveBeenCalledTimes(4);
  stop();
  stop();
  second.dispatchEvent(new Event("statechange"));
  registration.dispatchEvent(new Event("updatefound"));
  expect(inspect).toHaveBeenCalledTimes(4);
});

it("installerがない登録と失敗後の再installも監視する", () => {
  const registration = Object.assign(new EventTarget(), {
    installing: null as EventTarget | null,
  });
  const inspect = vi.fn();
  const stop = watchShellWaiting(registration, inspect);
  const installer = new EventTarget();
  registration.installing = installer;
  registration.dispatchEvent(new Event("updatefound"));
  installer.dispatchEvent(new Event("statechange"));
  expect(inspect).toHaveBeenCalledTimes(3);
  registration.installing = null;
  registration.dispatchEvent(new Event("updatefound"));
  installer.dispatchEvent(new Event("statechange"));
  expect(inspect).toHaveBeenCalledTimes(4);
  stop();
});

it("起動時の待機Workerから置換・消失を追跡し、旧Workerと停止後の通知を解除する", () => {
  const first = new EventTarget();
  const second = new EventTarget();
  const registration = Object.assign(new EventTarget(), {
    installing: null as EventTarget | null,
    waiting: first as EventTarget | null,
  });
  const inspect = vi.fn();
  const stop = watchShellWaiting(registration, inspect);
  registration.installing = second;
  registration.dispatchEvent(new Event("updatefound"));
  registration.installing = null;
  registration.waiting = second;
  second.dispatchEvent(new Event("statechange"));
  expect(inspect).toHaveBeenCalledTimes(3);
  first.dispatchEvent(new Event("statechange"));
  expect(inspect).toHaveBeenCalledTimes(3);
  registration.waiting = null;
  second.dispatchEvent(new Event("statechange"));
  expect(inspect).toHaveBeenCalledTimes(4);
  second.dispatchEvent(new Event("statechange"));
  expect(inspect).toHaveBeenCalledTimes(4);
  registration.waiting = first;
  registration.dispatchEvent(new Event("updatefound"));
  stop();
  first.dispatchEvent(new Event("statechange"));
  registration.dispatchEvent(new Event("updatefound"));
  expect(inspect).toHaveBeenCalledTimes(5);
});

it("同じWorkerがinstallingとwaitingを兼ねても状態変更を一度だけ通知する", () => {
  const worker = new EventTarget();
  const registration = Object.assign(new EventTarget(), {
    installing: worker as EventTarget | null,
    waiting: worker as EventTarget | null,
  });
  const inspect = vi.fn();
  const stop = watchShellWaiting(registration, inspect);
  worker.dispatchEvent(new Event("statechange"));
  expect(inspect).toHaveBeenCalledTimes(2);
  registration.installing = null;
  worker.dispatchEvent(new Event("statechange"));
  expect(inspect).toHaveBeenCalledTimes(3);
  stop();
  worker.dispatchEvent(new Event("statechange"));
  expect(inspect).toHaveBeenCalledTimes(3);
});

function fixture(update: () => Promise<void>) {
  const connection = new EventTarget();
  const visibility = new EventTarget();
  const state = { online: true, visible: true };
  const registration = { update: vi.fn(update) };
  const stop = watchShellUpdates(
    registration,
    connection,
    visibility,
    () => state.online && state.visible,
  );
  return {
    state,
    registration,
    stop,
    online: () => connection.dispatchEvent(new Event("online")),
    visible: () => visibility.dispatchEvent(new Event("visibilitychange")),
  };
}

it("復帰と再接続で公開版を確認し、非表示とofflineでは確認しない", async () => {
  const f = fixture(async () => {});
  expect(f.registration.update).not.toHaveBeenCalled();
  f.state.online = false;
  f.visible();
  f.state.online = true;
  f.state.visible = false;
  f.online();
  expect(f.registration.update).not.toHaveBeenCalled();
  f.state.visible = true;
  f.visible();
  await Promise.resolve();
  f.online();
  await Promise.resolve();
  expect(f.registration.update).toHaveBeenCalledTimes(2);
  f.stop();
  f.online();
  f.visible();
  expect(f.registration.update).toHaveBeenCalledTimes(2);
});

it("確認中のイベントをまとめ、失敗後の復帰で再試行する", async () => {
  let reject!: (error: Error) => void;
  const f = fixture(
    () =>
      new Promise<void>((_resolve, fail) => {
        reject = fail;
      }),
  );
  f.online();
  f.visible();
  f.online();
  expect(f.registration.update).toHaveBeenCalledTimes(1);
  f.registration.update.mockResolvedValue();
  reject(new Error("offline during update"));
  await Promise.resolve();
  expect(f.registration.update).toHaveBeenCalledTimes(2);
  await Promise.resolve();
  f.stop();
});

it("保留確認は成功後も一度にまとめ、完了時のoffline・非表示・停止では実行しない", async () => {
  for (const mode of ["ready", "offline", "hidden", "stopped"]) {
    let finish!: () => void;
    const f = fixture(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    f.online();
    f.online();
    f.visible();
    f.registration.update.mockResolvedValue();
    if (mode === "offline") f.state.online = false;
    if (mode === "hidden") f.state.visible = false;
    if (mode === "stopped") f.stop();
    finish();
    await Promise.resolve();
    expect(f.registration.update).toHaveBeenCalledTimes(
      mode === "ready" ? 2 : 1,
    );
    await Promise.resolve();
    f.stop();
  }
});

it("同期例外も回復でき、停止後の遅延完了から再確認を始めない", async () => {
  const f = fixture(() => {
    throw new Error("registration unavailable");
  });
  f.online();
  expect(f.registration.update).toHaveBeenCalledTimes(1);
  let finish!: () => void;
  f.registration.update.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  f.visible();
  f.stop();
  f.stop();
  finish();
  await Promise.resolve();
  f.online();
  f.visible();
  expect(f.registration.update).toHaveBeenCalledTimes(2);
});
