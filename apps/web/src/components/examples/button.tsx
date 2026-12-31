import type { ComponentExample } from "../ComponentCatalog";

export const buttonExample: ComponentExample = {
  name: "button",
  states: [
    { name: "通常", render: () => <button type="button">保存する</button> },
    {
      name: "無効",
      render: () => (
        <button type="button" disabled>
          保存する
        </button>
      ),
    },
  ],
};
