import { type ReactNode, useState } from "react";

const features = [
  ["battle", "対戦ワークスペース"],
  ["history", "対戦履歴"],
  ["collection", "個体・パーティ管理"],
  ["calculation", "自由計算"],
  ["statistics", "環境統計"],
] as const;
const dataDestination = ["data", "データ管理"] as const;
const destinations = [...features, dataDestination] as const;

export type WorkspacePage = (typeof destinations)[number][0];

type WorkspaceNavigationProps = {
  current: WorkspacePage;
  onNavigate: (page: WorkspacePage) => void;
  dataNotice?: ReactNode;
} & Record<WorkspacePage, ReactNode>;

export function WorkspaceNavigation(props: WorkspaceNavigationProps) {
  const [visited, setVisited] = useState(
    () => new Set<WorkspacePage>([props.current]),
  );
  const pages = destinations.filter(
    ([id]) => id !== "history" || props.history,
  );
  const featurePages = pages.filter(([id]) => id !== "data");
  function navigate(page: WorkspacePage) {
    setVisited((previous) => new Set(previous).add(page));
    props.onNavigate(page);
  }
  function isReady(id: WorkspacePage) {
    return (
      (id !== "history" && id !== "calculation") ||
      visited.has(id) ||
      props.current === id
    );
  }
  function renderDestination([id, label]: (typeof destinations)[number]) {
    return (
      <button
        key={id}
        type="button"
        aria-current={props.current === id ? "page" : undefined}
        aria-controls={`workspace-${id}`}
        onClick={() => navigate(id)}
      >
        {label}
      </button>
    );
  }
  return (
    <div className="workspace-shell">
      {props.dataNotice && (
        <div className="workspace-notice ui-card">
          {props.dataNotice}
          <button type="button" onClick={() => navigate("data")}>
            データ管理を開く
          </button>
        </div>
      )}
      <nav className="workspace-sidebar" aria-label="機能切り替え">
        {featurePages.map(renderDestination)}
        <div className="workspace-divider" aria-hidden="true" />
        {renderDestination(dataDestination)}
      </nav>
      <div className="workspace-page">
        {props.current === "history" && !props.history && (
          <p>本人確認ができるまで対戦履歴は表示されません。</p>
        )}
        {pages.map(([id, label]) => (
          <div
            key={id}
            id={`workspace-${id}`}
            className="workspace-panel ui-card"
            hidden={props.current !== id}
          >
            <h2>{label}</h2>
            {isReady(id) && props[id]}
          </div>
        ))}
      </div>
    </div>
  );
}
