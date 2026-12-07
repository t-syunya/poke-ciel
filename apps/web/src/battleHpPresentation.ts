import type { BattleState } from "../../../packages/domain/src/battle";

export function hpPresentation(row?: BattleState["pokemon"][number]) {
  const hp = row?.state.currentHp;
  const maximum = hp?.kind === "rounded-percent" ? 100 : row?.maxHp;
  if (hp?.kind === "approximate") {
    return {
      label: `${hp.min}〜${hp.max} / ${maximum ?? "不明"}`,
      value: null,
      maximum: maximum ?? null,
    };
  }
  if (hp?.kind === "lower-bound") {
    return {
      label: `${hp.value}以上 / ${maximum ?? "不明"}`,
      value: null,
      maximum: maximum ?? null,
    };
  }
  return {
    label: hp
      ? `${hp.value} / ${maximum ?? "不明"}${hp.kind === "rounded-percent" ? "%（概算）" : ""}`
      : "不明",
    value: hp?.value ?? null,
    maximum: maximum ?? null,
  };
}
