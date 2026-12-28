import { useCallback, useState } from "react";
import { ConnectionStatus } from "./ConnectionStatus";
import { SyncStatus } from "./SyncStatus";
import type { WorkspacePage } from "./WorkspaceNavigation";

export function App() {
  const [workspacePage, setWorkspacePage] = useState<WorkspacePage>("battle");
  const [updateSafe, setUpdateSafe] = useState(false);
  const [activeBattles, setActiveBattles] = useState<Set<string>>(new Set());
  const onBattleState = useCallback((id: string, active: boolean) => {
    setActiveBattles((previous) => {
      const next = new Set(previous);
      if (active) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const [updating, setUpdating] = useState(false);
  const onUpdating = useCallback((value: boolean) => {
    setUpdateSafe(false);
    setUpdating(value);
  }, []);
  return (
    <main className="app-main">
      <h1>PokéCiel</h1>
      <p>すべての対戦に、智慧を</p>
      <p>非公式のファン向け対戦支援ツールです。</p>
      <p>
        承認済みアカウントでログインすると自由計算を利用できます。推定機能は準備中です。
      </p>
      {!updating && (
        <SyncStatus
          workspacePage={workspacePage}
          onNavigate={setWorkspacePage}
          onUpdateSafety={setUpdateSafe}
          onBattleState={onBattleState}
        />
      )}
      <ConnectionStatus
        updateSafe={updateSafe}
        battleActive={activeBattles.size > 0}
        onUpdating={onUpdating}
      />
    </main>
  );
}
