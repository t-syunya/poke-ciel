import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { workspaceStyles } from "./battlePresentationStyles";

const stylesheet = readFileSync(
  new URL("./styles.css", import.meta.url),
  "utf8",
).replace(/\s+/g, " ");

describe("共通CSS", () => {
  it("読み込みと配色トークン", () => {
    const main = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");
    expect(main).toContain('import "./styles.css";');
    for (const [token, value] of Object.entries({
      "--ui-nav": "#202536",
      "--ui-surface": "#f7f8fc",
      "--ui-accent": "#5750c7",
      "--ui-card": "#ffffff",
      "--ui-focus": "#8981ed",
      "--ui-line": "#d1d5e5",
    })) {
      expect(stylesheet).toContain(`${token}: ${value};`);
    }
  });

  it("配色・操作部品・エラー・狭幅の共通規則", () => {
    expect(stylesheet).toMatch(
      /body \{ background: var\(--ui-surface\); margin: 0; color: #151826;/,
    );
    expect(stylesheet).toMatch(/\.app-main \{ min-width: 0; padding: 1rem;/);
    expect(stylesheet).toMatch(
      /\.workspace-sidebar \{ [^}]*background: var\(--ui-nav\);/,
    );
    expect(stylesheet).toMatch(
      /\.workspace-sidebar button\[aria-current="page"\] \{ background: var\(--ui-accent\);/,
    );
    expect(stylesheet).toMatch(
      /\.workspace-divider \{ [^}]*border-top: 1px solid #ffffff24;/,
    );
    expect(stylesheet).toMatch(
      /\.ui-card \{ [^}]*background: var\(--ui-card\);/,
    );
    expect(stylesheet).toMatch(
      /button \{ [^}]*border: 1px solid var\(--ui-line\);/,
    );
    expect(stylesheet).toMatch(
      /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):not\(\[type="range"\]\), select, textarea \{ [^}]*border: 1px solid var\(--ui-line\);[^}]*background: var\(--ui-card\);/,
    );
    expect(stylesheet).toMatch(/select, textarea \{ [^}]*border: 1px solid/);
    expect(stylesheet).toMatch(
      /input:is\(\[type="checkbox"\], \[type="radio"\], \[type="range"\]\) \{ accent-color: var\(--ui-accent\);/,
    );
    expect(stylesheet).toMatch(
      /button:disabled, input:disabled, select:disabled, textarea:disabled \{ cursor: not-allowed; opacity: 0\.55;/,
    );
    expect(stylesheet).toMatch(
      /:where\(button, input, select, textarea, a, summary\):focus-visible \{ outline: 3px solid var\(--ui-focus\);/,
    );
    expect(stylesheet).toMatch(/\[role="alert"\] \{ [^}]*background: #fff5f5;/);
    expect(stylesheet).toMatch(/body \{ [^}]*overflow-wrap: anywhere;/);
    expect(stylesheet).toMatch(
      /pre \{ max-width: 100%; white-space: pre-wrap; overflow-wrap: anywhere;/,
    );
    expect(stylesheet).toMatch(
      /@media \(max-width: 800px\) \{ \.workspace-shell \{ display: block;/,
    );
    expect(stylesheet).toMatch(
      /@media \(max-width: 800px\) \{[\s\S]*?\.app-main \{ padding: 0\.75rem;/,
    );
    expect(stylesheet).toMatch(
      /@media \(max-width: 800px\) \{[\s\S]*?\.workspace-sidebar \{ position: static; flex-direction: row; flex-wrap: wrap;/,
    );
  });

  it("対戦欄の個別規則が共通のフォーカスと無効表示を上書きしない", () => {
    expect(workspaceStyles).not.toContain(":focus-visible");
    expect(workspaceStyles).not.toContain("button:disabled");
    expect(workspaceStyles).not.toContain("cursor:");
  });
});
