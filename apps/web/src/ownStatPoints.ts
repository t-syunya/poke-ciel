import type { CollectionResource } from "../../../packages/domain/src/index.ts";

/** Only the own-individual editor requires a known allocation. Legacy reads,
 * opponents and frozen battle snapshots keep the nullable domain contract. */
export function assertOwnStatPoints(value: CollectionResource) {
  if (value.kind === "individual" && value.build.statPoints === null)
    throw new RangeError(
      "努力値配分を確定してください。配分不明のまま保存できません。複製する場合は元の個体を編集して配分を確定してください。",
    );
}
