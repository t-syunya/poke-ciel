import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ComponentCatalog, type ComponentExample } from "./ComponentCatalog";
import { componentExamples } from "./examples";

const imageRoot =
  "https://raw.githubusercontent.com/PokeAPI/sprites/d7b009d97244ac1454f6ef44ed808ad5b9f8edab/sprites/pokemon";
const imagePattern = new RegExp(
  `^${imageRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(?:versions/generation-ix/champions/icons|other/official-artwork)/[0-9]+[.]png$`,
);

function exampleNamed(name: string) {
  const example = componentExamples.find((entry) => entry.name === name);
  if (!example) throw new Error(`Missing example: ${name}`);
  return example;
}

describe("ComponentCatalog", () => {
  it("最初の例の実buttonで通常と無効を表示する", () => {
    expect(componentExamples.map(({ name }) => name)).toEqual([
      "button",
      "WorkspaceNavigation",
      "PokemonFrame",
      "PartySelection",
      "BattlefieldPreview",
      "BattleDamageDisplay",
      "BattleStateFields",
      "BattleWorkspace",
      "OpponentInference",
    ]);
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

describe("PokemonFrameExample", () => {
  const pokemonFrame = exampleNamed("PokemonFrame");
  const renderState = (name: string) => {
    const state = pokemonFrame.states.find((entry) => entry.name === name);
    if (!state) throw new Error(`Missing state: ${name}`);
    const examples = [{ name: "PokemonFrame", states: [state] }];
    return renderToStaticMarkup(<ComponentCatalog examples={examples} />);
  };
  const progressTag = (markup: string) =>
    markup.match(/<progress\b[^>]*>/)?.[0] ?? "";

  it("6状態のHP値とゲージを契約順に区別して表示する", () => {
    expect(pokemonFrame.states.map(({ name }) => name)).toEqual([
      "満タン",
      "残り1",
      "瀕死",
      "HP不明",
      "長い名前",
      "画像欠損",
    ]);
    for (const [name, label, value] of [
      ["満タン", "HP: 200 / 200", "200"],
      ["残り1", "HP: 1 / 200", "1"],
      ["瀕死", "HP: 0 / 200", "0"],
    ] as const) {
      const html = renderState(name);
      expect(html).toContain(label);
      expect(progressTag(html)).toContain(`value="${value}"`);
      expect(progressTag(html)).toContain('max="200"');
    }
    const unknown = renderState("HP不明");
    expect(unknown).toContain("HP: 不明");
    expect(unknown).toContain("HPゲージ未確認");
    expect(unknown).not.toContain("<progress");
    expect(renderState("瀕死")).not.toContain("HP: 不明");
  });

  it("長い名前と固定画像URLを表示し、画像失敗例も登録済みURLを使う", () => {
    expect(renderState("長い名前")).toContain(
      "とても長い名前のポケモンでカードの折り返しを確認するための見本",
    );
    const rendered = pokemonFrame.states
      .map(({ name }) => renderState(name))
      .join("");
    const sources = Array.from(
      rendered.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g),
      (match) => match[1] ?? "",
    );
    expect(sources).toHaveLength(6);
    expect(sources.every((src) => imagePattern.test(src))).toBe(true);
    expect(renderState("画像欠損")).toContain(
      `src="${imageRoot}/versions/generation-ix/champions/icons/445.png"`,
    );
  });
});

describe("PartySelectionExample", () => {
  const example = exampleNamed("PartySelection");
  const renderState = (name: string) => {
    const state = example.states.find((entry) => entry.name === name);
    if (!state) throw new Error(`Missing state: ${name}`);
    return renderToStaticMarkup(
      <ComponentCatalog examples={[{ name: example.name, states: [state] }]} />,
    );
  };

  it("空・選出途中・3体選出を本体の6枠と選出要約で表示する", () => {
    expect(example.states.map(({ name }) => name)).toEqual([
      "空",
      "選出途中",
      "3体選出",
    ]);
    for (const name of ["空", "選出途中", "3体選出"]) {
      const html = renderState(name);
      expect(html.match(/<legend>枠[1-6]<\/legend>/g)).toHaveLength(6);
      expect(html.match(/<div class="pokemon-frame">/g)).toHaveLength(6);
      expect(html).toContain('class="battle-selection-summary"');
    }

    const empty = renderState("空");
    expect(empty).toContain("先発: 未指定 / 選出順: 未指定");
    expect(empty).not.toContain('aria-pressed="true"');
    expect(empty.match(/を選出する"/g)).toHaveLength(6);

    const partial = renderState("選出途中");
    expect(partial.match(/aria-pressed="true"/g)).toHaveLength(2);
    expect(partial).toMatch(/先発: [^<]+ \/ 選出順: 1\. [^<]+、2\. [^<]+/);

    const complete = renderState("3体選出");
    expect(complete.match(/aria-pressed="true"/g)).toHaveLength(3);
    expect(complete).toMatch(
      /先発: [^<]+ \/ 選出順: 1\. [^<]+、2\. [^<]+、3\. [^<]+/,
    );
    expect(complete.match(/を選出する"/g)).toHaveLength(3);
    expect(
      complete.match(/<button[^>]*disabled=""[^>]*>[^<]*<\/button>/g),
    ).toHaveLength(3);
  });

  it("各状態は操作通知を持ち、固定URLの画像だけを使う", () => {
    const rendered = example.states.map(({ name }) => renderState(name));
    for (const html of rendered) {
      expect(html).toContain('<output aria-live="polite"></output>');
    }
    const sources = Array.from(
      rendered.join("").matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g),
      (match) => match[1] ?? "",
    );
    expect(sources).toHaveLength(18);
    expect(sources.every((src) => imagePattern.test(src))).toBe(true);
  });
});

describe("BattlefieldPreviewExample", () => {
  const example = exampleNamed("BattlefieldPreview");
  const renderState = (name: string) => {
    const state = example.states.find((entry) => entry.name === name);
    if (!state) throw new Error(`Missing state: ${name}`);
    return renderToStaticMarkup(
      <ComponentCatalog examples={[{ name: example.name, states: [state] }]} />,
    );
  };

  it("交代後の自分と相手を本体の対面表示と固定画像で描画する", () => {
    expect(example.states.map(({ name }) => name)).toEqual(["交代後"]);
    const html = renderState("交代後");
    expect(html).toContain('aria-label="実際の場"');
    expect(html).toContain("自分の場");
    expect(html).toContain("相手の場");
    expect(html).toMatch(/class="battle-side battle-side-own"/);
    expect(html).toMatch(/class="battle-side battle-side-opponent"/);
    expect(html.match(/<div class="pokemon-frame">/g)).toHaveLength(2);
    expect(html).not.toContain("未知のポケモン");
    const [own, opponent = ""] = html.split(
      '<div class="battle-side battle-side-opponent">',
    );
    expect(own).toContain("<span>ガブリアス</span>");
    expect(opponent).toContain("<span>ゴリランダー</span>");
    const sources = Array.from(
      html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g),
      (match) => match[1] ?? "",
    );
    expect(sources).toHaveLength(2);
    expect(
      sources.every((src) => src.includes("/other/official-artwork/")),
    ).toBe(true);
    expect(sources.every((src) => imagePattern.test(src))).toBe(true);
  });
});

describe("BattleDamageDisplayExample", () => {
  const example = exampleNamed("BattleDamageDisplay");
  const title = "表示例: 実際の状態で計算";
  const renderState = (name: string) => {
    const state = example.states.find((entry) => entry.name === name);
    if (!state) throw new Error(`Missing state: ${name}`);
    return renderToStaticMarkup(
      <ComponentCatalog examples={[{ name: example.name, states: [state] }]} />,
    );
  };
  const expectDamageRows = (
    markup: string,
    ownDamage: string,
    opponentDamage: string,
  ) => {
    expect(markup).toContain(`<section aria-label="${title}">`);
    expect(markup).toContain(`<h4>${title}</h4>`);
    expect(markup).toContain(
      `<tr><td>与ダメージ</td><td>10まんボルト</td><td>通常</td><td>${ownDamage}</td></tr>`,
    );
    expect(markup).toContain(
      `<tr><td>被ダメージ</td><td>フレアドライブ</td><td>急所</td><td>${opponentDamage}</td></tr>`,
    );
  };

  it("5状態を契約順に表示する", () => {
    expect(example.states.map(({ name }) => name)).toEqual([
      "通常範囲",
      "計算中",
      "未対応",
      "失敗",
      "未検証警告",
    ]);
  });

  it("通常範囲・計算中・未対応・失敗を表示する", () => {
    const normal = renderState("通常範囲");
    expectDamageRows(normal, "185–211", "42–56");
    expect(normal).not.toContain('role="alert"');

    const calculating = renderState("計算中");
    expectDamageRows(calculating, "—", "—");
    expect(calculating).toContain("<p>計算中</p>");
    expect(calculating).not.toMatch(/185–211|42–56/);

    const unsupported = renderState("未対応");
    expectDamageRows(
      unsupported,
      "未対応・候補を除外しません",
      "未対応・候補を除外しません",
    );
    expect(
      unsupported.match(/<td>未対応・候補を除外しません<\/td>/g),
    ).toHaveLength(2);
    expect(unsupported).not.toMatch(/role="alert"|185–211|42–56/);

    const failed = renderState("失敗");
    expectDamageRows(failed, "—", "—");
    expect(failed).toContain('<p role="alert">計算できませんでした。');
    expect(failed).not.toMatch(/185–211|42–56|計算中/);
  });

  it("未検証の部分結果は範囲と参考値の警告を表示する", () => {
    const warning = renderState("未検証警告");
    expectDamageRows(warning, "170–196", "36–48");
    expect(warning).toContain(
      '<p role="alert">未検証の条件を含みます。計算結果は参考値です。</p>',
    );
    expect(warning).not.toMatch(/185–211|42–56/);
  });
});

describe("BattleStateFieldsExample", () => {
  const example = exampleNamed("BattleStateFields");
  const renderState = (name: string) => {
    const state = example.states.find((entry) => entry.name === name);
    if (!state) throw new Error(`Missing state: ${name}`);
    return renderToStaticMarkup(
      <ComponentCatalog examples={[{ name: example.name, states: [state] }]} />,
    );
  };
  const fieldsetFor = (markup: string, legend: string) =>
    markup.match(
      new RegExp(
        `<fieldset[^>]*><legend>[^<]*${legend}[^<]*</legend>([\\s\\S]*?)</fieldset>`,
      ),
    )?.[1] ?? "";
  const inputValue = (markup: string, label: string) =>
    markup.match(
      new RegExp(`<label[^>]*>${label}<input[^>]*\\bvalue="([^"]*)"`),
    )?.[1];
  const inputValues = (markup: string, label: string) =>
    Array.from(
      markup.matchAll(
        new RegExp(`<label[^>]*>${label}<input[^>]*\\bvalue="([^"]*)"`, "g"),
      ),
      (match) => match[1] ?? "",
    );
  const selectedOption = (markup: string, label: string) => {
    const select =
      markup.match(
        new RegExp(`<label[^>]*>${label}<select[^>]*>([\\s\\S]*?)</select>`),
      )?.[1] ?? "";
    const option = select.match(
      /<option value="([^"]*)" selected="">([^<]+)<\/option>/,
    );
    return [option?.[1], option?.[2]];
  };

  it("実際の状態・仮想条件・未観測を契約順に表示する", () => {
    expect(example.states.map(({ name }) => name)).toEqual([
      "実際の状態",
      "仮想条件",
      "未観測",
    ]);

    for (const {
      name,
      weather,
      ownReflect,
      opponentLightScreen,
      garchompHp,
      rillaboomHp,
    } of [
      {
        name: "実際の状態",
        weather: ["sun", "にほんばれ"],
        ownReflect: ["false", "なし"],
        opponentLightScreen: ["true", "あり"],
        garchompHp: ["92", "183"],
        rillaboomHp: ["168", "205"],
      },
      {
        name: "仮想条件",
        weather: ["rain", "あまごい"],
        ownReflect: ["true", "あり"],
        opponentLightScreen: ["false", "なし"],
        garchompHp: ["61", "183"],
        rillaboomHp: ["120", "205"],
      },
    ] as const) {
      const html = renderState(name);
      expect(selectedOption(html, "天候")).toEqual(weather);
      expect(
        selectedOption(fieldsetFor(html, "自分の壁"), "リフレクター"),
      ).toEqual(ownReflect);
      expect(
        selectedOption(fieldsetFor(html, "相手の壁"), "ひかりのかべ"),
      ).toEqual(opponentLightScreen);

      const garchomp = fieldsetFor(html, "ガブリアス");
      expect(inputValue(garchomp, "最大HP")).toBe(garchompHp[1]);
      expect(inputValue(garchomp, "正確HP")).toBe(garchompHp[0]);

      const rillaboom = fieldsetFor(html, "相手の枠2：ゴリランダー");
      expect(inputValue(rillaboom, "最大HP")).toBe(rillaboomHp[1]);
      expect(inputValue(rillaboom, "正確HP")).toBe(rillaboomHp[0]);
    }
  });

  it("未観測の天候・各壁・HP・ゲージを不明として表示する", () => {
    const html = renderState("未観測");
    expect(selectedOption(html, "天候")).toEqual(["", "不明"]);
    for (const [side, labels] of [
      ["自分の壁", ["リフレクター", "ひかりのかべ", "オーロラベール"]],
      ["相手の壁", ["リフレクター", "ひかりのかべ", "オーロラベール"]],
    ] as const) {
      const fieldset = fieldsetFor(html, side);
      for (const label of labels) {
        expect(selectedOption(fieldset, label)).toEqual(["unknown", "不明"]);
      }
    }
    for (const label of ["最大HP", "正確HP", "割合HP（%）"]) {
      const values = inputValues(html, label);
      expect(values.length).toBeGreaterThan(0);
      expect(values.every((value) => value === "")).toBe(true);
    }
    expect(html).not.toMatch(/<(?:progress|input[^>]*type="range")/);
  });
});

describe("OpponentInferenceExample", () => {
  const example = exampleNamed("OpponentInference");
  const renderState = (name: string) => {
    const state = example.states.find((entry) => entry.name === name);
    if (!state) throw new Error(`Missing state: ${name}`);
    return renderToStaticMarkup(
      <ComponentCatalog examples={[{ name: example.name, states: [state] }]} />,
    );
  };

  it("5状態を契約順に表示する", () => {
    expect(example.states.map(({ name }) => name)).toEqual([
      "判明情報",
      "未観測",
      "推定中",
      "候補あり",
      "候補なし",
    ]);
  });

  it("判明情報と未観測の未判明を区別する", () => {
    const known = renderState("判明情報");
    expect(known).toContain("ねこだまし");
    expect(known).toContain("はたきおとす");
    expect(known).toContain("いかく");
    expect(
      known.match(/class="battle-known-status">判明<\/span>/g),
    ).toHaveLength(3);
    expect(known).toContain(
      'class="battle-known-status">判明</span>・<span>なし</span>',
    );
    expect(known).toContain("推定結果なし");

    const unknown = renderState("未観測");
    for (const label of ["技", "特性", "持ち物"]) {
      expect(unknown).toContain(
        `<strong>${label}:</strong> <span class="battle-unknown-status">未判明</span>`,
      );
    }
    expect(
      unknown.match(/battle-unknown-status">未判明<\/span>/g),
    ).toHaveLength(3);
    expect(unknown).toContain("推定結果なし");
    expect(unknown).not.toContain("推定候補なし");
  });

  it("推定中・候補あり・候補なしを契約どおりに表示する", () => {
    const loading = renderState("推定中");
    expect(loading).toContain("推定結果を読み込み中です。");
    expect(loading).not.toContain("推定結果なし");

    const candidate = renderState("候補あり");
    expect(candidate).toContain("ガオガエン");
    expect(candidate).toContain(
      '<span class="battle-inference-tag">推定</span>',
    );
    expect(candidate).toContain("探索済み候補内の近似スコア: 75%");
    expect(candidate).toContain("環境確率: 未取得");
    expect(candidate).toContain(
      '<strong>持ち物:</strong> <span class="battle-known-status">判明</span>・<span>なし</span>',
    );
    expect(candidate).toContain("<strong>持ち物:</strong> なし</p>");

    const none = renderState("候補なし");
    expect(none).toContain("<p>推定候補なし。</p>");
    expect(none).not.toContain("未判明");
    expect(none).not.toContain("推定結果なし");
  });
});
