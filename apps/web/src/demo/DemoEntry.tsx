import { useCallback, useEffect, useRef, useState } from "react";
import type { SyncSession } from "../../../../packages/sync/src/session.mjs";
import type { BattleCatalog } from "../BattleCalculation";
import { BattleWorkspace } from "../BattleWorkspace";
import type { BattleWorkspaceInitialState } from "../battlePreparation";
import type { DemoBattleStore, DemoLocalBattle } from "./battles";
import { runDemoInference } from "./inference";
import { demoBattleSelectionPolicy } from "./selection";

const sceneLabels = ["対戦中", "選出前", "終盤"] as const;
const preparingScene = sceneLabels.indexOf("選出前");
const ignoreBattleState = () => {};
const ignoreInference = () => {};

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
  const mounted = useRef(true);
  const loadingRef = useRef(false);
  const editingRef = useRef(false);
  const request = useRef(0);
  const stopInference = useRef<() => void>(() => {});

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    stopInference.current = runDemoInference(
      store,
      ignoreInference,
      ignoreInference,
    );
    return () => stopInference.current();
  }, [store]);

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
      stopInference.current();
      setSelected(index);
      stopInference.current = runDemoInference(
        store,
        ignoreInference,
        ignoreInference,
      );
    },
    [battleIds, selected, store],
  );

  const loadScene = async (
    index: number,
    load: (id: string) => Promise<DemoLocalBattle | null>,
  ) => {
    stopInference.current();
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
      if (mounted.current) {
        stopInference.current = runDemoInference(
          store,
          ignoreInference,
          ignoreInference,
        );
      }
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
          onNextBattle={startNextBattle}
        />
      ) : null}
    </>
  );
}
