import { useState } from "react";
import type { BattleState } from "../../../../../packages/domain/src/battle";
import { setLatestState } from "../../../../../packages/domain/src/battle";
import { BattleStateFields } from "../../BattleWorkspace";
import type { ComponentExample } from "../ComponentCatalog";
import { syntheticBattle, syntheticSpecies } from "./syntheticBattle";

type ExampleKind = "actual" | "virtual" | "unobserved";

function initialState(kind: ExampleKind): BattleState {
  const latest = syntheticBattle.latest;
  if (!latest) throw new Error("Synthetic battle must be active");
  const ownId = latest.activeSlots.own[0];
  const opponentId = latest.activeSlots.opponent[0];
  if (kind === "unobserved") {
    const battle = setLatestState(syntheticBattle, {
      ...latest,
      weather: null,
      terrain: null,
      screens: {
        own: { reflect: null, lightScreen: null, auroraVeil: null },
        opponent: { reflect: null, lightScreen: null, auroraVeil: null },
      },
      pokemon: latest.pokemon.map((row) => ({
        ...row,
        maxHp: null,
        state: { ...row.state, currentHp: null },
      })),
    });
    if (!battle.latest) throw new Error("Synthetic battle must be active");
    return battle.latest;
  }
  const battle = setLatestState(syntheticBattle, {
    ...latest,
    weather:
      kind === "actual"
        ? ("sun" as BattleState["weather"])
        : ("rain" as BattleState["weather"]),
    screens:
      kind === "actual"
        ? {
            own: { reflect: false, lightScreen: null, auroraVeil: false },
            opponent: { reflect: null, lightScreen: true, auroraVeil: false },
          }
        : {
            own: { reflect: true, lightScreen: false, auroraVeil: null },
            opponent: { reflect: false, lightScreen: false, auroraVeil: true },
          },
    pokemon: latest.pokemon.map((row) =>
      kind === "virtual" &&
      (row.pokemonId === ownId || row.pokemonId === opponentId)
        ? {
            ...row,
            state: {
              ...row.state,
              currentHp: {
                kind: "exact" as const,
                value: row.pokemonId === ownId ? 61 : 120,
                full: false,
                fainted: false,
              },
            },
          }
        : row,
    ),
  });
  if (!battle.latest) throw new Error("Synthetic battle must be active");
  return battle.latest;
}

function BattleStateFieldsState({ kind }: { kind: ExampleKind }) {
  const [state, setState] = useState(() => initialState(kind));
  return (
    <BattleStateFields
      state={state}
      battle={syntheticBattle}
      species={syntheticSpecies}
      change={(next) => {
        try {
          const battle = setLatestState(syntheticBattle, next);
          if (!battle.latest) return false;
          setState(battle.latest);
          return true;
        } catch {
          return false;
        }
      }}
    />
  );
}

export const battleStateFieldsExample: ComponentExample = {
  name: "BattleStateFields",
  states: [
    {
      name: "実際の状態",
      render: () => <BattleStateFieldsState kind="actual" />,
    },
    {
      name: "仮想条件",
      render: () => <BattleStateFieldsState kind="virtual" />,
    },
    {
      name: "未観測",
      render: () => <BattleStateFieldsState kind="unobserved" />,
    },
  ],
};
