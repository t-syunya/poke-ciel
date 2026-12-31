import {
  type Battle,
  type BattleMember,
  battleSchema,
} from "../../../../packages/domain/src/battle";
import type { BattleSelectionPolicy } from "../BattleWorkspace";

export function selectDemoBattleMember(
  input: Battle,
  pokemonId: string,
  selected: boolean,
): Battle {
  const battle = battleSchema.parse(input);
  const target = battle.own.find((member) => member?.id === pokemonId);
  if (!target) throw new TypeError("Battle member unavailable");
  if (selected === (target.selection.status === "selected")) return battle;
  const chosen = battle.own
    .filter(
      (member): member is BattleMember =>
        member?.selection.status === "selected" && member.id !== pokemonId,
    )
    .sort(
      (left, right) =>
        (left.selection.order ?? Number.MAX_SAFE_INTEGER) -
        (right.selection.order ?? Number.MAX_SAFE_INTEGER),
    );
  if (selected && chosen.length >= 3)
    throw new TypeError("Selection limit reached");
  const ordered = selected ? [...chosen, target] : chosen;
  const nextOrders = new Map(
    ordered.map((member, index) => [member.id, index + 1]),
  );
  return battleSchema.parse({
    ...battle,
    own: battle.own.map((member) => {
      if (!member) return null;
      const order = nextOrders.get(member.id);
      if (order !== undefined)
        return {
          ...member,
          selection: { status: "selected" as const, order },
        };
      if (member.id === pokemonId || member.selection.status === "selected")
        return {
          ...member,
          selection: { status: "not-selected" as const, order: null },
        };
      return member;
    }),
  });
}

export function demoBattleStartBlockedReason(battle: Battle): string | null {
  const selected = battle.own.filter(
    (member): member is BattleMember => member?.selection.status === "selected",
  );
  if (selected.length < 3) return "3体を選出してください。";
  if (selected.length > 3) return "選出は3体までです。";
  if (selected.some(({ selection }) => selection.order === null))
    return "選出順を指定してください。";
  const orders = selected.map(({ selection }) => selection.order as number);
  if (
    orders.some((order) => !Number.isInteger(order) || order < 1 || order > 3)
  )
    return "選出順を1から3に指定してください。";
  if (new Set(orders).size !== orders.length) return "選出順が重複しています。";
  if (battle.opponent.every((member) => member === null))
    return "相手を1体以上入力してください。";
  return null;
}

export const demoBattleSelectionPolicy: BattleSelectionPolicy = {
  selectMember: selectDemoBattleMember,
  startBlockedReason: demoBattleStartBlockedReason,
  canChange: (battle, member) =>
    member.selection.status === "selected" ||
    battle.own.filter((candidate) => candidate?.selection.status === "selected")
      .length < 3,
  labels: { unknown: "未選出", notSelected: "解除" },
  orderSummary: (member) =>
    `選出順: ${
      member.selection.status === "selected"
        ? member.selection.order === null
          ? "未指定"
          : `${member.selection.order}番目`
        : "未選出"
    }`,
};
