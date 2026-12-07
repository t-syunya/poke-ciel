import type { CalculationResult } from "../../../packages/domain/src/index";

/** Explanations come from the same Worker branches as the damage distribution. */
export function CalculationCorrections({
  result,
}: {
  result: CalculationResult;
}) {
  if (result.status !== "partial") return null;
  const lines = result.assumptions.filter((line) =>
    line.startsWith("補正内訳（"),
  );
  if (!lines.length) return null;
  return (
    <details>
      <summary>適用補正の内訳（実機未検証）</summary>
      <p>
        通常・急所それぞれの各打の計算記録です。無条件分布は命中率・急所率・連続技の打数で混合します。
        倍率の一括乗算ではなく、各段階で丸めます。
      </p>
      <ul>
        {[...new Set(lines)].map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </details>
  );
}
