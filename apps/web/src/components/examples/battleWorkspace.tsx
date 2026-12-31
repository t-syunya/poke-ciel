import { useEffect, useRef, useState } from "react";
import type { SyncSession } from "../../../../../packages/sync/src/session.mjs";
import { BattleWorkspace } from "../../BattleWorkspace";
import {
  type BattleWorkspaceInitialState,
  prepareInitialBattle,
} from "../../battlePreparation";
import {
  createDemoBattleStore,
  type DemoBattleStore,
} from "../../demo/battles";
import { createDemoBattleCatalog } from "../../demo/catalog";
import { demoBattleSelectionPolicy } from "../../demo/selection";
import type { ComponentExample } from "../ComponentCatalog";

type Preview = {
  initialBattle: BattleWorkspaceInitialState;
  store?: DemoBattleStore;
};

function BattleWorkspaceExample({ memory }: { memory: boolean }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const storeRef = useRef<DemoBattleStore | undefined>(undefined);
  useEffect(() => {
    let active = true;
    void (async () => {
      const store = await createDemoBattleStore();
      if (!active) {
        store.close();
        return;
      }
      storeRef.current = store;
      const [row] = await store.list();
      if (!row) throw new Error("Demo battle required");
      const initialBattle = prepareInitialBattle(
        row,
        await createDemoBattleCatalog(),
      );
      if (active)
        setPreview(memory ? { initialBattle, store } : { initialBattle });
    })();
    return () => {
      active = false;
      storeRef.current?.close();
    };
  }, [memory]);
  if (!preview) return <p>読み込み中です。</p>;
  return (
    <BattleWorkspace
      session={{} as SyncSession}
      owner="demo"
      onEditing={() => {}}
      onBattleState={() => {}}
      {...(preview.store && { localBattle: preview.store })}
      initialBattle={preview.initialBattle}
      selectionPolicy={demoBattleSelectionPolicy}
      enableCalculation={false}
    />
  );
}

export const battleWorkspaceExample: ComponentExample = {
  name: "BattleWorkspace",
  states: [
    {
      name: "読み取り専用",
      render: () => <BattleWorkspaceExample memory={false} />,
    },
    {
      name: "メモリ内保存",
      render: () => <BattleWorkspaceExample memory />,
    },
  ],
};
