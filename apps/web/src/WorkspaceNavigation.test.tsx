import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { WorkspaceNavigation } from "./WorkspaceNavigation";

it("対戦を初期表示し、管理画面を隠して入力を保持する", () => {
  const html = renderToStaticMarkup(
    <WorkspaceNavigation
      battle={<p>対戦を開く</p>}
      history={<p>非公開の履歴</p>}
      collection={<input aria-label="管理用の入力" defaultValue="保持する値" />}
      calculation={<p>自由計算</p>}
      statistics={<p>環境統計</p>}
      data={<p>データ管理</p>}
      dataNotice={<p role="alert">保存停止を解決してください</p>}
    />,
  );
  expect(html).toContain('aria-label="機能切り替え"');
  expect(html).toContain('aria-current="page"');
  expect(html).toContain(
    'id="workspace-battle" class="workspace-panel ui-card"><h2>',
  );
  expect(html).toContain(
    'id="workspace-collection" class="workspace-panel ui-card" hidden=""',
  );
  expect(html).toContain('value="保持する値"');
  expect(html).toContain("対戦履歴");
  expect(html).not.toContain("非公開の履歴");
  expect(html.match(/aria-controls="workspace-/g)).toHaveLength(6);
  expect(html.match(/hidden=""/g)).toHaveLength(5);
  expect(html.indexOf('role="alert"')).toBeLessThan(
    html.indexOf('id="workspace-battle"'),
  );
  expect(html).toContain('type="button">データ管理を開く</button>');
  expect(html.match(/class="workspace-panel ui-card"/g)).toHaveLength(6);
  expect(html).toContain('class="workspace-notice ui-card"');
});
