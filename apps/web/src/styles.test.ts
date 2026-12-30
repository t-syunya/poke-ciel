import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { workspaceStyles } from "./battlePresentationStyles";

const stylesheet = readFileSync(
  new URL("./styles.css", import.meta.url),
  "utf8",
).replace(/\s+/g, " ");

function hasDeclaration(
  source: string,
  className: string,
  declaration: RegExp,
) {
  const selector = new RegExp(`\\.${className}(?=[\\s,{])`);
  return Array.from(source.matchAll(/([^{}]+)\{([^{}]*)\}/g)).some(
    (match) =>
      selector.test(match[1] ?? "") && declaration.test(match[2] ?? ""),
  );
}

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

  it("自由計算のクラス・利用可能幅に応じた3列から2列・1列への切り替え・表の折り返しを定義する", () => {
    for (const className of [
      "free-calculation",
      "free-calculation-toolbar",
      "free-calculation-actions",
      "free-calculation-layout",
      "free-calculation-panel",
      "free-calculation-attacker",
      "free-calculation-defender",
      "free-calculation-results",
      "free-calculation-planning",
    ]) {
      expect(stylesheet).toMatch(new RegExp(`\\.${className}(?=[\\s,{])`));
    }
    expect(stylesheet).toContain(
      ".free-calculation { min-width: 0; overflow-wrap: anywhere; container-type: inline-size; }",
    );
    expect(stylesheet).toMatch(
      /\.free-calculation-layout \{ display: grid; grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\) minmax\(0, 1\.15fr\); gap: 1rem; align-items: start; min-width: 0; \}/,
    );
    expect(stylesheet).toMatch(
      /\.free-calculation-panel \{ min-width: 0; [^}]*background: var\(--ui-card\);/,
    );
    for (const [className, column] of [
      ["attacker", "1"],
      ["defender", "2"],
      ["results", "3"],
      ["planning", "1 / -1"],
    ] as const) {
      expect(stylesheet).toContain(
        `.free-calculation-${className} { grid-column: ${column}; }`,
      );
    }
    const twoColumns = stylesheet.slice(
      stylesheet.indexOf("@container (max-width: 1100px)"),
      stylesheet.lastIndexOf("@container (max-width: 800px)"),
    );
    expect(twoColumns).toContain(
      ".free-calculation-layout { grid-template-columns: repeat(2, minmax(0, 1fr)); }",
    );
    expect(twoColumns).toContain(
      ".free-calculation-results, .free-calculation-planning { grid-column: 1 / -1; }",
    );
    const oneColumn = stylesheet.slice(
      stylesheet.lastIndexOf("@container (max-width: 800px)"),
    );
    expect(oneColumn).toMatch(
      /\.free-calculation-toolbar, \.free-calculation-layout \{ grid-template-columns: minmax\(0, 1fr\); \}/,
    );
    expect(oneColumn).toContain(
      ".free-calculation-attacker, .free-calculation-defender, .free-calculation-results, .free-calculation-planning { grid-column: 1 / -1; }",
    );
    expect(stylesheet).toMatch(
      /\.free-calculation table \{ width: 100%; table-layout: fixed; border-collapse: collapse; overflow-wrap: anywhere; \}/,
    );
    expect(stylesheet).toMatch(
      /\.free-calculation th, \.free-calculation td \{ [^}]*overflow-wrap: anywhere;/,
    );
  });

  it("自由計算の個別規則が共通のフォーカスと無効表示を上書きしない", () => {
    const rules = [...stylesheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
      (match) => match[1]?.includes(".free-calculation"),
    );
    expect(rules).not.toHaveLength(0);
    const declarations = rules.map((match) => match[2]).join(" ");
    expect(declarations).not.toMatch(
      /:focus\b|:disabled\b|\[disabled\]|cursor:/,
    );
  });
  it("環境統計のカードを2列と1列で切り替え、折り返しを共通部品に合わせる", () => {
    for (const className of [
      "meta-content",
      "meta-summary",
      "meta-categories",
      "meta-category",
      "ui-status",
    ])
      expect(stylesheet).toMatch(new RegExp(`\\.${className}(?=[\\s,{])`));
    const metaRules = [...stylesheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
      (match) => /\.(?:meta-|ui-status)/.test(match[1] ?? ""),
    );
    expect(metaRules).not.toHaveLength(0);
    const declarations = metaRules.map((match) => match[2] ?? "").join(" ");
    expect(declarations).toContain("min-width: 0;");
    expect(declarations).toContain("overflow-wrap: anywhere;");
    expect(
      hasDeclaration(
        stylesheet,
        "meta-categories",
        /grid-template-columns: (?:repeat\(2, minmax\(0, 1fr\)\)|minmax\(0, 1fr\) minmax\(0, 1fr\));/,
      ),
    ).toBe(true);
    const mobile = stylesheet.slice(
      stylesheet.lastIndexOf("@media (max-width: 800px)"),
    );
    expect(
      hasDeclaration(
        mobile,
        "meta-categories",
        /grid-template-columns: (?:minmax\(0, 1fr\)|1fr);/,
      ),
    ).toBe(true);
    expect(declarations).not.toMatch(
      /:focus\b|:disabled\b|\[disabled\]|cursor:/,
    );
  });

  it("データ管理のカード・2列と1列・折り返しを定義し、共通操作規則を上書きしない", () => {
    for (const className of [
      "data-management",
      "data-management-status",
      "data-management-actions",
      "data-management-conflicts",
      "data-management-conflict",
    ])
      expect(stylesheet).toMatch(new RegExp(`\\.${className}(?=[\\s,{])`));
    expect(hasDeclaration(stylesheet, "data-management", /min-width: 0;/)).toBe(
      true,
    );
    expect(
      hasDeclaration(stylesheet, "data-management", /overflow-wrap: anywhere;/),
    ).toBe(true);
    for (const className of [
      "data-management-status",
      "data-management-conflict",
    ]) {
      expect(hasDeclaration(stylesheet, className, /min-width: 0;/)).toBe(true);
      expect(
        hasDeclaration(stylesheet, className, /overflow-wrap: anywhere;/),
      ).toBe(true);
    }
    expect(
      hasDeclaration(
        stylesheet,
        "data-management-conflicts",
        /grid-template-columns: (?:repeat\(2, minmax\(0, 1fr\)\)|minmax\(0, 1fr\) minmax\(0, 1fr\));/,
      ),
    ).toBe(true);
    const mobile = stylesheet.slice(
      stylesheet.indexOf("@media (max-width: 800px)"),
    );
    expect(
      hasDeclaration(
        mobile,
        "data-management-conflicts",
        /grid-template-columns: (?:minmax\(0, 1fr\)|1fr);/,
      ),
    ).toBe(true);

    const cardRule = Array.from(
      stylesheet.matchAll(/([^{}]+)\{([^{}]*)\}/g),
    ).find(
      (match) =>
        /\.data-management > (?:section|fieldset)/.test(match[1] ?? "") &&
        /border: 1px solid var\(--ui-line\);/.test(match[2] ?? "") &&
        /background: var\(--ui-card\);/.test(match[2] ?? ""),
    );
    expect(cardRule).toBeDefined();
    const rules = [...stylesheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
      (match) => /\.data-management/.test(match[1] ?? ""),
    );
    expect(rules).not.toHaveLength(0);
    const declarations = rules.map((match) => match[2] ?? "").join(" ");
    expect(declarations).not.toMatch(
      /:focus\b|:disabled\b|\[disabled\]|cursor:/,
    );
  });
});
