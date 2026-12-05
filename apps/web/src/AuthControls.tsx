import { useState } from "react";
import { authRedirect } from "./authRedirect";

export function AuthControls({
  signedIn,
  onSignOut,
}: {
  signedIn: boolean;
  onSignOut: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function signIn(provider: "discord" | "google") {
    setBusy(true);
    setError(false);
    try {
      const response = await fetch("/api/auth/sign-in/social", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, callbackURL: "/" }),
      });
      if (!response.ok) throw new Error();
      const value = await response.json();
      location.assign(authRedirect(provider, value.url));
    } catch {
      setError(true);
      setBusy(false);
    }
  }
  async function signOut() {
    // Hide private views before waiting for a possibly disconnected server.
    onSignOut();
    setBusy(true);
    setError(false);
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="アカウント">
      {signedIn ? (
        <button type="button" disabled={busy} onClick={() => void signOut()}>
          ログアウト
        </button>
      ) : (
        <>
          <p>招待と管理者の承認が必要です。</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void signIn("discord")}
          >
            Discordでログイン
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void signIn("google")}
          >
            Googleでログイン
          </button>
        </>
      )}
      {error && (
        <p role="alert">
          認証操作を完了できませんでした。接続と招待・承認状態を確認してください。
        </p>
      )}
    </section>
  );
}
