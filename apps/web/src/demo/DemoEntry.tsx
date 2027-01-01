import { useCallback, useEffect, useRef, useState } from "react";
import type { SyncSession } from "../../../../packages/sync/src/session.mjs";
import type { BattleCatalog } from "../BattleCalculation";
import type { OpponentInferenceState } from "../BattlePresentation";
import { BattleWorkspace } from "../BattleWorkspace";
import type { BattleWorkspaceInitialState } from "../battlePreparation";
import type { DemoBattleStore, DemoLocalBattle } from "./battles";
import { runDemoInference } from "./inference";
import { demoBattleSelectionPolicy } from "./selection";

const sceneLabels = ["対戦中", "選出前", "終盤"] as const;
const preparingScene = sceneLabels.indexOf("選出前");
const ignoreBattleState = () => {};

function stopDemoInference(
  stopInference: { current: () => void },
  inferenceGeneration: { current: number },
) {
  inferenceGeneration.current++;
  stopInference.current();
  stopInference.current = () => {};
}

function startDemoInference(
  store: DemoBattleStore,
  mounted: { current: boolean },
  stopInference: { current: () => void },
  inferenceGeneration: { current: number },
  setInference: (value: OpponentInferenceState) => void,
  battleId: string,
) {
  stopDemoInference(stopInference, inferenceGeneration);
  const generation = inferenceGeneration.current;
  setInference({ status: "loading", result: null, battleId });
  stopInference.current = runDemoInference(
    store,
    (response) => {
      if (!mounted.current || generation !== inferenceGeneration.current)
        return;
      if (response.kind === "result") {
        if ("targetPokemonId" in response.payload) {
          setInference({ status: "ready", result: response.payload, battleId });
        } else {
          setInference({ status: "unavailable", result: null, battleId });
        }
      } else if (response.kind === "error") {
        setInference({ status: "unavailable", result: null, battleId });
      }
    },
    () => {
      if (!mounted.current || generation !== inferenceGeneration.current)
        return;
      setInference({ status: "unavailable", result: null, battleId });
    },
  );
}

function prepareLoadedBattle(
  row: DemoLocalBattle,
  catalog: BattleCatalog,
): BattleWorkspaceInitialState {
  return {
    saved: { id: row.id, sequence: row.sequence, editor: row.editor },
    catalog: structuredClone(catalog),
  };
}

export function DemoEntry({
  store,
  battleIds,
  initialBattle,
  catalog,
}: {
  store: DemoBattleStore;
  battleIds: readonly string[];
  initialBattle: BattleWorkspaceInitialState;
  catalog: BattleCatalog;
}) {
  const [selected, setSelected] = useState(0);
  const [battle, setBattle] = useState<BattleWorkspaceInitialState | null>(
    initialBattle,
  );
  const [view, setView] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [inference, setInference] = useState<OpponentInferenceState>({
    status: "loading",
    result: null,
    battleId: initialBattle.saved.id,
  });
  const mounted = useRef(true);
  const loadingRef = useRef(false);
  const editingRef = useRef(false);
  const request = useRef(0);
  const stopInference = useRef<() => void>(() => {});
  const inferenceGeneration = useRef(0);
  const startInference = useCallback(
    (battleId: string) => {
      startDemoInference(
        store,
        mounted,
        stopInference,
        inferenceGeneration,
        setInference,
        battleId,
      );
    },
    [store],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      inferenceGeneration.current++;
    };
  }, []);

  useEffect(() => {
    startDemoInference(
      store,
      mounted,
      stopInference,
      inferenceGeneration,
      setInference,
      initialBattle.saved.id,
    );
    return () => stopDemoInference(stopInference, inferenceGeneration);
  }, [store, initialBattle.saved.id]);

  const reportEditing = useCallback((value: boolean) => {
    if (!mounted.current || loadingRef.current) return;
    editingRef.current = value;
    setEditing(value);
  }, []);

  const reportBattleOpened = useCallback(
    (id: string) => {
      if (!mounted.current || loadingRef.current) return;
      const index = battleIds.indexOf(id);
      if (index < 0 || index === selected) return;
      setSelected(index);
      startInference(id);
    },
    [battleIds, selected, startInference],
  );

  const loadScene = async (
    index: number,
    load: (id: string) => Promise<DemoLocalBattle | null>,
  ) => {
    stopDemoInference(stopInference, inferenceGeneration);
    setInference({ status: "loading", result: null });
    setSelected(index);
    setBattle(null);
    setView((value) => value + 1);
    setFailed(false);
    loadingRef.current = true;
    setLoading(true);
    const current = ++request.current;
    try {
      const id = battleIds[index];
      const row = id ? await load(id) : null;
      if (!row) throw new Error("Demo battle required");
      const next = prepareLoadedBattle(row, catalog);
      if (request.current !== current) return;
      loadingRef.current = false;
      setBattle(next);
      setLoading(false);
      if (mounted.current) startInference(next.saved.id);
    } catch {
      if (request.current !== current) return;
      loadingRef.current = false;
      setLoading(false);
      setFailed(true);
    }
  };

  const selectScene = (index: number) => {
    if (editingRef.current) return;
    if (index === selected && !failed) return;
    return loadScene(index, (id) => store.load(id));
  };

  const resetScene = () => {
    editingRef.current = false;
    setEditing(false);
    return loadScene(selected, (id) => store.reset(id));
  };

  const startNextBattle = () => {
    editingRef.current = false;
    setEditing(false);
    return loadScene(preparingScene, (id) => store.reset(id));
  };

  return (
    <>
      <fieldset>
        <legend>デモ場面</legend>
        {sceneLabels.map((label, index) => (
          <button
            key={label}
            type="button"
            aria-pressed={index === selected}
            disabled={editing && index !== selected}
            onClick={() => void selectScene(index)}
          >
            {label}
          </button>
        ))}
      </fieldset>
      <button type="button" onClick={() => void resetScene()}>
        リセット
      </button>
      {failed ? (
        <p role="alert">デモの場面を切り替えられませんでした。</p>
      ) : loading ? (
        <p>場面を読み込んでいます。</p>
      ) : battle ? (
        <BattleWorkspace
          key={view}
          session={{} as SyncSession}
          owner="demo"
          onEditing={reportEditing}
          onBattleState={ignoreBattleState}
          onBattleOpened={reportBattleOpened}
          localBattle={store}
          initialBattle={battle}
          selectionPolicy={demoBattleSelectionPolicy}
          inference={inference}
          onInferenceRetry={() => {
            if (inference.battleId) startInference(inference.battleId);
          }}
          onNextBattle={startNextBattle}
        />
      ) : null}
    </>
  );
}
