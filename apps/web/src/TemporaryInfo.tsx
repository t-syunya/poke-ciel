import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  InferenceResult,
  Observation,
  RevealedInfo,
} from "../../../packages/domain/src/index";
import { buildSchema } from "../../../packages/domain/src/index";
import type {
  SyncSession,
  TemporaryConflictComparison,
} from "../../../packages/sync/src/session.mjs";
import { ObservationInference } from "./ObservationInference";
import { type HpDraft, hpDraft, parseHpDraft } from "./observationHp";
import { attachObservationInference } from "./observationInferencePersistence";
import {
  newRevealedInfo,
  parseNewTemporaryPayload,
  parseObservationDraft,
  parseRevealedDraft,
  TemporaryView,
  type TemporaryViewState,
} from "./temporaryView";

export function TemporaryInfo({
  session,
  available = true,
  onEditing,
  onBattleState,
}: {
  session: SyncSession;
  available?: boolean;
  onEditing: (editing: boolean) => void;
  onBattleState: (id: string, active: boolean) => void;
}) {
  const [battleId, setBattleId] = useState("");
  const [pokemonId, setPokemonId] = useState("");
  const [newKind, setNewKind] = useState<"observation" | "inference">(
    "observation",
  );
  const [newPayload, setNewPayload] = useState("");
  const [invalidNewPayload, setInvalidNewPayload] = useState(false);
  const creating = useRef(false);
  const editing = useRef(false);
  const [isEditing, setIsEditing] = useState(false);
  const reportEditing = useCallback(
    (value: boolean) => {
      editing.current = value;
      setIsEditing(value);
      onEditing(value || creating.current);
    },
    [onEditing],
  );
  const changeNewPayload = useCallback(
    (value: string) => {
      creating.current = value.length > 0;
      setNewPayload(value);
      onEditing(editing.current || creating.current);
    },
    [onEditing],
  );
  const [selected, setSelected] = useState<{ battleId: string } | null>(null);
  const selectBattle = (id: string | null) =>
    setSelected(id === null ? null : { battleId: id });
  const [state, setState] = useState<TemporaryViewState>({
    status: "hidden",
    envelope: null,
  });
  // Preserve the clock high-water mark when closing or selecting a battle.
  // Recreating the controller would trust a rolled-back wall clock again.
  const view = useMemo(
    () =>
      new TemporaryView(
        (id) => session.loadTemporary(id),
        (value) => {
          setState(value);
        },
        undefined,
        undefined,
        () => session.cancelTemporaryComparison(),
        onBattleState,
      ),
    [session, onBattleState],
  );
  const availableRef = useRef(available);
  availableRef.current = available;
  useEffect(() => {
    if (!available) view.suspend();
  }, [available, view]);
  useEffect(() => {
    reportEditing(Boolean(state.conflict));
  }, [state.conflict, reportEditing]);
  useEffect(() => {
    const allowed = () => navigator.onLine && !document.hidden;
    const hide = () => {
      view.hide();
      setSelected(null);
      changeNewPayload("");
      setInvalidNewPayload(false);
    };
    const visibility = () => {
      if (document.hidden) hide();
    };
    const refresh = () => {
      // Revalidate a live display without clearing a failed write's warning.
      // A successful GET does not acknowledge the outstanding mutation.
      if (allowed() && availableRef.current) void view.verify();
      else if (allowed()) view.suspend();
      else view.hide();
    };
    window.addEventListener("offline", hide);
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", visibility);
    const expiry = window.setInterval(() => {
      if (!allowed()) hide();
      else view.check();
    }, 250);
    const authority = window.setInterval(refresh, 5000);
    return () => {
      view.hide();
      window.clearInterval(expiry);
      window.clearInterval(authority);
      window.removeEventListener("offline", hide);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [view, changeNewPayload]);

  const editorEnvelope = state.envelope ?? state.draft;

  return (
    <section aria-label="対戦の一時情報" hidden={!available}>
      <label>
        対戦ID
        <input
          value={battleId}
          onChange={(event) => {
            view.hide();
            selectBattle(null);
            setBattleId(event.target.value);
          }}
        />
      </label>
      <label>
        新規一時情報の個体ID
        <input
          value={pokemonId}
          onChange={(event) => setPokemonId(event.target.value)}
          disabled={state.status === "saving"}
        />
      </label>
      <button
        type="button"
        disabled={state.status === "saving" || isEditing}
        onClick={() => {
          selectBattle(battleId);
          void view.write(
            battleId,
            () =>
              session.saveTemporary(
                battleId,
                "create",
                newRevealedInfo(pokemonId),
              ),
            false,
          );
        }}
      >
        一時情報を新規作成
      </button>
      <p>対戦IDと個体IDにはUUIDを指定します。既存の対戦は置き換えません。</p>
      <p>
        新規作成が競合し、保存済みの情報も確認できない場合は、採用や上書きを行えません。
        再送をやめる場合は「端末の一時情報の保留要求」で対戦IDを指定し、破棄を確認してください。
        破棄してもサーバー上の対戦は変更されません。
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          try {
            const payload = parseNewTemporaryPayload(
              battleId,
              newKind,
              newPayload,
            );
            setInvalidNewPayload(false);
            selectBattle(battleId);
            void view.write(
              battleId,
              (onPersisted) =>
                session.saveTemporary(
                  battleId,
                  "create",
                  payload,
                  undefined,
                  () => {
                    onPersisted();
                    changeNewPayload("");
                  },
                ),
              false,
            );
          } catch {
            setInvalidNewPayload(true);
          }
        }}
      >
        <fieldset disabled={state.status === "saving" || isEditing}>
          <legend>観測・推定結果の新規保存</legend>
          <label>
            新規保存する情報の種類
            <select
              value={newKind}
              onChange={(event) =>
                setNewKind(
                  event.target.value === "observation"
                    ? "observation"
                    : "inference",
                )
              }
            >
              <option value="observation">観測</option>
              <option value="inference">推定結果</option>
            </select>
          </label>
          <label>
            新規保存する情報のJSON
            <textarea
              value={newPayload}
              onChange={(event) => changeNewPayload(event.target.value)}
            />
          </label>
          <p>
            共通契約の観測または推定結果を入力します。観測の対戦IDは上の対戦IDと一致させてください。
            独立した行動順はtypeをspeed、payloadをnullとし、actionOrderに行動順と確認した条件を指定します。
            既存の対戦は置き換えません。保存によって計算の検証済み状態や期限を更新することはありません。
          </p>
          <button type="submit">観測・推定結果を新規保存して同期</button>
          <button
            type="button"
            onClick={() => {
              changeNewPayload("");
              setInvalidNewPayload(false);
            }}
          >
            新規保存の下書きを閉じる
          </button>
        </fieldset>
        {invalidNewPayload && (
          <p role="alert">
            情報の種類・JSON・対戦ID・共通契約の入力を確認してください。
          </p>
        )}
      </form>
      <button
        type="button"
        onClick={() => {
          selectBattle(battleId);
          void view.open(battleId);
        }}
      >
        一時情報を確認
      </button>
      <button
        type="button"
        onClick={() => {
          view.hide();
          selectBattle(null);
        }}
      >
        一時情報を閉じる
      </button>
      <p>
        接続を確認して表示します。接続断や画面を離れた後は再確認してください。
      </p>
      {state.status === "loading" && <p>一時情報を確認中です。</p>}
      {state.status === "saving" && <p>一時情報を送信中です。</p>}
      {available &&
        state.status === "ready" &&
        !state.conflict &&
        state.envelope?.battleId === battleId &&
        state.envelope.payload &&
        "eventId" in state.envelope.payload && (
          <ObservationInference
            key={`${battleId}:${state.envelope.revision}`}
            session={session}
            envelope={state.envelope}
            save={async (result, constraints) => {
              const expected = state.envelope;
              if (!expected) return;
              const payload = await attachObservationInference(
                expected,
                result,
                constraints,
              );
              await view.edit(
                battleId,
                payload,
                (input, current, onPersisted) => {
                  if (current.revision !== expected.revision)
                    throw new Error("revision changed");
                  return session.saveTemporary(
                    battleId,
                    "edit",
                    input,
                    current,
                    onPersisted,
                  );
                },
              );
            }}
          />
        )}
      <button
        type="button"
        disabled={
          state.status !== "ready" ||
          !selected ||
          state.envelope?.battleId !== battleId ||
          Boolean(state.conflict) ||
          state.envelope?.finishedAt !== null
        }
        onClick={() => {
          const expected = state.envelope;
          if (!expected) return;
          void view.write(battleId, () =>
            session.saveTemporary(battleId, "finish", undefined, expected),
          );
        }}
      >
        対戦を終了する
      </button>
      <button
        type="button"
        disabled={!selected || state.status === "saving"}
        onClick={() => {
          void view.write(
            battleId,
            () => session.retryTemporary(battleId),
            false,
          );
        }}
      >
        保存済みの要求を再送
      </button>
      <button
        type="button"
        disabled={!selected || state.status === "saving" || isEditing}
        onClick={() => {
          void view.compare(battleId, () =>
            session.compareTemporaryConflict(battleId),
          );
        }}
      >
        保存済み要求の競合を確認
      </button>
      {state.status === "unavailable" && (
        <p role="alert">
          一時情報を確認できませんでした。期限や接続を確認してください。
          下書きが残っている場合は、一時情報を再確認して編集を再開してください。
          保存済みの要求がある場合は再送してください。
          新規作成の応答が不明な原本は隔離して保持します。
          破棄する場合は「端末の一時情報の保留要求」で明示的に確認してください。
        </p>
      )}
      {editorEnvelope &&
        selected &&
        selected.battleId === battleId &&
        editorEnvelope.battleId === selected.battleId && (
          <fieldset disabled={state.status !== "ready"}>
            <output
              aria-label={
                state.draft ? "未保存の一時情報の編集元" : "確認済み一時情報"
              }
            >
              {JSON.stringify(editorEnvelope.payload, null, 2)}
            </output>
            {state.conflict && (
              <TemporaryComparison
                comparison={state.conflict}
                resolve={() => {
                  const token = state.conflict?.token;
                  if (!token) return;
                  void view.write(battleId, () =>
                    session.resolveTemporaryConflict(battleId, token),
                  );
                }}
                adopt={() => {
                  const token = state.conflict?.token;
                  if (!token) return;
                  void view.write(
                    battleId,
                    () => session.adoptTemporaryConflict(battleId, token),
                    false,
                  );
                }}
                close={() => view.hide()}
              />
            )}
            {!state.conflict &&
              editorEnvelope.finishedAt === null &&
              editorEnvelope.payload &&
              "eventId" in editorEnvelope.payload && (
                <ObservationEditor
                  key={`${selected.battleId}:${editorEnvelope.revision}`}
                  payload={editorEnvelope.payload}
                  onEditing={reportEditing}
                  save={(payload) =>
                    view.edit(
                      battleId,
                      payload,
                      (input, expected, onPersisted) =>
                        session.saveTemporary(
                          battleId,
                          "edit",
                          input,
                          expected,
                          onPersisted,
                        ),
                    )
                  }
                />
              )}
            {!state.conflict &&
              editorEnvelope.finishedAt === null &&
              editorEnvelope.payload &&
              "candidates" in editorEnvelope.payload && (
                <InferenceEditor
                  key={`${selected.battleId}:${editorEnvelope.revision}`}
                  battleId={selected.battleId}
                  payload={editorEnvelope.payload}
                  onEditing={reportEditing}
                  save={(payload) =>
                    view.edit(
                      battleId,
                      payload,
                      (input, expected, onPersisted) =>
                        session.saveTemporary(
                          battleId,
                          "edit",
                          input,
                          expected,
                          onPersisted,
                        ),
                    )
                  }
                />
              )}
            {!state.conflict &&
              editorEnvelope.finishedAt === null &&
              editorEnvelope.payload &&
              "pokemonId" in editorEnvelope.payload && (
                <RevealedEditor
                  key={`${selected.battleId}:${editorEnvelope.revision}`}
                  payload={editorEnvelope.payload}
                  onEditing={reportEditing}
                  save={(payload) =>
                    view.edit(
                      battleId,
                      payload,
                      (input, expected, onPersisted) =>
                        session.saveTemporary(
                          battleId,
                          "edit",
                          input,
                          expected,
                          onPersisted,
                        ),
                    )
                  }
                />
              )}
          </fieldset>
        )}
    </section>
  );
}

function TemporaryComparison({
  comparison,
  resolve,
  adopt,
  close,
}: {
  comparison: TemporaryConflictComparison;
  resolve: () => void;
  adopt: () => void;
  close: () => void;
}) {
  return (
    <section aria-label="一時情報の競合比較">
      <p>
        保存済みの要求は競合で拒否されました。編集元と端末の要求、サーバーの最新版を比較してください。
        編集・終了の再保存は最新版に対する新しい要求を作成します。新規作成の競合はサーバー版の採用だけが可能です。自動結合は行いません。
      </p>
      <output aria-label="一時情報の編集元">
        {comparison.operation === "create" && (
          <span>
            新規作成の端末下書きです。時刻はサーバーの確定情報ではありません。
          </span>
        )}
        {JSON.stringify(comparison.baseline, null, 2)}
      </output>
      <output aria-label="一時情報の端末の要求">
        {JSON.stringify(
          { operation: comparison.operation, payload: comparison.payload },
          null,
          2,
        )}
      </output>
      <output aria-label="一時情報のサーバー最新版">
        {JSON.stringify(comparison.current, null, 2)}
      </output>
      <button
        type="button"
        disabled={
          comparison.operation === "create" ||
          comparison.current.finishedAt !== null
        }
        onClick={resolve}
      >
        比較した最新版へ端末の要求を再保存
      </button>
      <button type="button" onClick={adopt}>
        端末の要求を取り下げて比較したサーバー版を採用
      </button>
      <button type="button" onClick={close}>
        競合比較を閉じて要求を保持
      </button>
    </section>
  );
}

function InferenceEditor({
  battleId,
  payload,
  onEditing,
  save,
}: {
  battleId: string;
  payload: InferenceResult;
  onEditing: (editing: boolean) => void;
  save: (payload: unknown) => Promise<void>;
}) {
  const [text, setText] = useState(() => JSON.stringify(payload, null, 2));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => () => onEditing(false), [onEditing]);
  return (
    <form
      onChange={() => onEditing(true)}
      onSubmit={(event) => {
        event.preventDefault();
        try {
          const input = parseNewTemporaryPayload(battleId, "inference", text);
          setInvalid(false);
          void save(input);
        } catch {
          setInvalid(true);
        }
      }}
    >
      <label>
        保存済み推定結果のJSON
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <p>
        共通契約の推定結果を入力します。保存によって再計算や計算結果の検証は実行されません。
      </p>
      {invalid && (
        <p role="alert">推定結果のJSONと共通契約を確認してください。</p>
      )}
      <button type="submit">推定結果を保存して同期</button>
    </form>
  );
}

function ObservationEditor({
  payload,
  onEditing,
  save,
}: {
  payload: Observation;
  onEditing: (editing: boolean) => void;
  save: (payload: unknown) => Promise<void>;
}) {
  const [enabled, setEnabled] = useState(payload.enabled);
  const [reliability, setReliability] = useState(payload.reliability);
  const [actionOrder, setActionOrder] = useState(payload.actionOrder ?? null);
  const [kind, setKind] = useState(payload.type);
  const emptyHp = {
    kind: "exact",
    value: 0,
    full: null,
    fainted: null,
  } as const;
  const [before, setBefore] = useState(() =>
    hpDraft(payload.type === "damage" ? payload.payload.before : emptyHp),
  );
  const [after, setAfter] = useState(() =>
    hpDraft(payload.type === "damage" ? payload.payload.after : emptyHp),
  );
  const [invalidHp, setInvalidHp] = useState(false);
  const [invalidBuild, setInvalidBuild] = useState(false);
  const [invalidContext, setInvalidContext] = useState(false);
  const [invalidCurrentHp, setInvalidCurrentHp] = useState({
    attackerState: false,
    defenderState: false,
  });
  const [context, setContext] = useState(() =>
    structuredClone(payload.context),
  );
  useEffect(() => () => onEditing(false), [onEditing]);
  return (
    <form
      onChange={() => onEditing(true)}
      onSubmit={(event) => {
        event.preventDefault();
        try {
          buildSchema.parse(context.attacker);
          buildSchema.parse(context.defender);
          setInvalidBuild(false);
        } catch {
          setInvalidBuild(true);
          return;
        }
        try {
          if (Object.values(invalidCurrentHp).some(Boolean))
            throw new Error("invalid current HP");
          const hp =
            kind === "damage"
              ? {
                  before: parseHpDraft(before),
                  after: parseHpDraft(after),
                }
              : null;
          setInvalidHp(false);
          let input: Observation;
          try {
            input = parseObservationDraft(payload, {
              type: kind,
              payload: hp,
              actionOrder,
              context,
              enabled,
              reliability,
            });
            setInvalidContext(false);
          } catch {
            setInvalidContext(true);
            return;
          }
          void save(input);
        } catch {
          setInvalidHp(true);
        }
      }}
    >
      <fieldset>
        <legend>観測時の文脈</legend>
        {(["attacker", "defender"] as const).map((side) => (
          <fieldset key={side}>
            <legend>
              {side === "attacker" ? "攻撃側の個体" : "防御側の個体"}
            </legend>
            <label>
              種族ID
              <input
                value={context[side].speciesId}
                onChange={(event) =>
                  setContext({
                    ...context,
                    [side]: { ...context[side], speciesId: event.target.value },
                  })
                }
              />
            </label>
            <label>
              レベル
              <input
                inputMode="numeric"
                defaultValue={context[side].level}
                onChange={(event) =>
                  setContext({
                    ...context,
                    [side]: {
                      ...context[side],
                      level: /^\d+$/.test(event.target.value)
                        ? Number(event.target.value)
                        : Number.NaN,
                    },
                  })
                }
              />
            </label>
            <p>観測時の能力値を入力します。種族から自動計算しません。</p>
            <label>
              <input
                type="checkbox"
                checked={context[side].statPoints !== null}
                onChange={(event) =>
                  setContext({
                    ...context,
                    [side]: {
                      ...context[side],
                      statPoints: event.target.checked
                        ? { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }
                        : null,
                    },
                  })
                }
              />
              配分を指定する（各0〜32、解除は未確認）
            </label>
            {(
              [
                ["hp", "HP"],
                ["atk", "攻撃"],
                ["def", "防御"],
                ["spa", "特攻"],
                ["spd", "特防"],
                ["spe", "素早さ"],
              ] as const
            ).map(([stat, label]) => (
              <div key={stat}>
                <label>
                  {label}実数値
                  <input
                    inputMode="numeric"
                    defaultValue={context[side].stats[stat]}
                    onChange={(event) =>
                      setContext({
                        ...context,
                        [side]: {
                          ...context[side],
                          stats: {
                            ...context[side].stats,
                            [stat]: /^\d+$/.test(event.target.value)
                              ? Number(event.target.value)
                              : Number.NaN,
                          },
                        },
                      })
                    }
                  />
                </label>
                {context[side].statPoints !== null && (
                  <label>
                    {label}配分
                    <input
                      inputMode="numeric"
                      defaultValue={context[side].statPoints[stat]}
                      onChange={(event) =>
                        setContext({
                          ...context,
                          [side]: {
                            ...context[side],
                            statPoints: {
                              ...context[side].statPoints,
                              [stat]: /^\d+$/.test(event.target.value)
                                ? Number(event.target.value)
                                : Number.NaN,
                            },
                          },
                        })
                      }
                    />
                  </label>
                )}
              </div>
            ))}
          </fieldset>
        ))}
        {(["attackerState", "defenderState"] as const).map((side) => (
          <fieldset key={side}>
            <legend>
              {side === "attackerState" ? "攻撃側の状態" : "防御側の状態"}
            </legend>
            <CurrentHpEditor
              label={
                side === "attackerState" ? "攻撃側の現在HP" : "防御側の現在HP"
              }
              value={context[side].currentHp}
              validity={(invalid) =>
                setInvalidCurrentHp((previous) => ({
                  ...previous,
                  [side]: invalid,
                }))
              }
              change={(currentHp) =>
                setContext({
                  ...context,
                  [side]: { ...context[side], currentHp },
                })
              }
            />
            <label>
              特性ID（空欄は未確認）
              <input
                value={context[side].abilityId ?? ""}
                onChange={(event) =>
                  setContext({
                    ...context,
                    [side]: {
                      ...context[side],
                      abilityId: event.target.value || null,
                    },
                  })
                }
              />
            </label>
            <label>
              持ち物の確認状態
              <select
                value={
                  context[side].itemId === null
                    ? "none"
                    : typeof context[side].itemId === "object"
                      ? "unknown"
                      : "known"
                }
                onChange={(event) =>
                  setContext({
                    ...context,
                    [side]: {
                      ...context[side],
                      itemId:
                        event.target.value === "unknown"
                          ? { kind: "unknown" }
                          : event.target.value === "none"
                            ? null
                            : "",
                    },
                  })
                }
              >
                <option value="unknown">未確認</option>
                <option value="none">持ち物なし</option>
                <option value="known">持ち物IDを指定</option>
              </select>
            </label>
            <label>
              観測時の持ち物ID
              <input
                value={
                  typeof context[side].itemId === "string"
                    ? context[side].itemId
                    : ""
                }
                disabled={typeof context[side].itemId !== "string"}
                onChange={(event) =>
                  setContext({
                    ...context,
                    [side]: { ...context[side], itemId: event.target.value },
                  })
                }
              />
            </label>
            <label>
              状態異常
              <select
                value={context[side].status ?? "unknown"}
                onChange={(event) =>
                  setContext({
                    ...context,
                    [side]: {
                      ...context[side],
                      status:
                        event.target.value === "unknown"
                          ? null
                          : event.target.value,
                    },
                  })
                }
              >
                {[
                  ["unknown", "未確認"],
                  ["healthy", "異常なし"],
                  ["brn", "やけど"],
                  ["par", "まひ"],
                  ["slp", "ねむり"],
                  ["psn", "どく"],
                  ["tox", "もうどく"],
                  ["frz", "こおり"],
                ].map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {(
              [
                ["atk", "攻撃"],
                ["def", "防御"],
                ["spa", "特攻"],
                ["spd", "特防"],
                ["spe", "素早さ"],
                ["accuracy", "命中率"],
                ["evasion", "回避率"],
              ] as const
            ).map(([rank, label]) => (
              <label key={rank}>
                {label}ランク
                <select
                  value={context[side].ranks[rank] ?? "unknown"}
                  onChange={(event) =>
                    setContext({
                      ...context,
                      [side]: {
                        ...context[side],
                        ranks: {
                          ...context[side].ranks,
                          [rank]:
                            event.target.value === "unknown"
                              ? null
                              : Number(event.target.value),
                        },
                      },
                    })
                  }
                >
                  <option value="unknown">未確認</option>
                  {Array.from({ length: 13 }, (_, index) => index - 6).map(
                    (value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ),
                  )}
                </select>
              </label>
            ))}
          </fieldset>
        ))}
        {(["moveId", "weather", "terrain"] as const).map((field) => (
          <label key={field}>
            {field === "moveId"
              ? "観測した技ID"
              : field === "weather"
                ? "天候ID（空欄は未確認）"
                : "フィールドID（空欄は未確認）"}
            <input
              value={context[field] ?? ""}
              onChange={(event) =>
                setContext({
                  ...context,
                  [field]:
                    field === "moveId"
                      ? event.target.value
                      : event.target.value || null,
                })
              }
            />
          </label>
        ))}
        <label>
          急所の確認
          <select
            value={String(context.critical)}
            onChange={(event) =>
              setContext({
                ...context,
                critical:
                  event.target.value === "unknown"
                    ? "unknown"
                    : event.target.value === "true",
              })
            }
          >
            <option value="unknown">未確認</option>
            <option value="true">はい</option>
            <option value="false">いいえ</option>
          </select>
        </label>
        {(["attackerScreens", "defenderScreens"] as const).map((side) => (
          <fieldset key={side}>
            <legend>
              {side === "attackerScreens" ? "攻撃側の壁" : "防御側の壁"}
            </legend>
            {(["reflect", "lightScreen", "auroraVeil"] as const).map(
              (screen) => (
                <label key={screen}>
                  {screen === "reflect"
                    ? "リフレクター"
                    : screen === "lightScreen"
                      ? "ひかりのかべ"
                      : "オーロラベール"}
                  <select
                    value={String(context[side][screen])}
                    onChange={(event) =>
                      setContext({
                        ...context,
                        [side]: {
                          ...context[side],
                          [screen]:
                            event.target.value === "null"
                              ? null
                              : event.target.value === "true",
                        },
                      })
                    }
                  >
                    <option value="null">未確認</option>
                    <option value="true">あり</option>
                    <option value="false">なし</option>
                  </select>
                </label>
              ),
            )}
          </fieldset>
        ))}
      </fieldset>
      <fieldset>
        <legend>観測の種類と行動順</legend>
        <label>
          観測の種類
          <select
            value={kind}
            onChange={(event) =>
              setKind(event.target.value === "speed" ? "speed" : "damage")
            }
          >
            <option value="damage">ダメージと任意の行動順</option>
            <option value="speed">独立した行動順（HP変化なし）</option>
          </select>
        </label>
        {kind === "speed" && (
          <p>
            HP変化は保存しません。別の出来事は別のイベントIDで登録してください。行動順を指定してください。
          </p>
        )}
        <p>
          対象個体の行動順を記録します。不明な条件や未検証の速度計算では候補を除外しません。
        </p>
        <label>
          行動順の記録
          <select
            value={actionOrder?.order ?? "unknown"}
            onChange={(event) =>
              setActionOrder(
                event.target.value === "unknown"
                  ? null
                  : {
                      ...(actionOrder ?? {
                        samePriority: null,
                        trickRoom: null,
                        attackerTailwind: null,
                        defenderTailwind: null,
                      }),
                      order:
                        event.target.value === "before" ? "before" : "after",
                    },
              )
            }
          >
            <option value="unknown">記録なし</option>
            <option value="before">対象個体が先に行動</option>
            <option value="after">対象個体が後に行動</option>
          </select>
        </label>
        {actionOrder &&
          (
            [
              ["samePriority", "両者が同じ優先度"],
              ["trickRoom", "トリックルーム"],
              ["attackerTailwind", "攻撃側のおいかぜ"],
              ["defenderTailwind", "防御側のおいかぜ"],
            ] as const
          ).map(([field, label]) => (
            <label key={field}>
              {label}
              <select
                value={String(actionOrder[field])}
                onChange={(event) =>
                  setActionOrder({
                    ...actionOrder,
                    [field]:
                      event.target.value === "null"
                        ? null
                        : event.target.value === "true",
                  })
                }
              >
                <option value="null">未確認</option>
                <option value="true">はい</option>
                <option value="false">いいえ</option>
              </select>
            </label>
          ))}
      </fieldset>
      {kind === "damage" && (
        <>
          <HpEditor label="変化前HP" draft={before} change={setBefore} />
          <HpEditor label="変化後HP" draft={after} change={setAfter} />
        </>
      )}
      {invalidBuild && (
        <p role="alert">
          個体の入力を確認してください。能力値は0以上の整数、配分は各0〜32です。
        </p>
      )}
      {invalidContext && (
        <p role="alert">
          観測時の技・特性・持ち物・状態・文脈の入力を確認してください。
        </p>
      )}
      {invalidHp && (
        <p role="alert">
          HPは0以上の整数、表示割合は0〜100、概算は下限以下でない上限を入力してください。
        </p>
      )}
      <label>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        この観測を推定に採用する
      </label>
      <label>
        観測の信頼度
        <select
          value={reliability}
          onChange={(event) =>
            setReliability(
              event.target.value === "verified" ? "verified" : "unverified",
            )
          }
        >
          <option value="unverified">未検証</option>
          <option value="verified">検証済み</option>
        </select>
      </label>
      <button type="submit">観測の設定を保存して同期</button>
    </form>
  );
}

function CurrentHpEditor({
  label,
  value,
  change,
  validity,
}: {
  label: string;
  value: Observation["context"]["attackerState"]["currentHp"];
  change: (value: Observation["context"]["attackerState"]["currentHp"]) => void;
  validity: (invalid: boolean) => void;
}) {
  const [draft, setDraft] = useState(() =>
    hpDraft(value ?? { kind: "exact", value: 0, full: null, fainted: null }),
  );
  const [invalid, setInvalid] = useState(false);
  return (
    <fieldset>
      <legend>{label}</legend>
      <label>
        <input
          type="checkbox"
          checked={value !== null}
          onChange={(event) => {
            try {
              if (!event.target.checked)
                setDraft(
                  hpDraft({
                    kind: "exact",
                    value: 0,
                    full: null,
                    fainted: null,
                  }),
                );
              change(event.target.checked ? parseHpDraft(draft) : null);
              setInvalid(false);
              validity(false);
            } catch {
              setInvalid(true);
              validity(true);
            }
          }}
        />
        {label}を確認済み
      </label>
      {value !== null && (
        <HpEditor
          label={label}
          draft={draft}
          change={(next) => {
            setDraft(next);
            try {
              change(parseHpDraft(next));
              setInvalid(false);
              validity(false);
            } catch {
              setInvalid(true);
              validity(true);
            }
          }}
        />
      )}
      {invalid && <p role="alert">現在HPの入力を確認してください。</p>}
    </fieldset>
  );
}

function HpEditor({
  label,
  draft,
  change,
}: {
  label: string;
  draft: HpDraft;
  change: (draft: HpDraft) => void;
}) {
  return (
    <fieldset>
      <legend>{label}</legend>
      <label>
        {label}の種類
        <select
          value={draft.kind}
          onChange={(event) =>
            change({ ...draft, kind: event.target.value as HpDraft["kind"] })
          }
        >
          <option value="exact">実数</option>
          <option value="rounded-percent">表示割合（%）</option>
          <option value="lower-bound">下限</option>
          <option value="approximate">概算範囲</option>
        </select>
      </label>
      <label>
        {label}の値（概算は下限）
        <input
          inputMode="numeric"
          value={draft.value}
          onChange={(event) => change({ ...draft, value: event.target.value })}
        />
      </label>
      {draft.kind === "approximate" && (
        <label>
          {label}の上限
          <input
            inputMode="numeric"
            value={draft.max}
            onChange={(event) => change({ ...draft, max: event.target.value })}
          />
        </label>
      )}
      {(["full", "fainted"] as const).map((field) => (
        <label key={field}>
          {label}の{field === "full" ? "満タン" : "瀕死"}確認
          <select
            value={draft[field]}
            onChange={(event) =>
              change({
                ...draft,
                [field]: event.target.value as HpDraft["full"],
              })
            }
          >
            <option value="unknown">未確認</option>
            <option value="yes">はい</option>
            <option value="no">いいえ</option>
          </select>
        </label>
      ))}
    </fieldset>
  );
}

function RevealedEditor({
  payload,
  onEditing,
  save,
}: {
  payload: RevealedInfo;
  onEditing: (editing: boolean) => void;
  save: (payload: unknown) => Promise<void>;
}) {
  const [invalid, setInvalid] = useState(false);
  const [ability, setAbility] = useState(payload.abilityId ?? "");
  const [moves, setMoves] = useState(payload.moves.join("\n"));
  const [itemStatus, setItemStatus] = useState(
    payload.itemId === null
      ? "none"
      : typeof payload.itemId === "object"
        ? "unknown"
        : "known",
  );
  const [item, setItem] = useState(
    typeof payload.itemId === "string" ? payload.itemId : "",
  );
  useEffect(() => () => onEditing(false), [onEditing]);
  return (
    <form
      onChange={() => onEditing(true)}
      onSubmit={(event) => {
        event.preventDefault();
        try {
          const input = parseRevealedDraft(
            payload,
            moves,
            ability,
            itemStatus,
            item,
          );
          setInvalid(false);
          void save(input);
        } catch {
          setInvalid(true);
        }
      }}
    >
      {invalid && (
        <p role="alert">技・特性・持ち物の入力を確認してください。</p>
      )}
      <p>判明した技・特性・持ち物をIDで入力します。特性の空欄は未判明です。</p>
      <label>
        判明した技ID（空白または改行区切り）
        <textarea value={moves} onChange={(e) => setMoves(e.target.value)} />
      </label>
      <label>
        特性ID
        <input value={ability} onChange={(e) => setAbility(e.target.value)} />
      </label>
      <label>
        持ち物の判明状態
        <select
          value={itemStatus}
          onChange={(e) => setItemStatus(e.target.value)}
        >
          <option value="unknown">未判明</option>
          <option value="none">持ち物なし</option>
          <option value="known">持ち物IDを指定</option>
        </select>
      </label>
      <label>
        持ち物ID
        <input
          value={item}
          disabled={itemStatus !== "known"}
          onChange={(e) => setItem(e.target.value)}
        />
      </label>
      <button type="submit">判明情報を保存して同期</button>
    </form>
  );
}
