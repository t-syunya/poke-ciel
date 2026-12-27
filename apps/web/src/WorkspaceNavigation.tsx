import { type ReactNode, useState } from "react";

const destinations = [
  ["battle", "対戦ワークスペース"],
  ["history", "対戦履歴"],
  ["collection", "個体・パーティ管理"],
  ["calculation", "自由計算"],
  ["statistics", "環境統計"],
  ["data", "データ管理"],
] as const;

export function WorkspaceNavigation(
  props: Record<(typeof destinations)[number][0], ReactNode> & {
    dataNotice?: ReactNode;
  },
) {
  const [page, setPage] = useState<(typeof destinations)[number][0]>("battle");
  const [calculationVisited, setCalculationVisited] = useState(false);
  const pages = destinations.filter(([id]) => id !== "history" || props[id]);
  return (
    <div className="workspace-shell">
      {props.dataNotice && (
        <div className="workspace-notice ui-card">
          {props.dataNotice}
          <button type="button" onClick={() => setPage("data")}>
            データ管理を開く
          </button>
        </div>
      )}
      <nav className="workspace-sidebar" aria-label="機能切り替え">
        {pages.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-current={page === id ? "page" : undefined}
            aria-controls={`workspace-${id}`}
            onClick={() => {
              if (id === "calculation") setCalculationVisited(true);
              setPage(id);
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="workspace-page">
        {page === "history" && !props.history && (
          <p>本人確認ができるまで対戦履歴は表示されません。</p>
        )}
        {pages.map(([id, label]) => (
          <div
            key={id}
            id={`workspace-${id}`}
            className="workspace-panel ui-card"
            hidden={page !== id}
          >
            <h2>{label}</h2>
            {(id !== "history" || page === id) &&
              (id !== "calculation" || calculationVisited) &&
              props[id]}
          </div>
        ))}
      </div>
    </div>
  );
}
