import { readFileSync } from "node:fs";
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

function attribute(tag: string, name: string) {
  return tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
}

function hasClass(tag: string, className: string) {
  return (attribute(tag, "class") ?? "").split(/\s+/).includes(className);
}

function tagsWithClass(html: string, className: string) {
  return Array.from(html.matchAll(/<[^>]+>/g), (match) => match[0]).filter(
    (tag) => hasClass(tag, className),
  );
}

function sectionMarkup(html: string, label: string) {
  return html
    .split(/(?=<section\b)/)
    .map((part) => {
      const end = part.indexOf("</section>");
      return end < 0 ? part : part.slice(0, end + "</section>".length);
    })
    .find(
      (part) =>
        attribute(part.slice(0, part.indexOf(">") + 1), "aria-label") === label,
    );
}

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
        held_item: {
          missing:
            "欠損を含む長い日本語の名前が環境統計カードから横に溢れないことを確かめる持ち物",
        },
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
            {
              category: "held_item",
              name: "missing",
              rank: 1,
              percentage: "",
              percentage_value: null,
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
    expect(tagsWithClass(html, "meta-content")).toHaveLength(1);
    expect(tagsWithClass(html, "meta-summary")).toHaveLength(1);
    expect(tagsWithClass(html, "meta-categories")).toHaveLength(1);
    const categories = tagsWithClass(html, "meta-category");
    expect(categories).toHaveLength(6);
    for (const category of categories)
      expect(hasClass(category, "ui-card")).toBe(true);
    const stateByLabel = new Map(
      categories.map((category) => [
        attribute(category, "aria-label"),
        attribute(category, "data-state"),
      ]),
    );
    expect(stateByLabel.get("技")).toBe("fresh");
    expect(stateByLabel.get("持ち物")).toBe("missing");
    expect(stateByLabel.get("特性")).toBe("unpublished");
    const statuses = tagsWithClass(html, "ui-status");
    expect(statuses.length).toBeGreaterThanOrEqual(3);
    for (const status of statuses)
      expect(attribute(status, "data-tone")).toMatch(/\S/);
    const heldItems = sectionMarkup(html, "持ち物");
    expect(heldItems).toContain(
      "欠損を含む長い日本語の名前が環境統計カードから横に溢れないことを確かめる持ち物",
    );
    expect(heldItems).toContain("欠損あり");
    expect(heldItems).toContain("割合不明");
    expect(heldItems).not.toContain("0%");
    expect(heldItems).not.toContain("0件");
    const abilities = sectionMarkup(html, "特性");
    expect(abilities).toContain("掲載データなし");
    expect(abilities).not.toContain("0%");
    expect(abilities).not.toContain("0件");
    expect(html).not.toContain("0件");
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
    expect(tagsWithClass(html, "meta-content")).toHaveLength(1);
    expect(tagsWithClass(html, "ui-card").length).toBeGreaterThanOrEqual(1);
    const statuses = tagsWithClass(html, "ui-status");
    expect(statuses.length).toBeGreaterThanOrEqual(1);
    for (const status of statuses)
      expect(attribute(status, "data-tone")).toMatch(/\S/);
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
    const categories = tagsWithClass(html, "meta-category");
    expect(categories).toHaveLength(6);
    for (const category of categories) {
      expect(hasClass(category, "ui-card")).toBe(true);
      expect(attribute(category, "data-state")).toBe("unpublished");
    }
    const statuses = tagsWithClass(html, "ui-status");
    expect(statuses.length).toBeGreaterThanOrEqual(2);
    for (const status of statuses)
      expect(attribute(status, "data-tone")).toMatch(/\S/);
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
      if (status === "fresh") {
        expect(html).toContain(">正常<");
        expect(html).not.toContain("旧版");
      } else {
        expect(html).toContain("旧版");
        expect(html).not.toContain(">正常<");
      }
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
  it("keeps acquisition in MetaLookup and outside the presentation component", () => {
    const source = readFileSync(
      new URL("./MetaStatistics.tsx", import.meta.url),
      "utf8",
    );
    const contentStart = source.indexOf("export function MetaContent");
    const lookupStart = source.indexOf("export function MetaLookup");
    const statisticsStart = source.indexOf("export function MetaStatistics");
    expect(contentStart).toBeGreaterThanOrEqual(0);
    expect(lookupStart).toBeGreaterThan(contentStart);
    expect(statisticsStart).toBeGreaterThan(lookupStart);
    const content = source.slice(contentStart, lookupStart);
    const lookup = source.slice(lookupStart, statisticsStart);
    expect(content).not.toMatch(/\bfetch\s*\(/);
    expect(content).not.toContain("useEffect");
    expect(lookup).toMatch(/\bfetch\s*\(/);
  });
});
