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
      <style>{`
        .workspace-shell { display: grid; grid-template-columns: 12rem minmax(0, 1fr); gap: 1rem; }
        .workspace-sidebar { display: flex; flex-direction: column; gap: .5rem; align-self: start; position: sticky; top: 1rem; padding: .5rem; border-radius: .5rem; background: #22283a; }
        .workspace-sidebar button { min-height: 44px; padding: .625rem .75rem; border: 0; border-radius: .375rem; background: transparent; color: #eef0f8; font: inherit; text-align: left; cursor: pointer; }
        .workspace-sidebar [aria-current="page"] { font-weight: bold; background: #5040a1; color: #fff; }
        .workspace-sidebar button:focus-visible { outline: 2px solid #fff; outline-offset: -4px; }
        .workspace-page { min-width: 0; }
        @media (max-width: 800px) {
          .workspace-shell { display: block; }
          .workspace-sidebar { position: static; flex-direction: row; flex-wrap: wrap; margin-bottom: 1rem; }
        }
      `}</style>
      {props.dataNotice && (
        <div style={{ gridColumn: "1 / -1" }}>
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
          <div key={id} id={`workspace-${id}`} hidden={page !== id}>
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
