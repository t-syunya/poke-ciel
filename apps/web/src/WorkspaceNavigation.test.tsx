import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { WorkspaceNavigation, type WorkspacePage } from "./WorkspaceNavigation";

const destinations = [
  ["battle", "対戦ワークスペース"],
  ["collection", "個体・パーティ管理"],
  ["calculation", "自由計算"],
  ["statistics", "環境統計"],
  ["data", "データ管理"],
] as const;
const historyDestination = ["history", "対戦履歴"] as const;
const withHistory = [
  destinations[0],
  historyDestination,
  destinations[1],
  destinations[2],
  destinations[3],
  destinations[4],
] as const;

function navigationProps(current: WorkspacePage) {
  return {
    current,
    onNavigate: () => {},
    battle: <p>対戦を開く</p>,
    history: null,
    collection: <input aria-label="管理用の入力" defaultValue="保持する値" />,
    calculation: <p>自由計算</p>,
    statistics: <p>環境統計</p>,
    data: <p>データ管理</p>,
  };
}

function navButtons(html: string) {
  const nav = html.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
  return [...nav.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map(
    ([, attributes, label]) => ({ attributes, label }),
  );
}

it("認証なしでも5機能を順序どおり表示し、現在地と入力を保持する", () => {
  const html = renderToStaticMarkup(
    <WorkspaceNavigation {...navigationProps("battle")} />,
  );
  const nav = html.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
  expect(html).toContain(
    '<nav class="workspace-sidebar" aria-label="機能切り替え">',
  );
  expect(navButtons(html).map(({ label }) => label)).toEqual(
    destinations.map(([, label]) => label),
  );
  expect(nav.indexOf("環境統計</button>")).toBeLessThan(
    nav.indexOf('class="workspace-divider"'),
  );
  expect(nav.indexOf('class="workspace-divider"')).toBeLessThan(
    nav.indexOf("データ管理</button>"),
  );

  for (const [id, label] of destinations) {
    const attributes = navButtons(html).find(
      (button) => button.label === label,
    )?.attributes;
    expect(attributes).toContain('type="button"');
    expect(attributes).toContain(`aria-controls="workspace-${id}"`);
    expect(attributes?.includes('aria-current="page"')).toBe(id === "battle");
    expect(attributes).not.toMatch(/tabindex="-|disabled/);
    const panel = html.match(
      new RegExp(`<div[^>]*id="workspace-${id}"[^>]*>`),
    )?.[0];
    expect(panel).toBeDefined();
    expect(panel?.includes('hidden=""')).toBe(id !== "battle");
  }

  expect(html).not.toContain("対戦履歴</button>");
  expect(html).toContain('aria-label="管理用の入力"');
  expect(html).toContain('value="保持する値"');
});

it("履歴提供時の順序と、データ管理の注意表示を分離する", () => {
  const html = renderToStaticMarkup(
    <WorkspaceNavigation
      {...navigationProps("history")}
      history={<p>対戦履歴の内容</p>}
      dataNotice={<p role="alert">保存停止を解決してください</p>}
    />,
  );
  expect(navButtons(html).map(({ label }) => label)).toEqual(
    withHistory.map(([, label]) => label),
  );
  expect(
    navButtons(html).find(({ label }) => label === "対戦履歴")?.attributes,
  ).toContain('aria-current="page"');
  expect(html).toContain(
    '<div id="workspace-history" class="workspace-panel ui-card">',
  );
  expect(html).not.toContain(
    'id="workspace-history" class="workspace-panel ui-card" hidden=""',
  );
  expect(html).toContain("対戦履歴の内容");
  expect(html).toContain('class="workspace-notice ui-card"');
  expect(html).toContain('type="button">データ管理を開く</button>');
  expect(html.indexOf('role="alert"')).toBeLessThan(
    html.indexOf('id="workspace-battle"'),
  );
});
