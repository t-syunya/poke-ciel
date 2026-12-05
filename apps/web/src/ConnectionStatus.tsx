import { useEffect, useState } from "react";
import { shellGate } from "./shellGate";
import { watchShellUpdates, watchShellWaiting } from "./shellUpdates";

export function ConnectionStatus({
  updateSafe = false,
  battleActive = false,
  onUpdating,
}: {
  updateSafe?: boolean;
  battleActive?: boolean;
  onUpdating: (value: boolean) => void;
}) {
  const [offline, setOffline] = useState(false);
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const [failed, setFailed] = useState(false);
  const [applyingWorker, setApplyingWorker] = useState<ServiceWorker | null>(
    null,
  );
  const applying = applyingWorker !== null;
  const [updateError, setUpdateError] = useState<string | null>(null);
  useEffect(() => {
    if (!applyingWorker) return;
    let active = true;
    let finishing = false;
    let timeout: number | undefined;
    const fail = async (message: string) => {
      if (finishing) return;
      finishing = true;
      window.clearTimeout(timeout);
      try {
        await shellGate.endUpdate();
      } catch {
        // Keep private UI stopped if the shared execution lock cannot return.
        if (active)
          setUpdateError(
            "画面を安全に再開できませんでした。再読込してください。",
          );
        return;
      }
      if (!active) return;
      setUpdateError(message);
      setApplyingWorker(null);
      onUpdating(false);
    };
    const receive = (event: MessageEvent) => {
      if (event.source !== applyingWorker) return;
      if (event.data?.type === "activation-blocked")
        void fail("他のタブを閉じてから、もう一度更新を適用してください。");
      if (event.data?.type === "activation-failed")
        void fail("更新を適用できませんでした。もう一度お試しください。");
    };
    const reload = () => location.reload();
    navigator.serviceWorker.addEventListener("message", receive);
    navigator.serviceWorker.addEventListener("controllerchange", reload);
    void shellGate.beginUpdate().then(
      (witness) => {
        if (!active) {
          void shellGate.endUpdate();
          return;
        }
        timeout = window.setTimeout(() => {
          // Delivery may already have triggered skipWaiting. An unknown
          // outcome cannot release the lock and resume an old shell.
          finishing = true;
          setUpdateError(
            "更新の応答を確認できませんでした。再読込して確認してください。",
          );
        }, 10000);
        try {
          applyingWorker.postMessage({ type: "activate-approved", witness });
        } catch {
          void fail("更新を適用できませんでした。もう一度お試しください。");
        }
      },
      () =>
        void fail(
          "他のタブを閉じてから、もう一度更新を適用してください。Web Locksが利用できない場合はタブを閉じて開き直してください。",
        ),
    );
    return () => {
      active = false;
      window.clearTimeout(timeout);
      navigator.serviceWorker.removeEventListener("message", receive);
      navigator.serviceWorker.removeEventListener("controllerchange", reload);
    };
  }, [applyingWorker, onUpdating]);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    let active = true;
    let registration: ServiceWorkerRegistration | undefined;
    let stopUpdates: (() => void) | undefined;
    let stopWaiting: (() => void) | undefined;
    const inspect = () => {
      if (active)
        setWaiting(
          navigator.serviceWorker.controller
            ? (registration?.waiting ?? null)
            : null,
        );
    };
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js", { updateViaCache: "none" })
        .then((value) => {
          if (!active) return;
          registration = value;
          stopUpdates = watchShellUpdates(
            value,
            window,
            document,
            () => navigator.onLine && document.visibilityState === "visible",
          );
          stopWaiting = watchShellWaiting(value, inspect);
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    } else setFailed(true);
    return () => {
      active = false;
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      stopWaiting?.();
      stopUpdates?.();
    };
  }, []);
  return (
    <section aria-label="接続と更新">
      <output>
        {offline
          ? "オフラインです。保存済み画面を利用しています。接続が必要な操作は利用できません。"
          : "オンラインです。"}
      </output>
      {failed && (
        <p>
          オフライン用画面を準備できませんでした。接続後に再読込してください。
        </p>
      )}
      {waiting && (
        <>
          <p>
            更新があります。対戦と未同期の保存を終えてから適用してください。
            このアプリの他のタブを閉じてから操作してください。
          </p>
          <button
            type="button"
            disabled={!updateSafe || battleActive || applying}
            onClick={() => {
              if (!updateSafe || battleActive || applying) return;
              onUpdating(true);
              setUpdateError(null);
              setApplyingWorker(waiting);
            }}
          >
            保存を終えて更新を適用
          </button>
        </>
      )}
      {updateError && <output>{updateError}</output>}
    </section>
  );
}
