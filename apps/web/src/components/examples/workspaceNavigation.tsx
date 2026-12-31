import { useState } from "react";
import {
  WorkspaceNavigation,
  type WorkspacePage,
} from "../../WorkspaceNavigation";
import type { ComponentExample } from "../ComponentCatalog";

function WorkspaceNavigationExample() {
  const [current, setCurrent] = useState<WorkspacePage>("battle");
  return (
    <WorkspaceNavigation
      current={current}
      onNavigate={setCurrent}
      battle={<p>対戦の内容</p>}
      history={<input aria-label="履歴の未送信入力" defaultValue="" />}
      collection={<p>管理の内容</p>}
      calculation={<p>計算の内容</p>}
      statistics={<p>統計の内容</p>}
      data={<p>データの内容</p>}
    />
  );
}

export const workspaceNavigationExample: ComponentExample = {
  name: "WorkspaceNavigation",
  states: [
    {
      name: "通常",
      render: () => <WorkspaceNavigationExample />,
    },
  ],
};
