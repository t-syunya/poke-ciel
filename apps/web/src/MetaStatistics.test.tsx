import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  type Catalog,
  normalizeSynthetic,
} from "../../../packages/meta/src/index";
import {
  LocalMetaRepository,
  readLocalMeta,
  updateLocalMeta,
} from "../../../packages/meta/src/local";
import { parseMetaResponse } from "../../../packages/meta/src/response";
import { MetaContent, MetaStatistics } from "./MetaStatistics";

describe("M06 statistics presentation", () => {
  it("renders persisted offline normalization through the production presentation component", async () => {
    const root = resolve(".cache/tmp");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(resolve(root, "meta-ui-"));
    const store = new LocalMetaRepository(directory);
    await updateLocalMeta({
      store,
      now: 0,
      enabled: true,
      ids: ["example"],
      catalog: {
        species: { example: "合成" },
        move: { sample: "合成技" },
        ability: {},
        held_item: {},
        stat_alignment: {},
        teammate: {},
      },
      fixture: async () =>
        Response.json({
          showdownId: "example",
          format: "Singles",
          season: "Current",
          date: null,
          rows: [
            {
              category: "move",
              name: "sample",
              rank: 1,
              percentage: "0%",
              percentage_value: 0,
            },
          ],
        }),
      wait: async () => {},
    });
    const result = await readLocalMeta(
      new LocalMetaRepository(directory),
      "example",
      86_400_000,
      true,
    );
    const admitted = parseMetaResponse(
      JSON.parse(JSON.stringify(result)),
      "example",
    );
    const html = renderToStaticMarkup(
      createElement(MetaContent, { result: admitted }),
    );
    expect(html).toContain("合成技: 0%");
    expect(html).toContain("実統計ではありません");
    expect(html).toContain("旧正常版");
    expect(html).toContain(result.version);
  });
  it("hides the input outside an authenticated session", () => {
    expect(
      renderToStaticMarkup(
        createElement(MetaStatistics, { authenticated: false }),
      ),
    ).toBe("");
  });
  it("displays unavailability without implying zero usage", () => {
    const html = renderToStaticMarkup(
      createElement(MetaContent, {
        result: { status: "unavailable", version: null, data: null },
      }),
    );
    expect(html).toContain("利用できません");
    expect(html).toContain("候補の除外は行いません");
    expect(html).not.toContain("<li>");
  });
  it("shows synthetic provenance, unknown source date, missing groups and stale", () => {
    const catalog: Catalog = {
      species: { example: "合成" },
      move: {},
      held_item: {},
      ability: {},
      stat_alignment: {},
      teammate: {},
    };
    const data = normalizeSynthetic(
      {
        showdownId: "example",
        format: "Singles",
        season: "Current",
        date: null,
        rows: [],
      },
      "example",
      catalog,
      0,
    );
    const html = renderToStaticMarkup(
      createElement(MetaContent, {
        result: { status: "stale", version: "synthetic-v1", data },
      }),
    );
    for (const text of [
      "実統計ではありません",
      "1970-01-01",
      "不明",
      "旧正常版",
      "欠損あり",
      "掲載データなし",
      "synthetic-v1",
      "example",
    ])
      expect(html).toContain(text);
    expect(html).not.toContain("<li>");
  });
  it("uses a supplied species name for fresh and stale data without hiding default behavior", () => {
    const data = normalizeSynthetic(
      {
        showdownId: "example",
        format: "Singles",
        season: "Current",
        date: null,
        rows: [],
      },
      "example",
      {
        species: { example: "合成" },
        move: {},
        held_item: {},
        ability: {},
        stat_alignment: {},
        teammate: {},
      },
      0,
    );
    for (const status of ["fresh", "stale"] as const) {
      const html = renderToStaticMarkup(
        createElement(MetaContent, {
          result: { status, version: "synthetic-v1", data },
          speciesName: "合成",
        }),
      );
      expect(html).toContain("種族・フォルム: 合成");
      expect(html).not.toContain("種族・フォルム: example");
    }
    const missing = renderToStaticMarkup(
      createElement(MetaContent, {
        result: { status: "fresh", version: "synthetic-v1", data },
        speciesName: "名称不明",
      }),
    );
    expect(missing).toContain("種族・フォルム: 名称不明");
    expect(missing).not.toContain("種族・フォルム: example");
    expect(
      renderToStaticMarkup(
        createElement(MetaContent, {
          result: { status: "fresh", version: "synthetic-v1", data },
        }),
      ),
    ).toContain("種族・フォルム: example");
  });
});
