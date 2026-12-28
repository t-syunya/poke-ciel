import type { CalculationResult } from "../../../packages/domain/src/index";

export type BattleDamageRow = {
  key: string;
  side: "own" | "opponent";
  moveName: string;
  critical: boolean;
};

export type BattleDamageDisplayState =
  | { status: "calculating" }
  | { status: "failed" }
  | { status: "complete"; results: readonly CalculationResult[] };

export function BattleDamageDisplay({
  title,
  rows,
  state,
}: {
  title: string;
  rows: readonly BattleDamageRow[];
  state: BattleDamageDisplayState;
}) {
  const results = state.status === "complete" ? state.results : null;
  return (
    <section aria-label={title}>
      <h4>{title}</h4>
      {!rows.length && (
        <p>
          計算できる技がありません。相手の判明技を入力するか、「相手の全習得技を展開」を有効にしてください。
        </p>
      )}
      {state.status === "failed" && (
        <p role="alert">
          計算できませんでした。対戦の入力は保持しています。「相手の全習得技を展開」を切り替えるか、状態を変更して再試行してください。
        </p>
      )}
      {rows.length > 0 && state.status === "calculating" && <p>計算中</p>}
      <table>
        <thead>
          <tr>
            <th>方向</th>
            <th>技</th>
            <th>命中時</th>
            <th>ダメージ</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const result = results?.[index];
            const damage =
              result && result.status !== "unsupported"
                ? result.distribution.outcomes
                    .filter((outcome) => outcome.probability > 0)
                    .map((outcome) => outcome.damage)
                : [];
            return (
              <tr key={row.key}>
                <td>{row.side === "own" ? "与ダメージ" : "被ダメージ"}</td>
                <td>{row.moveName}</td>
                <td>{row.critical ? "急所" : "通常"}</td>
                <td>
                  {!result
                    ? "—"
                    : result.status === "unsupported"
                      ? "未対応・候補を除外しません"
                      : damage.length
                        ? `${Math.min(...damage)}–${Math.max(...damage)}`
                        : "結果なし"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {results?.some(
        (result) =>
          result.status === "partial" ||
          (result.status === "success" && !result.verified),
      ) && <p role="alert">未検証の条件を含みます。計算結果は参考値です。</p>}
    </section>
  );
}
