import type { InferenceResult } from "../../../packages/domain/src/index.ts";

const statLabels = {
  hp: "HP",
  atk: "攻撃",
  def: "防御",
  spa: "特攻",
  spd: "特防",
  spe: "素早さ",
} as const;

/** Marginal ranges: endpoints need not belong to the same build. */
export function inferenceStatRanges(result: InferenceResult) {
  return (Object.keys(statLabels) as (keyof typeof statLabels)[]).map(
    (stat) => ({
      stat,
      label: statLabels[stat],
      range: result.candidates.length
        ? result.candidates.reduce(
            (range, candidate) => ({
              min: Math.min(range.min, candidate.build.stats[stat]),
              max: Math.max(range.max, candidate.build.stats[stat]),
            }),
            { min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY },
          )
        : null,
    }),
  );
}

const reasons: Record<string, string> = {
  "independent-speed-observation":
    "独立した行動順を速度制約として評価（ダメージ照合なし）",
  "unverified-observation": "観測が未検証",
  "version-mismatch": "観測と推定の版が不一致",
  "unverified-rounding": "HP丸めが未検証",
  "unknown-target-role": "攻撃側・防御側の対象が不明",
  "unsupported-calculation": "計算が未対応",
  "unverified-calculation": "計算が未検証または部分対応",
  "calculation-version-mismatch": "計算結果の版が不一致",
  "damage-distribution": "ダメージ乱数分布",
  "unverified-speed": "速度計算が未検証",
  "different-priority": "優先度が異なる",
  "unknown-trick-room": "トリックルームが不明",
  "correlated-event": "同じイベントの重複加重を抑止",
  "unknown-opponent-speed": "相手の速度が不明",
  "unknown-candidate-speed": "候補の速度が不明",
  "speed-order-including-ties": "同速を含む行動順",
};
export function inferenceReason(reason: string) {
  return Object.hasOwn(reasons, reason)
    ? reasons[reason]
    : `未対応の根拠: ${reason}`;
}
