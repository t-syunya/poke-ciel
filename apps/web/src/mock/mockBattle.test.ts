import { expect, it } from "vitest";
import {
  finishBattle,
  revealBattleInfo,
  setLatestState,
  setSelection,
} from "../../../../packages/domain/src/battle";
import { showdownIdSchema } from "../../../../packages/domain/src/index";
import {
  createMockBattle,
  mockOpponentMemberId,
  mockOwnMemberId,
} from "./mockBattle";

it("keeps a valid battle after changing HP percent", () => {
  const battle = createMockBattle();
  const state = battle.latest;
  expect(state).not.toBeNull();
  if (!state) return;
  const target = mockOwnMemberId(0);
  const next = setLatestState(battle, {
    ...state,
    pokemon: state.pokemon.map((row) =>
      row.pokemonId === target
        ? {
            ...row,
            state: {
              ...row.state,
              currentHp: {
                kind: "rounded-percent",
                value: 50,
                full: false,
                fainted: false,
              },
            },
          }
        : row,
    ),
  });
  expect(
    next.latest?.pokemon.find((row) => row.pokemonId === target)?.state
      .currentHp,
  ).toEqual({
    kind: "rounded-percent",
    value: 50,
    full: false,
    fainted: false,
  });
});

it("updates selection and revealed information", () => {
  const battle = createMockBattle();
  const selected = setSelection(battle, "own", mockOwnMemberId(0), {
    status: "selected",
    order: 1,
  });
  expect(selected.own[0]?.selection).toEqual({ status: "selected", order: 1 });

  const target = battle.opponent[0];
  expect(target).not.toBeNull();
  if (!target) return;
  const revealed = revealBattleInfo(battle, {
    ...target.revealed,
    moves: [
      showdownIdSchema.parse(
        target.speciesId === "baxcalibur" ? "icebeam" : "tackle",
      ),
    ],
  });
  expect(
    revealed.opponent.find((slot) => slot?.id === mockOpponentMemberId(0))
      ?.revealed.moves,
  ).toHaveLength(1);
});

it("finishes with a terminal projection", () => {
  const battle = createMockBattle();
  const finished = finishBattle(battle, {
    outcome: "win",
    reason: "test",
    tags: ["mock"],
    memo: "",
    finishedAt: "2026-01-01T01:00:00.000Z",
  });
  expect(finished.status).toBe("finished");
  expect(finished.latest).toBeNull();
  expect(finished.result?.outcome).toBe("win");
});
