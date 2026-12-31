import { useState } from "react";
import type { BattleMember } from "../../../../../packages/domain/src/battle";
import {
  BattleSelectionSummary,
  PokemonFrame,
  pokemonName,
} from "../../BattlePresentation";
import type { ComponentExample } from "../ComponentCatalog";
import { syntheticBattle, syntheticSpecies } from "./syntheticBattle";

type PartyMembers = (BattleMember | null)[];

function initialMembers(selectedCount: number): PartyMembers {
  return syntheticBattle.own.map((member, index) =>
    member
      ? {
          ...member,
          selection:
            index < selectedCount
              ? ({ status: "selected", order: index + 1 } as const)
              : ({ status: "not-selected", order: null } as const),
        }
      : null,
  );
}

function PartySelectionState({ selectedCount }: { selectedCount: number }) {
  const [state, setState] = useState({
    members: initialMembers(selectedCount),
    notice: "",
  });
  const selectedTotal = state.members.filter(
    (member) => member?.selection.status === "selected",
  ).length;

  function toggleMember(pokemonId: string) {
    setState((current) => {
      const target = current.members.find((member) => member?.id === pokemonId);
      if (!target) return current;
      const name = pokemonName(syntheticSpecies, target.speciesId);
      if (target.selection.status === "selected") {
        return {
          members: current.members.map((member) =>
            member?.id === pokemonId
              ? {
                  ...member,
                  selection: { status: "not-selected", order: null } as const,
                }
              : member,
          ),
          notice: `${name}の選出を解除しました。`,
        };
      }
      const selectedOrders = current.members.flatMap((member) =>
        member?.selection.status === "selected" ? [member.selection.order] : [],
      );
      if (selectedOrders.length >= 3) {
        return { ...current, notice: "選出できるのは3体までです。" };
      }
      const order = [1, 2, 3].find(
        (candidate) => !selectedOrders.includes(candidate),
      );
      if (order === undefined) return current;
      return {
        members: current.members.map((member) =>
          member?.id === pokemonId
            ? {
                ...member,
                selection: { status: "selected", order } as const,
              }
            : member,
        ),
        notice: `${name}を${order}番目に選出しました。`,
      };
    });
  }

  return (
    <div className="battle-columns">
      <section className="battle-own" aria-label="自分の6枠">
        <h3>自分のパーティ</h3>
        <p className="battle-section-hint">
          ポケモンを選出・解除して、選出順を確認します。
        </p>
        <BattleSelectionSummary
          members={state.members}
          species={syntheticSpecies}
        />
        <output aria-live="polite">{state.notice}</output>
        {state.members.map((member, index) => {
          const selected = member?.selection.status === "selected";
          const name = pokemonName(syntheticSpecies, member?.speciesId);
          const label = selected ? `${name}の選出を解除` : `${name}を選出する`;
          return (
            <fieldset key={member?.id ?? `empty-${index}`}>
              <legend>枠{index + 1}</legend>
              <PokemonFrame
                form={member?.speciesId}
                name={name}
                hp={syntheticBattle.latest?.pokemon.find(
                  (row) => row.pokemonId === member?.id,
                )}
                hpLabel={member ? `自分の枠${index + 1}の現在HP` : undefined}
              />
              {member && (
                <button
                  type="button"
                  aria-label={label}
                  aria-pressed={selected}
                  disabled={!selected && selectedTotal >= 3}
                  onClick={() => toggleMember(member.id)}
                >
                  {label}
                </button>
              )}
            </fieldset>
          );
        })}
      </section>
    </div>
  );
}

export const partySelectionExample: ComponentExample = {
  name: "PartySelection",
  states: [
    { name: "空", render: () => <PartySelectionState selectedCount={0} /> },
    {
      name: "選出途中",
      render: () => <PartySelectionState selectedCount={2} />,
    },
    {
      name: "3体選出",
      render: () => <PartySelectionState selectedCount={3} />,
    },
  ],
};
