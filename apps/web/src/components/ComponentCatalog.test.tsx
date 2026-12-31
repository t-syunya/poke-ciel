import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ComponentCatalog, type ComponentExample } from "./ComponentCatalog";
import { componentExamples } from "./examples";

function exampleNamed(name: string) {
  const example = componentExamples.find((entry) => entry.name === name);
  if (!example) throw new Error(`Missing example: ${name}`);
  return example;
}

describe("ComponentCatalog", () => {
  it("最初の例の実buttonで通常と無効を表示する", () => {
    expect(componentExamples[0]?.name).toBe("button");
    const example = exampleNamed("button");
    expect(example.states.map(({ name }) => name)).toEqual(["通常", "無効"]);

    const markup = renderToStaticMarkup(
      <ComponentCatalog examples={[example]} />,
    );
    expect(markup).toContain('aria-label="button"');
    expect(markup).toContain("<h3>button</h3>");
    expect(markup).toContain("<h4>通常</h4>");
    expect(markup).toContain("<h4>無効</h4>");
    expect(markup).toContain('<button type="button">保存する</button>');
    expect(markup).toContain(
      '<button type="button" disabled="">保存する</button>',
    );
  });

  it("ComponentExampleの配列へ追加するだけで描画できる", () => {
    const addition: ComponentExample = {
      name: "追加例",
      states: [
        {
          name: "通常",
          render: () => <output>追加の内容</output>,
        },
      ],
    };

    const markup = renderToStaticMarkup(
      <ComponentCatalog examples={[...componentExamples, addition]} />,
    );
    expect(markup.indexOf('aria-label="button"')).toBeLessThan(
      markup.indexOf('aria-label="追加例"'),
    );
    expect(markup).toContain('aria-label="追加例"');
    expect(markup).toContain("<h3>追加例</h3>");
    expect(markup).toContain("<h4>通常</h4>");
    expect(markup).toContain("<output>追加の内容</output>");
  });

  it("WorkspaceNavigationを独立した本体部品の例として表示する", () => {
    const example = exampleNamed("WorkspaceNavigation");
    expect(example.states.map(({ name }) => name)).toEqual(["通常"]);

    const markup = renderToStaticMarkup(
      <ComponentCatalog examples={[example]} />,
    );
    expect(markup).toContain('aria-label="WorkspaceNavigation"');
    expect(markup).toContain("<h3>WorkspaceNavigation</h3>");
    expect(markup).toContain(
      '<nav class="workspace-sidebar" aria-label="機能切り替え">',
    );
    expect(markup).toContain('aria-current="page"');
    expect(markup).toContain('id="workspace-battle"');
    expect(markup).toContain("対戦の内容");
  });
});
