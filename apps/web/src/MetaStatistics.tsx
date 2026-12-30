import { useCallback, useEffect, useRef, useState } from "react";
import { temporaryEnvelopeSchema } from "../../../packages/domain/src/index";
import { categories, type MetaResult } from "../../../packages/meta/src/index";
import { parseMetaResponse } from "../../../packages/meta/src/response";
import { TemporaryView, type TemporaryViewState } from "./temporaryView";

const labels = {
  move: "技",
  held_item: "持ち物",
  ability: "特性",
  stat_alignment: "性格",
  stat_points: "能力配分（HP/攻撃/防御/特攻/特防/素早さ）",
  teammate: "仲間",
};
export function MetaContent({
  result,
  speciesName,
}: {
  result: MetaResult;
  speciesName?: string;
}) {
  if (result.status === "unavailable" || !result.data)
    return (
      <div className="meta-content">
        <div className="ui-card meta-summary">
          <p className="ui-status" data-tone="missing">
            環境統計は利用できません。未掲載候補を含め、統計による候補の除外は行いません。
          </p>
        </div>
      </div>
    );
  const data = result.data;
  return (
    <div className="meta-content">
      <div className="ui-card meta-summary">
        <p>{data.attribution}</p>
        <p>種族・フォルム: {speciesName ?? data.speciesId}</p>
        <details key={result.version}>
          <summary>環境統計の詳細</summary>
          <code>版: {result.version}</code>
        </details>
        <p>
          取得日: {new Date(data.fetchedAt).toISOString()} / 集計日:{" "}
          {data.sourceDate ?? "不明"}
        </p>
        {result.status === "stale" ? (
          <output className="ui-status" data-tone="warning">
            旧版: 更新待ち、または更新に失敗したため、旧正常版を表示しています。
          </output>
        ) : (
          <p className="ui-status" data-tone="success">
            正常
          </p>
        )}
        <p>
          周辺統計です。技などを結ぶ個体の結合確率ではありません。未掲載は0%を意味しません。
        </p>
      </div>
      <div className="meta-categories">
        {categories.map((category) => {
          const missing = data.missing.includes(category);
          const entries = data.groups[category];
          const state =
            entries.length === 0
              ? "unpublished"
              : missing
                ? "missing"
                : "fresh";
          return (
            <section
              key={category}
              className="ui-card meta-category"
              aria-label={labels[category]}
              data-state={state}
            >
              <h3>{labels[category]}</h3>
              {missing && (
                <p className="ui-status" data-tone="missing">
                  欠損あり
                </p>
              )}
              {entries.length ? (
                <ul>
                  {entries.map((entry) => (
                    <li key={entry.rank}>
                      {entry.rank}位 {entry.label}:{" "}
                      {entry.percentage === null
                        ? "割合不明"
                        : `${entry.percentage}%`}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="ui-status" data-tone="neutral">
                  掲載データなし
                </p>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

export function MetaLookup({
  speciesId,
  speciesName,
  onAuthenticationLost,
}: {
  speciesId: string;
  speciesName?: string;
  onAuthenticationLost?: () => void;
}) {
  const [response, setResponse] = useState<{
    speciesId: string;
    result: MetaResult;
  } | null>(null);
  // Generation changes replace this callback and cancel requests from the old session.
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setResponse(null);
    void fetch(`/api/meta?speciesId=${encodeURIComponent(speciesId)}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (result) => {
        if (result.status === 401 || result.status === 403) {
          if (active) onAuthenticationLost?.();
          throw new Error("unavailable");
        }
        if (!result.ok) throw new Error("unavailable");
        return parseMetaResponse(await result.json(), speciesId);
      })
      .then((result) => {
        if (active) setResponse({ speciesId, result });
      })
      .catch(() => {
        if (active)
          setResponse({
            speciesId,
            result: { status: "unavailable", version: null, data: null },
          });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [speciesId, onAuthenticationLost]);
  if (response?.speciesId !== speciesId) return <p>環境統計を取得中</p>;
  return (
    <MetaContent
      result={response.result}
      {...(speciesName === undefined ? {} : { speciesName })}
    />
  );
}

// Request identity and cleanup prevent a slow previous-form response from being
// rendered after switching species or signing out. Nothing is persisted offline.
export function MetaStatistics({ authenticated }: { authenticated: boolean }) {
  const [id, setId] = useState("");
  const [battleId, setBattleId] = useState("");
  const [revision, setRevision] = useState("0");
  const [selection, setSelection] = useState("");
  const [busy, setBusy] = useState(false);
  const identity = `${authenticated}:${id}:${battleId}:${revision}`;
  const currentIdentity = useRef(identity);
  const requestEpoch = useRef(0);
  currentIdentity.current = identity;
  const authority = useRef<TemporaryView | null>(null);
  const authorityHandlers = useRef<{
    load: ConstructorParameters<typeof TemporaryView>[0];
    notify: ConstructorParameters<typeof TemporaryView>[1];
  } | null>(null);
  const authorityState = useRef<TemporaryViewState>({
    status: "hidden",
    envelope: null,
  });
  const authorityReady = useCallback(() => {
    const state = authorityState.current;
    return (
      state.status === "ready" &&
      state.envelope?.battleId === battleId &&
      state.envelope.revision === Number(revision)
    );
  }, [battleId, revision]);
  const [result, setResult] = useState<{
    id: string;
    identity?: string;
    value: MetaResult;
  } | null>(null);
  useEffect(() => {
    setSelection("");
    setResult((prior) =>
      prior?.identity
        ? {
            id,
            identity,
            value: { status: "unavailable", version: null, data: null },
          }
        : prior,
    );
  }, [identity, id]);
  useEffect(() => {
    const epoch = ++requestEpoch.current;
    setResult(null);
    setSelection("");
    if (!authenticated || !/^[a-z0-9]{1,64}$/.test(id)) return;
    let active = true;
    const controller = new AbortController();
    void fetch(`/api/meta?speciesId=${encodeURIComponent(id)}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("unavailable");
        return parseMetaResponse(await response.json(), id);
      })
      .then((value) => {
        if (active && epoch === requestEpoch.current) setResult({ id, value });
      })
      .catch(() => {
        if (active && epoch === requestEpoch.current)
          setResult({
            id,
            value: { status: "unavailable", version: null, data: null },
          });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [authenticated, id]);
  useEffect(() => {
    let active = true;
    authorityHandlers.current = {
      load: async (selected) => {
        const response = await fetch(
          `/api/temporary/${encodeURIComponent(selected)}`,
          {
            credentials: "same-origin",
            cache: "no-store",
          },
        );
        if (!response.ok) throw new Error("unavailable");
        const envelope = temporaryEnvelopeSchema.parse(await response.json());
        if (envelope.revision !== Number(revision))
          throw new Error("revision changed");
        return envelope;
      },
      notify: (state) => {
        if (active) authorityState.current = state;
        if (
          active &&
          (state.status === "hidden" || state.status === "unavailable")
        ) {
          ++requestEpoch.current;
          setSelection(
            "参照を利用できません。対戦ID・版・期限を確認してください。",
          );
          setResult({
            id,
            identity,
            value: { status: "unavailable", version: null, data: null },
          });
        }
      },
    };
    // Preserve clock progress across selections, including wall-clock rollback.
    if (!authority.current)
      authority.current = new TemporaryView(
        (selected) => {
          const handlers = authorityHandlers.current;
          if (!handlers) throw new Error("unavailable");
          return handlers.load(selected);
        },
        (state) => authorityHandlers.current?.notify(state),
      );
    const view = authority.current;
    authorityState.current = { status: "hidden", envelope: null };
    const check = setInterval(() => view.check(), 250);
    const verify = setInterval(() => void view.verify(), 5000);
    const resume = () => {
      view.check();
      void view.verify();
    };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      active = false;
      clearInterval(check);
      clearInterval(verify);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
      view.hide();
    };
  }, [identity, revision, id]);
  const referenceIdentity = result?.identity;
  useEffect(() => {
    if (
      !authenticated ||
      busy ||
      !/^[a-z0-9]{1,64}$/.test(id) ||
      (referenceIdentity && referenceIdentity !== identity)
    )
      return;
    let active = true;
    let pending = false;
    const controller = new AbortController();
    const revalidate = async () => {
      if (pending) return;
      pending = true;
      const epoch = ++requestEpoch.current;
      try {
        const response = await fetch(
          referenceIdentity
            ? `/api/temporary/${encodeURIComponent(battleId)}/meta?speciesId=${encodeURIComponent(id)}&revision=${revision}`
            : `/api/meta?speciesId=${encodeURIComponent(id)}`,
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (!response.ok) throw new Error("unavailable");
        const value = parseMetaResponse(await response.json(), id);
        if (referenceIdentity) {
          const view = authority.current;
          if (!view) throw new Error("unavailable");
          if (authorityReady()) await view.verify();
          else await view.open(battleId);
          view.check();
          if (view !== authority.current || !authorityReady())
            throw new Error("unavailable");
        }
        if (active && epoch === requestEpoch.current)
          setResult({
            id,
            ...(referenceIdentity ? { identity: referenceIdentity } : {}),
            value,
          });
      } catch {
        if (active && epoch === requestEpoch.current)
          setResult({
            id,
            ...(referenceIdentity ? { identity: referenceIdentity } : {}),
            value: { status: "unavailable", version: null, data: null },
          });
      } finally {
        pending = false;
      }
    };
    const resume = () => void revalidate();
    const interval = setInterval(resume, 5000);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      active = false;
      controller.abort();
      clearInterval(interval);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [
    authenticated,
    busy,
    id,
    battleId,
    revision,
    identity,
    referenceIdentity,
    authorityReady,
  ]);
  if (!authenticated) return null;
  async function battleReference(retain: boolean) {
    const epoch = ++requestEpoch.current;
    const requested = id;
    const selectedBattle = battleId;
    setBusy(true);
    setSelection("");
    setResult(null);
    try {
      const view = authority.current;
      if (!view) throw new Error("unavailable");
      await view.open(selectedBattle);
      if (!authorityReady()) throw new Error("unavailable");
      if (epoch !== requestEpoch.current) return;
      const path = `/api/temporary/${encodeURIComponent(selectedBattle)}/meta`;
      const response = await fetch(
        retain
          ? path
          : `${path}?speciesId=${encodeURIComponent(requested)}&revision=${revision}`,
        {
          method: retain ? "POST" : "GET",
          credentials: "same-origin",
          cache: "no-store",
          ...(retain
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  speciesId: requested,
                  revision: Number(revision),
                }),
              }
            : {}),
        },
      );
      if (!response.ok) throw new Error("unavailable");
      const value = parseMetaResponse(await response.json(), requested);
      await view.verify();
      view.check();
      if (view !== authority.current || !authorityReady())
        throw new Error("unavailable");
      if (
        currentIdentity.current !== identity ||
        epoch !== requestEpoch.current
      )
        return;
      setResult({ id: requested, identity, value });
      setSelection(
        retain
          ? "対戦の必要参照を保持しました。"
          : "保存済みの必要参照を復元しました。",
      );
    } catch {
      if (
        currentIdentity.current !== identity ||
        epoch !== requestEpoch.current
      )
        return;
      setResult({
        id: requested,
        identity,
        value: { status: "unavailable", version: null, data: null },
      });
      setSelection(
        "参照を利用できません。対戦ID・版・期限を確認してください。",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="環境統計">
      <h2>環境統計</h2>
      <label>
        種族・フォルムのShowdown ID
        <input
          value={id}
          maxLength={64}
          onChange={(event) => setId(event.target.value)}
        />
      </label>
      <fieldset disabled={busy}>
        <legend>対戦の必要参照</legend>
        <label>
          対戦ID
          <input
            value={battleId}
            onChange={(event) => setBattleId(event.target.value)}
          />
        </label>
        <label>
          対戦のrevision
          <input
            value={revision}
            onChange={(event) => setRevision(event.target.value)}
          />
        </label>
        <button
          type="button"
          disabled={
            !/^[a-z0-9]{1,64}$/.test(id) ||
            !/^[0-9a-f-]{36}$/.test(battleId) ||
            !/^(0|[1-9][0-9]*)$/.test(revision) ||
            !Number.isSafeInteger(Number(revision))
          }
          onClick={() => void battleReference(true)}
        >
          現在版を対戦に保持
        </button>
        <button
          type="button"
          disabled={
            !/^[a-z0-9]{1,64}$/.test(id) ||
            !/^[0-9a-f-]{36}$/.test(battleId) ||
            !/^(0|[1-9][0-9]*)$/.test(revision) ||
            !Number.isSafeInteger(Number(revision))
          }
          onClick={() => void battleReference(false)}
        >
          保存参照を復元
        </button>
        {selection && (!result?.identity || result.identity === identity) && (
          <output>{selection}</output>
        )}
      </fieldset>
      {!id ? (
        <p>種族・フォルムを指定してください。</p>
      ) : !/^[a-z0-9]{1,64}$/.test(id) ? (
        <p>IDの形式を確認してください。</p>
      ) : result?.id === id &&
        (!result.identity || result.identity === identity) ? (
        <MetaContent result={result.value} />
      ) : (
        <output>取得中</output>
      )}
    </section>
  );
}
