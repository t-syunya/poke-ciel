import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import {
  type CollectionResource,
  collectionResourceSchema,
} from "../../../packages/domain/src/index";
import build from "../../../tests/fixtures/domain/build-v1.json";
import { CatalogChoice, catalogChoices } from "./CatalogChoice";
import {
  assertOwnStatPoints,
  type CollectionCatalog,
  CollectionFields,
  CollectionIndividualReadOnly,
  changeSpecies,
  collectionDisplayLabels,
  copyCollection,
  copyPartyMember,
  movePartySlot,
  newCollection,
  partyRulesetForInput,
  partyRulesetFromInput,
} from "./CollectionManager";
import {
  type IndividualViolationField,
  individualViolationFields,
} from "./collectionReviewModel";

const catalog: CollectionCatalog = {
  species: [
    { id: "alpha", nameJa: "試験種族", abilities: ["pressure"] },
    { id: "beta", nameJa: "試験第二", abilities: ["pressure", "roughskin"] },
  ],
  abilities: [
    { id: "pressure", nameJa: "試験特性" },
    { id: "roughskin", nameJa: "試験粗皮" },
  ],
  items: [{ id: "choiceband", nameJa: "試験道具" }],
  moves: [{ id: "tackle", nameJa: "試験技" }],
  rulesets: [{ id: "synthetic", nameJa: "試験ルール" }],
};

const moveCatalog: CollectionCatalog = {
  species: [
    { id: "alpha", nameJa: "試験甲", learnset: ["outsidemove", "tackle"] },
    { id: "beta", nameJa: "試験乙", learnset: ["outsidemove", "bodyslam"] },
    { id: "empty", nameJa: "習得技空", learnset: [] },
    { id: "missing", nameJa: "習得技欠損" },
    { id: "outside", nameJa: "候補外技", learnset: ["absentmove"] },
  ],
  abilities: [{ id: "pressure", nameJa: "試験特性" }],
  items: [],
  moves: [
    { id: "tackle", nameJa: "試験技一" },
    { id: "bodyslam", nameJa: "試験技二" },
    { id: "outsidemove", nameJa: "試験外技" },
  ],
  rulesets: [
    { id: "actual", nameJa: "対象ルール", species: ["alpha", "beta"] },
    { id: "beta-only", nameJa: "乙限定ルール", species: ["beta"] },
    { id: "no-species", nameJa: "対象なしルール" },
    {
      id: "all",
      nameJa: "全対象ルール",
      species: ["alpha", "beta", "empty", "missing", "outside"],
    },
  ],
};

const itemCatalog: CollectionCatalog = {
  species: [
    {
      id: "alpha",
      nameJa: "試験種族",
      requiredItems: ["requiredb", "requireda"],
    },
    { id: "beta", nameJa: "試験第二", requiredItems: [] },
    {
      id: "namelessform",
      nameJa: "名称欠損必須フォルム",
      requiredItems: ["nameless", "requireda"],
    },
  ],
  abilities: [],
  items: [
    { id: "requireda", nameJa: "道具甲" },
    { id: "optionalb", nameJa: "道具乙" },
    { id: "requiredb", nameJa: "道具丙" },
    { id: "optionala", nameJa: "道具丁" },
    { id: "nameless" },
  ],
  moves: [],
  rulesets: [
    {
      id: "mixed",
      nameJa: "混合ルール",
      species: ["alpha", "beta"],
      items: ["optionala", "requiredb", "optionalb", "requireda"],
    },
    {
      id: "optional-only",
      nameJa: "任意持ち物ルール",
      species: ["beta", "alpha"],
      items: ["optionala", "optionalb"],
    },
    {
      id: "required-only",
      nameJa: "必須持ち物ルール",
      species: ["alpha", "namelessform"],
      items: ["requireda"],
    },
    {
      id: "nameless-only",
      nameJa: "名称欠損必須ルール",
      species: ["namelessform"],
      items: ["nameless"],
    },
    { id: "missing-items", nameJa: "持ち物欠損ルール", species: ["alpha"] },
    {
      id: "empty-items",
      nameJa: "候補空ルール",
      species: ["beta"],
      items: [],
    },
    {
      id: "unknown-items",
      nameJa: "カタログ外ルール",
      species: ["beta"],
      items: ["futureitem"],
    },
    {
      id: "beta-only",
      nameJa: "第二限定ルール",
      species: ["beta"],
      items: ["optionala"],
    },
  ],
};

const abilityCatalog: CollectionCatalog = {
  species: [
    {
      id: "alpha",
      abilities: ["roughskin", "pressure"],
      requiredItems: ["requireda"],
    },
    { id: "beta", abilities: ["sandveil", "roughskin"] },
    { id: "namelessabilities" },
    { id: "outsidecatalog", abilities: ["unlisted"] },
  ],
  abilities: [
    { id: "overgrow", nameJa: "試験茂み" },
    { id: "pressure", nameJa: "試験特性" },
    { id: "sandveil", nameJa: "試験砂隠れ" },
    { id: "roughskin", nameJa: "試験粗皮" },
    { id: "nameless" },
  ],
  items: [
    { id: "optionala", nameJa: "道具甲" },
    { id: "requireda", nameJa: "道具乙" },
  ],
  moves: [],
  rulesets: [
    {
      id: "actual",
      species: ["alpha", "beta"],
      items: ["optionala", "requireda"],
    },
    { id: "alpha-only", species: ["alpha"], items: ["optionala", "requireda"] },
    { id: "no-species", items: [] },
    {
      id: "all",
      species: [
        "alpha",
        "beta",
        "namelessabilities",
        "outsidecatalog",
        "missing",
      ],
      items: ["optionala", "requireda"],
    },
  ],
};

type FieldElement = ReactElement<{
  children?: unknown;
  label?: string;
  entries?: { id: string; nameJa?: string }[];
  keepOrder?: boolean;
  onClick?: () => void;
  readOnly?: boolean;
  value?: string;
  onChange?: (value: string) => void;
}>;

function descendants(node: unknown): FieldElement[] {
  if (Array.isArray(node)) return node.flatMap(descendants);
  if (node && typeof node === "object" && "props" in node) {
    const element = node as FieldElement;
    return [element, ...descendants(element.props.children)];
  }
  return [];
}

function collectionFieldsTree(props: Parameters<typeof CollectionFields>[0]) {
  let tree: unknown;
  function Fields() {
    tree = CollectionFields(props);
    return null;
  }
  renderToStaticMarkup(createElement(Fields));
  return tree;
}

function speciesChange(
  value: Extract<CollectionResource, { kind: "individual" }>,
  speciesId: string,
) {
  let changed: CollectionResource | undefined;
  const tree = collectionFieldsTree({
    value,
    catalog,
    change: (next) => {
      changed = next;
    },
  });
  const choice = descendants(tree).find(
    (element) =>
      element.type === CatalogChoice &&
      element.props.label === "種族・フォルム",
  );
  if (!choice) throw new Error("Species choice not rendered");
  choice.props.onChange?.(speciesId);
  if (!changed || changed.kind !== "individual")
    throw new Error("Species change not emitted");
  return changed;
}

function fieldsView({
  catalog,
  rulesetId,
  speciesId = "alpha",
  abilityId,
  itemId,
  moves = [],
}: {
  catalog: CollectionCatalog;
  rulesetId?: string | undefined;
  speciesId?: string;
  abilityId?: string | null;
  itemId?: string | null;
  moves?: string[];
}) {
  const value = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: {
      ...build,
      speciesId,
      moves,
      ...(abilityId === undefined ? {} : { abilityId }),
      ...(itemId === undefined ? {} : { itemId }),
    },
    memo: "",
    boxId: null,
  });
  if (value.kind !== "individual") throw new Error("individual required");
  let tree: unknown;
  function Fields() {
    const rendered = CollectionFields({
      value,
      catalog,
      change: () => {},
      ...(rulesetId === undefined ? {} : { rulesetId }),
    });
    tree = rendered;
    return rendered;
  }
  const html = renderToStaticMarkup(createElement(Fields));
  const moveEntries = (slot = 1) => {
    const choice = descendants(tree).find(
      (element) =>
        element.type === CatalogChoice && element.props.label === `技${slot}`,
    );
    if (!choice) throw new Error(`技${slot} choice not rendered`);
    return choice.props.entries?.map(({ id }) => id);
  };
  const itemChoice = () => {
    const choice = descendants(tree).find(
      (element) =>
        element.type === CatalogChoice && element.props.label === "持ち物",
    );
    if (!choice) throw new Error("持ち物 choice not rendered");
    return choice;
  };
  const abilityChoice = () => {
    const choice = descendants(tree).find(
      (element) =>
        element.type === CatalogChoice && element.props.label === "特性",
    );
    if (!choice) throw new Error("特性 choice not rendered");
    return choice;
  };
  return {
    html,
    value,
    moveEntries,
    abilityEntries: () => abilityChoice().props.entries?.map(({ id }) => id),
    abilityValue: () => abilityChoice().props.value,
    abilityKeepOrder: () => abilityChoice().props.keepOrder,
    itemEntries: () => itemChoice().props.entries?.map(({ id }) => id),
    itemOptions: () => itemChoice().props.entries,
    itemValue: () => itemChoice().props.value,
    itemKeepOrder: () => itemChoice().props.keepOrder,
  };
}

it("パーティの選択枠だけを独立した個体へ差し替え、端末保存完了前には参照を変更しない", async () => {
  const party = newCollection("party", crypto.randomUUID());
  if (party.kind !== "party") throw new Error("party required");
  party.slots = [
    build.id as typeof party.id,
    null,
    build.id as typeof party.id,
    null,
    null,
    null,
  ];
  const original = structuredClone(party);
  const source = collectionResourceSchema.parse({
    kind: "individual",
    schemaVersion: 1,
    id: build.id,
    revision: 4,
    build: {
      ...build,
      revision: 4,
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    memo: "原本",
    boxId: null,
  });
  if (source.kind !== "individual") throw new Error("individual required");
  const sourceBefore = structuredClone(source);
  const id = crypto.randomUUID();
  let saved: unknown;
  const session = {
    loadCollection: async (sourceId: string) => {
      expect(sourceId).toBe(build.id);
      return { resourceId: source.id, revision: 4, payload: source };
    },
    createCollection: async (copy: unknown) => {
      expect(party).toEqual(original);
      saved = copy;
    },
  };
  await expect(
    copyPartyMember(
      {
        ...session,
        loadCollection: async () => ({
          resourceId: source.id,
          revision: 4,
          payload: {
            ...source,
            build: { ...source.build, statPoints: null },
          },
        }),
      },
      party,
      2,
      id,
    ),
  ).rejects.toThrow("配分不明");
  expect(saved).toBeUndefined();
  const result = await copyPartyMember(session, party, 2, id);
  expect(result.slots).toEqual([build.id, null, id, null, null, null]);
  expect(saved).toMatchObject({
    id,
    revision: 0,
    memo: "原本",
    build: { id, revision: 0 },
  });
  expect(party).toEqual(original);
  expect(source).toEqual(sourceBefore);
  result.slots[0] = null;
  expect(party).toEqual(original);
  for (const slot of [-1, 6, 1.5, NaN, 1])
    await expect(copyPartyMember(session, party, slot, id)).rejects.toThrow();
  for (const collision of [party.id, build.id, build.id.toUpperCase()])
    await expect(
      copyPartyMember(session, party, 0, collision),
    ).rejects.toThrow();
  await expect(
    copyPartyMember(
      {
        ...session,
        createCollection: async () => {
          throw new Error("IDB failed");
        },
      },
      party,
      0,
      id,
    ),
  ).rejects.toThrow("IDB failed");
  await expect(
    copyPartyMember(
      {
        ...session,
        loadCollection: async () => {
          throw new Error("offline");
        },
      },
      party,
      0,
      id,
    ),
  ).rejects.toThrow("offline");
  await expect(
    copyPartyMember(
      {
        ...session,
        loadCollection: async () => ({
          resourceId: party.id,
          revision: 0,
          payload: party,
        }),
      },
      party,
      0,
      id,
    ),
  ).rejects.toThrow();
  expect(party).toEqual(original);
  expect(source).toEqual(sourceBefore);
});

it("一覧表示は同種個体・同名ボックス・同名パーティ・名称欠損を内部IDなしで区別する", () => {
  const individual = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: {
      ...build,
      speciesId: "alpha",
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    memo: "",
    boxId: null,
  });
  if (individual.kind !== "individual") throw new Error("individual required");
  const duplicate = copyCollection(individual, crypto.randomUUID());
  if (duplicate.kind !== "individual") throw new Error("individual required");
  const memoed = copyCollection(individual, crypto.randomUUID());
  if (memoed.kind !== "individual") throw new Error("individual required");
  memoed.memo = "先発";
  const labels = collectionDisplayLabels(
    [{ payload: individual }, { payload: duplicate }, { payload: memoed }],
    catalog,
  );
  expect(labels).toEqual([
    "試験種族（1）",
    "試験種族（2）",
    "試験種族（メモ: 先発）",
  ]);
  expect(collectionDisplayLabels([{ payload: memoed }], catalog)).toEqual([
    "試験種族",
  ]);
  for (const { payload } of [
    { payload: individual },
    { payload: duplicate },
    { payload: memoed },
  ])
    for (const label of labels) expect(label).not.toContain(payload.id);

  const unknown = collectionDisplayLabels(
    [{ payload: individual }, { payload: duplicate }],
    undefined,
  );
  expect(unknown).toEqual(["名称不明（1）", "名称不明（2）"]);

  const namedBoxes = ["移動先B", "移動先B", "移動先B（1）"].map((name) =>
    collectionResourceSchema.parse({
      schemaVersion: 1,
      revision: 0,
      id: crypto.randomUUID(),
      kind: "box",
      name,
    }),
  );
  const blankNamedBox: CollectionResource = {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID() as CollectionResource["id"],
    kind: "box",
    name: "   ",
  };
  const boxes: CollectionResource[] = [...namedBoxes, blankNamedBox];
  const boxLabels = collectionDisplayLabels(
    boxes.map((payload) => ({ payload })),
    undefined,
  );
  expect(boxLabels).toEqual([
    "移動先B（2）",
    "移動先B（3）",
    "移動先B（1）",
    "名称不明",
  ]);
  for (const id of boxes.map(({ id }) => id))
    for (const label of boxLabels) expect(label).not.toContain(id);

  const parties = ["同名構築", "同名構築"].map((name) =>
    collectionResourceSchema.parse({
      schemaVersion: 1,
      revision: 0,
      id: crypto.randomUUID(),
      kind: "party",
      name,
      rulesetId: "synthetic",
      dataVersion: "v1",
      engineVersion: "m02-v2",
      slots: [null, null, null, null, null, null],
    }),
  );
  const unnamedParty: CollectionResource = {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID() as CollectionResource["id"],
    kind: "party",
    name: "   ",
    rulesetId: "synthetic",
    dataVersion: "v1",
    engineVersion: "m02-v2",
    slots: [null, null, null, null, null, null],
  };
  const allParties = [...parties, unnamedParty];
  const partyLabels = collectionDisplayLabels(
    allParties.map((payload) => ({ payload })),
  );
  expect(partyLabels).toEqual(["同名構築（1）", "同名構築（2）", "名称不明"]);
  for (const id of allParties.map(({ id }) => id))
    for (const label of partyLabels) expect(label).not.toContain(id);
});

it("同種個体は同じメモでも異なる日本語の構成品目で区別する", () => {
  const source = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: {
      ...build,
      speciesId: "alpha",
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    memo: "同じメモ",
    boxId: null,
  });
  if (source.kind !== "individual") throw new Error("individual required");
  const makeIndividual = (
    id: string,
    overrides: {
      natureId?: string | null;
      abilityId?: string | null;
      itemId?: string | null;
    },
  ) => {
    const value = collectionResourceSchema.parse({
      ...source,
      id,
      build: { ...source.build, id, ...overrides },
    });
    if (value.kind !== "individual") throw new Error("individual required");
    return value;
  };
  const first = makeIndividual(crypto.randomUUID(), {
    natureId: "hardy",
    abilityId: "pressure",
  });
  const second = makeIndividual(crypto.randomUUID(), {
    natureId: "adamant",
    abilityId: "roughskin",
    itemId: "choiceband",
  });

  expect(
    collectionDisplayLabels([{ payload: first }, { payload: second }], catalog),
  ).toEqual([
    "試験種族（メモ: 同じメモ / 性格: がんばりや / 特性: 試験特性 / 持ち物: 未選択）",
    "試験種族（メモ: 同じメモ / 性格: いじっぱり / 特性: 試験粗皮 / 持ち物: 試験道具）",
  ]);
});

it("端末一覧の個体詳細は候補を生成せず選択値だけを日本語表示する", () => {
  const value = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: {
      ...build,
      speciesId: "alpha",
      natureId: "hardy",
      abilityId: "pressure",
      itemId: "choiceband",
      moves: ["tackle"],
    },
    memo: "端末のメモ",
    boxId: null,
  });
  if (value.kind !== "individual") throw new Error("individual required");
  const html = renderToStaticMarkup(
    createElement(CollectionIndividualReadOnly, { value, catalog }),
  );
  for (const label of [
    "種族・フォルム",
    "性格",
    "特性",
    "持ち物",
    "技1",
    "メモ",
  ])
    expect(html).toContain(label);
  for (const text of [
    "試験種族",
    "がんばりや",
    "試験特性",
    "試験道具",
    "試験技",
    "端末のメモ",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("<option");
  expect(html).not.toContain("<button");
  expect(html).not.toContain('role="combobox"');
  for (const rawId of [value.id, "alpha", "pressure", "choiceband", "tackle"])
    expect(html).not.toContain(rawId);
});

it("新規下書きは毎回独立し、個体は種族入力まで保存できず、パーティは6空枠を持つ", () => {
  const id = crypto.randomUUID();
  const individual = newCollection("individual", id);
  expect(individual.kind).toBe("individual");
  expect(individual.id).toBe(id);
  expect(() => collectionResourceSchema.parse(individual)).toThrow();
  if (individual.kind !== "individual") throw new Error("individual required");
  expect(individual.build.id).toBe(id);
  expect(individual.build.revision).toBe(0);
  expect(individual.build.moves).toEqual([]);
  individual.build.speciesId =
    build.speciesId as typeof individual.build.speciesId;
  expect(collectionResourceSchema.parse(individual)).toEqual(individual);
  const other = newCollection("individual", crypto.randomUUID());
  expect(other).not.toEqual(individual);
  const box = newCollection("box", crypto.randomUUID());
  expect(collectionResourceSchema.parse(box).revision).toBe(0);
  const party = newCollection("party", crypto.randomUUID());
  if (party.kind !== "party") throw new Error("party required");
  expect(party.slots).toEqual(Array(6).fill(null));
  expect(() => newCollection("box", "invalid")).toThrow();
});

it("複製はIDと内外revisionを更新し、個体・メモ・参照順序を独立して保持する", () => {
  const individual = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 4,
    id: build.id,
    kind: "individual",
    build: { ...build, revision: 4 },
    memo: "原本",
    boxId: null,
  });
  const box = newCollection("box", crypto.randomUUID());
  const party = newCollection("party", crypto.randomUUID());
  if (party.kind !== "party") throw new Error("party required");
  party.slots[1] = individual.id;
  for (const resource of [individual, box, party]) {
    const before = structuredClone(resource);
    const id = crypto.randomUUID();
    const copy = copyCollection(resource, id);
    expect(copy.id).toBe(id);
    expect(copy.revision).toBe(0);
    expect(() => copyCollection(resource, resource.id.toUpperCase())).toThrow();
    if (copy.kind === "individual") {
      expect(copy.build.id).toBe(id);
      expect(copy.build.revision).toBe(0);
      copy.memo = "複製のみ変更";
      copy.build.moves.length = 0;
    } else if (copy.kind === "party") {
      expect(copy.slots).toEqual(party.slots);
      copy.slots[1] = null;
    } else copy.name = "別ボックス";
    expect(resource).toEqual(before);
  }
});

it("個体の全計算項目と4技枠を原本を変更せず表示する", () => {
  const value = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: {
      ...build,
      statPoints: { hp: 32, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    memo: "メモ",
    boxId: null,
  });
  const original = structuredClone(value);
  const html = renderToStaticMarkup(
    createElement(CollectionFields, { value, change: () => {} }),
  );
  for (const label of [
    "種族・フォルム",
    "性格",
    "特性",
    "持ち物",
    "レベル",
    "HP 配分",
    "攻撃 配分",
    "防御 配分",
    "特攻 配分",
    "特防 配分",
    "素早さ 配分",
    "技1",
    "技4",
    "メモ",
  ])
    expect(html).toContain(label);
  expect(html.match(/max="32"/g)).toHaveLength(6);
  expect(html).toContain(
    "種族・フォルム・特性・持ち物・技はカタログを取得するまで変更できず、保存済みの値と未保存の入力を保持します。新規登録で種族を選ぶにはカタログの取得が必要です。",
  );
  expect(html).toContain(
    '<label>種族・フォルム<input readOnly="" value="名称不明"/></label>',
  );
  expect(html).toContain(
    '<label>特性<input readOnly="" value="未選択"/></label>',
  );
  expect(html).toContain(
    '<label>持ち物<input readOnly="" value="未選択"/></label>',
  );
  expect(html).toContain(
    '<label>技1<input readOnly="" value="名称不明"/></label>',
  );
  expect(
    html.match(/<label>技[2-4]<input readOnly="" value="空枠"\/><\/label>/g),
  ).toHaveLength(3);
  expect(html).not.toContain('value="synthetic"');
  expect(html).toContain("合法性の保証ではありません");
  const viewOnly = renderToStaticMarkup(
    createElement(CollectionFields, {
      value,
      change: () => {},
      showInputGuide: false,
    }),
  );
  expect(viewOnly).not.toContain("カタログを取得するまで変更できず");
  expect(viewOnly).toContain("形式検査は合法性の保証ではありません。");
  expect(value).toEqual(original);
});

it("カタログ未取得時も内部IDを保持し、取得後は日本語名で表示する", () => {
  const value = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: {
      ...build,
      speciesId: "alpha",
      abilityId: "pressure",
      itemId: "choiceband",
      moves: ["tackle"],
    },
    memo: "",
    boxId: null,
  });
  const original = structuredClone(value);
  const change = vi.fn();
  const tree = collectionFieldsTree({ value, change });
  const withoutCatalog = renderToStaticMarkup(
    createElement(CollectionFields, { value, change }),
  );
  for (const label of ["種族・フォルム", "特性", "持ち物", "技1"])
    expect(withoutCatalog).toContain(
      `<label>${label}<input readOnly="" value="名称不明"/></label>`,
    );
  expect(withoutCatalog).toContain(
    '<label>技2<input readOnly="" value="空枠"/></label>',
  );
  for (const rawId of ["alpha", "pressure", "choiceband", "tackle"])
    expect(withoutCatalog).not.toContain(rawId);
  const locked = descendants(tree).filter(
    (element) =>
      element.type === "input" &&
      ["名称不明", "未選択", "空枠"].includes(String(element.props.value)),
  );
  expect(locked).toHaveLength(7);
  for (const input of locked) expect(input.props.onChange).toBeUndefined();
  expect(change).not.toHaveBeenCalled();
  expect(value).toEqual(original);

  const withCatalog = renderToStaticMarkup(
    createElement(CollectionFields, { value, catalog, change }),
  );
  expect(withCatalog).toContain(
    '<option value="alpha" selected="">試験種族</option>',
  );
  expect(withCatalog).toContain(
    '<option value="pressure" selected="">試験特性</option>',
  );
  expect(withCatalog).toContain(
    '<option value="choiceband" selected="">試験道具</option>',
  );
  expect(withCatalog).toContain(
    '<option value="tackle" selected="">試験技</option>',
  );
  expect(value).toEqual(original);
});

it("個体の違反理由を日本語で各入力の説明と近傍へ表示し、内部理由は英語のまま保持する", () => {
  const expectedFields = [
    ["speciesId", ["Species unavailable"], "種族が利用できません"],
    ["natureId", ["Nature unavailable"], "性格が利用できません"],
    ["abilityId", ["Ability unavailable"], "特性が利用できません"],
    [
      "itemId",
      ["Item unavailable", "Required form item"],
      "持ち物が利用できません / フォルムに必要な持ち物がありません",
    ],
    ["level", ["Level"], "レベルがルールの範囲外です"],
    [
      "moves",
      ["Moves unavailable", "Move combination"],
      "技が利用できません / 禁止された技の組み合わせです",
    ],
    ["statPoints", ["Stat points"], "能力配分がルールの範囲外です"],
  ] as const satisfies readonly (readonly [
    IndividualViolationField,
    readonly string[],
    string,
  ])[];
  const value = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: {
      ...build,
      speciesId: "alpha",
      natureId: "hardy",
      abilityId: "pressure",
      itemId: "choiceband",
      level: 50,
      moves: ["tackle"],
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    memo: "",
    boxId: null,
  });
  const reasons = expectedFields.flatMap(([, fieldReasons]) => fieldReasons);
  const violations = individualViolationFields("synthetic", reasons);
  expect(violations).toEqual(
    Object.fromEntries(
      expectedFields.map(([field, fieldReasons]) => [field, fieldReasons]),
    ),
  );
  const html = renderToStaticMarkup(
    createElement(CollectionFields, {
      value,
      catalog,
      change: () => {},
      violations,
    }),
  );
  const controls = [...html.matchAll(/<(?:input|select)\b[^>]*>/g)].map(
    ([control]) => control,
  );
  const controlsFor = (field: IndividualViolationField) => {
    if (field === "speciesId")
      return controls.filter((control) =>
        control.includes('aria-label="種族・フォルム"'),
      );
    if (field === "natureId")
      return controls.filter((control) =>
        control.includes('aria-label="性格"'),
      );
    if (field === "abilityId")
      return controls.filter((control) =>
        control.includes('aria-label="特性"'),
      );
    if (field === "itemId")
      return controls.filter((control) =>
        control.includes('aria-label="持ち物"'),
      );
    if (field === "moves")
      return controls.filter((control) => /aria-label="技[1-4]"/.test(control));
    if (field === "statPoints")
      return controls.filter(
        (control) =>
          control.includes('min="0"') && control.includes('max="32"'),
      );
    return controls.filter(
      (control) => control.includes('min="1"') && control.includes('max="100"'),
    );
  };
  const paragraphFor = (id: string) => {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return html.match(
      new RegExp(`<p\\b[^>]*\\bid="${escaped}"[^>]*>([^<]*)</p>`),
    )?.[1];
  };
  for (const [field, , expected] of expectedFields) {
    const fieldControls = controlsFor(field);
    expect(fieldControls, field).not.toHaveLength(0);
    for (const control of fieldControls) {
      expect(control, field).toContain('aria-invalid="true"');
      const descriptionIds = control
        .match(/\baria-describedby="([^"]+)"/)?.[1]
        ?.split(/\s+/);
      expect(descriptionIds, field).toBeDefined();
      const description = (descriptionIds ?? [])
        .map(paragraphFor)
        .filter((text): text is string => text !== undefined)
        .join(" ");
      expect(description, field).toBe(expected);
    }
  }

  const unknownHtml = renderToStaticMarkup(
    createElement(CollectionFields, {
      value,
      catalog,
      change: () => {},
      violations: { level: ["Future check"] },
    }),
  );
  expect(unknownHtml).toContain("確認が必要な条件");
  expect(unknownHtml).not.toContain("Future check");
  expect(unknownHtml).toContain('aria-invalid="true"');
});

it("新規個体は未所属で、保存済み個体の所属IDを表示・変更しない", () => {
  const boxId = crypto.randomUUID();
  const draft = newCollection("individual", crypto.randomUUID());
  if (draft.kind !== "individual") throw new Error("individual required");
  expect(draft.boxId).toBeNull();
  const saved = collectionResourceSchema.parse({
    ...draft,
    revision: 3,
    build: { ...draft.build, revision: 3, speciesId: build.speciesId },
    boxId,
  });
  const original = structuredClone(saved);
  const html = renderToStaticMarkup(
    createElement(CollectionFields, {
      value: saved,
      change: () => {
        throw new Error("Must not change on render");
      },
    }),
  );
  expect(html).not.toContain("所属");
  expect(html).not.toContain(boxId);
  expect(saved).toEqual(original);
});

it("編集中の不完全なルールも保持して空枠込みで配置を移動し、範囲外を拒否する", () => {
  const value = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "party",
    name: "構築",
    rulesetId: "single",
    dataVersion: "v1",
    engineVersion: "v1",
    slots: [build.id, null, null, null, null, null],
  });
  if (value.kind !== "party") throw new Error("party required");
  const draft = { ...value, rulesetId: "" };
  const moved = movePartySlot(draft, 0, 5);
  expect(moved.slots).toEqual([null, null, null, null, null, build.id]);
  expect(moved.rulesetId).toBe("");
  expect(value.slots[0]).toBe(build.id);
  expect(movePartySlot(moved, 5, 0).slots).toEqual(value.slots);
  for (const position of [-1, 6, 1.5, NaN])
    expect(() => movePartySlot(draft, 0, position)).toThrow(RangeError);
});

it("ボックス名をエスケープし、元データを変更せず表示する", () => {
  const value = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "box",
    name: '<Box>"',
  });
  const original = structuredClone(value);
  const html = renderToStaticMarkup(
    createElement(CollectionFields, { value, change: () => {} }),
  );
  expect(html).toContain("名前");
  expect(html).toContain("&lt;Box&gt;&quot;");
  expect(html).toContain('maxLength="100"');
  expect(value).toEqual(original);
});

it("パーティの空枠も含めた順序と版を表示する", () => {
  const individualId = crypto.randomUUID();
  const value = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "party",
    name: "構築",
    rulesetId: "synthetic-single",
    dataVersion: "synthetic-v1",
    engineVersion: "m02-v2",
    slots: [null, individualId, null, null, null, null],
  });
  const html = renderToStaticMarkup(
    createElement(CollectionFields, { value, change: () => {} }),
  );
  expect(html.match(/個体ID/g)).toHaveLength(6);
  expect(html.indexOf('value=""')).toBeLessThan(html.indexOf(individualId));
  expect(html).toContain("名称不明");
  expect(html).toContain("synthetic-v1");
});

it("登録編集に日本語の種族・特性・道具・4技検索を表示し未知IDと原本を保持する", () => {
  const value = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build,
    memo: "",
    boxId: null,
  });
  const original = structuredClone(value);
  const catalog = {
    species: [{ id: "synthetic" }, { id: "alpha", nameJa: "試験種族" }],
    abilities: [{ id: "pressure", nameJa: "試験特性" }],
    items: [{ id: "choiceband", nameJa: "試験道具" }],
    moves: [{ id: "tackle", nameJa: "試験技" }],
    rulesets: [{ id: "synthetic", nameJa: "試験ルール" }],
  };
  const html = renderToStaticMarkup(
    createElement(CollectionFields, {
      value,
      catalog,
      change: () => {
        throw new Error("Must not change on render");
      },
    }),
  );
  for (const label of [
    "種族・フォルムを検索",
    "特性を検索",
    "持ち物を検索",
    "技1を検索",
    "技4を検索",
    "試験種族",
    "試験技",
    "名称不明",
  ])
    expect(html).toContain(label);
  const speciesSearch = renderToStaticMarkup(
    createElement(CollectionFields, {
      value,
      catalog,
      speciesSearchOnly: true,
      change: () => {},
    }),
  );
  expect(speciesSearch).toMatch(
    /<button[^>]*role="option"[^>]*>名称不明<\/button>/,
  );
  expect(speciesSearch).not.toMatch(
    /<button[^>]*role="option"[^>]*>synthetic<\/button>/,
  );
  expect(html).not.toContain("不明・選択対象外");
  expect(value).toEqual(original);
});

it("種族外の既知特性も通常候補として表示し、名称欠損と未知IDは名称不明のまま保持する", () => {
  const catalog: CollectionCatalog = {
    species: [{ id: "synthetic", abilities: ["roughskin"] }],
    abilities: [
      { id: "roughskin", nameJa: "試験粗皮" },
      { id: "pressure", nameJa: "試験特性" },
      { id: "nameless" },
      { id: "blank", nameJa: "   " },
    ],
    items: [],
    moves: [],
    rulesets: [],
  };
  const make = (abilityId: string) =>
    collectionResourceSchema.parse({
      schemaVersion: 1,
      revision: 0,
      id: build.id,
      kind: "individual",
      build: { ...build, abilityId },
      memo: "",
      boxId: null,
    });
  const outside = renderToStaticMarkup(
    createElement(CollectionFields, {
      value: make("pressure"),
      catalog,
      change: () => {},
    }),
  );
  expect(outside).toContain('value="pressure" selected=""');
  expect(outside).toContain(">試験特性</option>");
  expect(outside).not.toContain("選択対象外");
  expect(outside).not.toContain("不明・選択対象外");
  for (const abilityId of ["nameless", "blank"]) {
    const missingName = renderToStaticMarkup(
      createElement(CollectionFields, {
        value: make(abilityId),
        catalog,
        change: () => {},
      }),
    );
    expect(missingName).toContain(`value="${abilityId}" selected=""`);
    expect(missingName).toContain(">名称不明</option>");
    expect(missingName).not.toContain("選択対象外");
  }
  const unknown = renderToStaticMarkup(
    createElement(CollectionFields, {
      value: make("futureability"),
      catalog,
      change: () => {},
    }),
  );
  expect(unknown).toContain('value="futureability" selected=""');
  expect(unknown).toContain("名称不明");
  expect(unknown).not.toContain("名称不明（選択対象外）");
  expect(unknown).not.toContain("futureability（選択対象外）");
  expect(unknown).not.toContain("不明・選択対象外");
});

it("種族の特性を先頭に並べ、特性・持ち物・技の全候補を残す", () => {
  const catalog: CollectionCatalog = {
    abilities: [
      { id: "roughskin", nameJa: "試験粗皮" },
      { id: "pressure", nameJa: "試験特性" },
      { id: "sandveil", nameJa: "試験砂隠れ" },
    ],
    items: [
      { id: "choiceband", nameJa: "試験道具" },
      { id: "leftovers", nameJa: "試験残飯" },
    ],
    moves: [
      { id: "tackle", nameJa: "試験技一" },
      { id: "bodyslam", nameJa: "試験技二" },
    ],
    rulesets: [],
    species: [
      { id: "alpha", nameJa: "試験甲", abilities: ["sandveil", "roughskin"] },
    ],
  };
  const value = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: { ...build, speciesId: "alpha", abilityId: "pressure" },
    memo: "",
    boxId: null,
  });
  if (value.kind !== "individual") throw new Error("individual required");
  let tree: unknown;
  function Fields() {
    tree = CollectionFields({ value, catalog, change: () => {} });
    return null;
  }
  renderToStaticMarkup(createElement(Fields));
  const choice = (label: string) => {
    const found = descendants(tree).find(
      (element) =>
        element.type === CatalogChoice && element.props.label === label,
    );
    if (!found) throw new Error(`${label} choice not rendered`);
    return found;
  };
  expect(choice("特性").props.entries?.map(({ id }) => id)).toEqual([
    "roughskin",
    "sandveil",
    "pressure",
  ]);
  expect(choice("持ち物").props.entries?.map(({ id }) => id)).toEqual([
    "choiceband",
    "leftovers",
  ]);
  for (const slot of [1, 2, 3, 4])
    expect(choice(`技${slot}`).props.entries?.map(({ id }) => id)).toEqual([
      "tackle",
      "bodyslam",
    ]);
  const emptyAbilities = renderToStaticMarkup(
    createElement(CollectionFields, {
      value,
      catalog: { ...catalog, abilities: [] },
      change: () => {},
    }),
  );
  expect(emptyAbilities).toContain("特性候補はありません。");
});

it("指定ルールでは対象種族の特性をカタログ順に絞り、未指定では全候補に戻す", () => {
  for (const rulesetId of [undefined, "", "未選択"]) {
    const view = fieldsView({
      catalog: abilityCatalog,
      rulesetId,
      speciesId: "alpha",
    });
    expect(view.abilityEntries()).toEqual([
      "pressure",
      "roughskin",
      "overgrow",
      "sandveil",
      "nameless",
    ]);
  }
  const alpha = fieldsView({
    catalog: abilityCatalog,
    rulesetId: "actual",
    speciesId: "alpha",
  });
  expect(alpha.abilityEntries()).toEqual(["pressure", "roughskin"]);
  expect(alpha.abilityKeepOrder()).toBe(true);
  expect(
    fieldsView({
      catalog: abilityCatalog,
      rulesetId: "actual",
      speciesId: "beta",
    }).abilityEntries(),
  ).toEqual(["sandveil", "roughskin"]);
});

it("種族・ルール切替では特性と持ち物の無効値を保持し、未指定復帰で全候補に戻す", () => {
  const unspecified = fieldsView({
    catalog: abilityCatalog,
    speciesId: "alpha",
    abilityId: "pressure",
    itemId: "optionala",
  });
  const scoped = fieldsView({
    catalog: abilityCatalog,
    rulesetId: "actual",
    speciesId: "alpha",
    abilityId: unspecified.value.build.abilityId,
    itemId: unspecified.value.build.itemId,
  });
  expect(scoped.abilityEntries()).toEqual(["pressure", "roughskin"]);
  expect(scoped.itemEntries()).toEqual(["requireda"]);
  expect(scoped.html).toContain(
    '<option value="optionala" selected="">道具甲（選択対象外）</option>',
  );

  const switched = changeSpecies(scoped.value, "beta");
  expect(switched.build).toMatchObject({
    speciesId: "beta",
    abilityId: "pressure",
    itemId: "optionala",
  });
  const beta = fieldsView({
    catalog: abilityCatalog,
    rulesetId: "actual",
    speciesId: switched.build.speciesId,
    abilityId: switched.build.abilityId,
    itemId: switched.build.itemId,
  });
  expect(beta.abilityEntries()).toEqual(["sandveil", "roughskin"]);
  expect(beta.itemEntries()).toEqual(["optionala", "requireda"]);
  expect(beta.html).toContain(
    '<option value="pressure" selected="">試験特性（選択対象外）</option>',
  );
  expect(beta.html).toContain(
    '<option value="optionala" selected="">道具甲</option>',
  );

  const excluded = fieldsView({
    catalog: abilityCatalog,
    rulesetId: "alpha-only",
    speciesId: switched.build.speciesId,
    abilityId: switched.build.abilityId,
    itemId: switched.build.itemId,
  });
  expect(excluded.abilityEntries()).toEqual([]);
  expect(excluded.itemEntries()).toEqual([]);
  expect(excluded.html).toContain(
    '<option value="pressure" selected="">試験特性（選択対象外）</option>',
  );
  expect(excluded.html).toContain(
    '<option value="optionala" selected="">道具甲（選択対象外）</option>',
  );

  const restored = fieldsView({
    catalog: abilityCatalog,
    rulesetId: "",
    speciesId: switched.build.speciesId,
    abilityId: switched.build.abilityId,
    itemId: switched.build.itemId,
  });
  expect(restored.abilityEntries()).toEqual([
    "sandveil",
    "roughskin",
    "overgrow",
    "pressure",
    "nameless",
  ]);
  expect(restored.itemEntries()).toEqual(["optionala", "requireda"]);
  expect(restored.html).toContain(
    '<option value="pressure" selected="">試験特性</option>',
  );
  expect(restored.html).toContain(
    '<option value="optionala" selected="">道具甲</option>',
  );
});

it("指定ルールで特性候補を作れない場合は全件に戻さず理由を示し選択済みIDを保持する", () => {
  const cases = [
    [
      "特性データなし",
      "namelessabilities",
      "all",
      "選択した種族・フォルムには特性データがありません。特性候補は表示できません。",
    ],
    [
      "種族データなし",
      "missing",
      "all",
      "選択した種族・フォルムのデータがありません。特性候補は表示できません。",
    ],
    [
      "不明ルール",
      "alpha",
      "unknown",
      "指定ルールのデータがありません。特性候補は表示できません。",
    ],
    [
      "対象外種族",
      "beta",
      "alpha-only",
      "選択した種族・フォルムは指定ルールの対象外です。特性候補は表示できません。",
    ],
    [
      "対象種族なし",
      "alpha",
      "no-species",
      "選択した種族・フォルムは指定ルールの対象外です。特性候補は表示できません。",
    ],
    [
      "候補0件",
      "outsidecatalog",
      "all",
      "指定ルールで絞り込んだ特性候補がありません。特性候補は表示できません。",
    ],
  ] as const;
  for (const [name, speciesId, rulesetId, reason] of cases) {
    const view = fieldsView({
      catalog: abilityCatalog,
      rulesetId,
      speciesId,
      abilityId: "pressure",
    });
    expect(view.abilityEntries(), name).toEqual([]);
    expect(view.abilityValue(), name).toBe("pressure");
    expect(view.value.build.abilityId, name).toBe("pressure");
    expect(view.html, name).toContain(
      '<option value="pressure" selected="">試験特性（選択対象外）</option>',
    );
    expect(view.html, name).toContain(reason);
  }
});

it("候補外の名称欠損・未知の特性は名称不明とし選択対象外を付けない", () => {
  for (const abilityId of ["nameless", "futureability"]) {
    const view = fieldsView({
      catalog: abilityCatalog,
      rulesetId: "actual",
      speciesId: "alpha",
      abilityId,
    });
    expect(view.abilityValue(), abilityId).toBe(abilityId);
    expect(view.value.build.abilityId, abilityId).toBe(abilityId);
    expect(view.html, abilityId).toContain(
      `<option value="${abilityId}" selected="">名称不明</option>`,
    );
    expect(view.html, abilityId).not.toContain("名称不明（選択対象外）");
  }
});

it("未指定ルールではフォーム必須持ち物を注記せず持ち物全件をカタログ順で候補にする", () => {
  for (const rulesetId of [undefined, "", "未選択"]) {
    const view = fieldsView({
      catalog: itemCatalog,
      rulesetId,
      speciesId: "alpha",
      itemId: "requireda",
    });
    expect(view.itemEntries()).toEqual([
      "requireda",
      "optionalb",
      "requiredb",
      "optionala",
      "nameless",
    ]);
    expect(view.itemValue()).toBe("requireda");
    expect(view.html).toContain(
      '<option value="requireda" selected="">道具甲</option>',
    );
    expect(view.html).not.toContain("道具甲（必須）");
  }
});

it("指定ルールでは対象フォルムの必須持ち物とルール許可の交差をカタログ順に絞り必須を付ける", () => {
  const required = fieldsView({
    catalog: itemCatalog,
    rulesetId: "mixed",
    speciesId: "alpha",
    itemId: "requiredb",
  });
  expect(required.itemEntries()).toEqual(["requireda", "requiredb"]);
  expect(required.itemOptions()).toEqual([
    { id: "requireda", nameJa: "道具甲（必須）" },
    { id: "requiredb", nameJa: "道具丙（必須）" },
  ]);
  expect(required.itemKeepOrder()).toBe(true);
  expect(
    catalogChoices(
      required.itemOptions() ?? [],
      "道具",
      required.itemKeepOrder(),
    ).map(({ id }) => id),
  ).toEqual(["requireda", "requiredb"]);
  expect(required.itemValue()).toBe("requiredb");
  expect(required.html).toContain(
    '<option value="requiredb" selected="">道具丙（必須）</option>',
  );

  const optional = fieldsView({
    catalog: itemCatalog,
    rulesetId: "optional-only",
    speciesId: "beta",
  });
  expect(optional.itemEntries()).toEqual(["optionalb", "optionala"]);
  expect(optional.itemOptions()).toEqual([
    { id: "optionalb", nameJa: "道具乙" },
    { id: "optionala", nameJa: "道具丁" },
  ]);

  const namelessRequired = fieldsView({
    catalog: itemCatalog,
    rulesetId: "nameless-only",
    speciesId: "namelessform",
    itemId: "nameless",
  });
  expect(namelessRequired.itemEntries()).toEqual(["nameless"]);
  expect(namelessRequired.itemOptions()).toEqual([
    { id: "nameless", nameJa: "名称不明" },
  ]);
  expect(namelessRequired.html).toContain(
    '<option value="nameless" selected="">名称不明</option>',
  );
  expect(namelessRequired.html).not.toContain("名称不明（必須）");
});

it("候補外の選択済み持ち物は既知名と必須状態を保ち名称欠損と未知IDだけ名称不明にする", () => {
  const knownOptional = fieldsView({
    catalog: itemCatalog,
    rulesetId: "required-only",
    speciesId: "alpha",
    itemId: "optionalb",
  });
  expect(knownOptional.itemEntries()).toEqual(["requireda"]);
  expect(knownOptional.html).toContain(
    '<option value="optionalb" selected="">道具乙（選択対象外）</option>',
  );

  const knownRequired = fieldsView({
    catalog: itemCatalog,
    rulesetId: "required-only",
    speciesId: "alpha",
    itemId: "requiredb",
  });
  expect(knownRequired.itemEntries()).toEqual(["requireda"]);
  expect(knownRequired.html).toContain(
    '<option value="requiredb" selected="">道具丙（必須・選択対象外）</option>',
  );

  const namelessRequired = fieldsView({
    catalog: itemCatalog,
    rulesetId: "required-only",
    speciesId: "namelessform",
    itemId: "nameless",
  });
  expect(namelessRequired.itemEntries()).toEqual(["requireda"]);
  expect(namelessRequired.html).toContain(
    '<option value="nameless" selected="">名称不明</option>',
  );
  expect(namelessRequired.html).not.toContain("名称不明（");

  const unknown = fieldsView({
    catalog: itemCatalog,
    rulesetId: "required-only",
    speciesId: "alpha",
    itemId: "futureitem",
  });
  expect(unknown.itemEntries()).toEqual(["requireda"]);
  expect(unknown.html).toContain(
    '<option value="futureitem" selected="">名称不明</option>',
  );
  expect(unknown.html).not.toContain("名称不明（");
});

it("指定ルールが不明または対象外でも既知の必須持ち物を「必須・選択対象外」と表示する", () => {
  for (const rulesetId of ["unknown", "beta-only"]) {
    const view = fieldsView({
      catalog: itemCatalog,
      rulesetId,
      speciesId: "alpha",
      itemId: "requiredb",
    });
    expect(view.itemEntries(), rulesetId).toEqual([]);
    expect(view.itemValue(), rulesetId).toBe("requiredb");
    expect(view.html, rulesetId).toContain(
      '<option value="requiredb" selected="">道具丙（必須・選択対象外）</option>',
    );
  }
});

it("指定ルールで持ち物候補を作れない場合は全件に戻さず理由を示し選択済みIDを保持する", () => {
  const cases = [
    [
      "指定ルールのデータなし",
      "alpha",
      "unknown",
      /指定ルールのデータがありません/,
    ],
    ["対象外フォルム", "alpha", "beta-only", /対象外/],
    ["rule.items欠損", "alpha", "missing-items", /持ち物データがありません/],
    [
      "候補0件（空）",
      "beta",
      "empty-items",
      /絞り込んだ持ち物候補がありません/,
    ],
    [
      "候補0件（カタログ外）",
      "beta",
      "unknown-items",
      /絞り込んだ持ち物候補がありません/,
    ],
    ["必須交差0件", "alpha", "optional-only", /必須持ち物がありません/],
  ] as const;
  for (const [name, speciesId, rulesetId, reason] of cases) {
    const view = fieldsView({
      catalog: itemCatalog,
      rulesetId,
      speciesId,
      itemId: "optionala",
    });
    expect(view.itemEntries(), name).toEqual([]);
    expect(view.itemValue(), name).toBe("optionala");
    expect(view.html, name).toContain(
      '<option value="optionala" selected="">道具丁（選択対象外）</option>',
    );
    expect(view.html, name).toMatch(reason);
  }
});

it("種族・フォルムまたは検査ルールを変更すると持ち物候補を更新し選択済みIDを自動置換しない", () => {
  const alpha = fieldsView({
    catalog: itemCatalog,
    rulesetId: "mixed",
    speciesId: "alpha",
    itemId: "requiredb",
  });
  expect(alpha.itemEntries()).toEqual(["requireda", "requiredb"]);
  expect(alpha.itemValue()).toBe("requiredb");

  const switched = changeSpecies(alpha.value, "beta");
  expect(switched.build).toMatchObject({
    speciesId: "beta",
    itemId: "requiredb",
  });
  const beta = fieldsView({
    catalog: itemCatalog,
    rulesetId: "mixed",
    speciesId: switched.build.speciesId,
    itemId: switched.build.itemId,
  });
  expect(beta.itemEntries()).toEqual([
    "requireda",
    "optionalb",
    "requiredb",
    "optionala",
  ]);
  expect(beta.itemValue()).toBe("requiredb");
  expect(beta.html).toContain(
    '<option value="requiredb" selected="">道具丙</option>',
  );

  const ruleChanged = fieldsView({
    catalog: itemCatalog,
    rulesetId: "optional-only",
    speciesId: beta.value.build.speciesId,
    itemId: beta.value.build.itemId,
  });
  expect(ruleChanged.itemEntries()).toEqual(["optionalb", "optionala"]);
  expect(ruleChanged.itemValue()).toBe("requiredb");
  expect(ruleChanged.value.build.itemId).toBe("requiredb");
  expect(ruleChanged.html).toContain(
    '<option value="requiredb" selected="">道具丙（選択対象外）</option>',
  );
});

it("未指定ルールでは技候補を全件表示し、指定ルールでは習得技をカタログ順に絞る", () => {
  for (const rulesetId of [undefined, "", "未選択"]) {
    const view = fieldsView({
      catalog: moveCatalog,
      rulesetId,
      moves: ["outsidemove"],
    });
    expect(view.moveEntries()).toEqual(["tackle", "bodyslam", "outsidemove"]);
    expect(view.html).toContain('<option value="outsidemove" selected="">');
    expect(view.html).toContain(
      '<option value="outsidemove" selected="">試験外技</option>',
    );
  }
  const filtered = fieldsView({
    catalog: moveCatalog,
    rulesetId: "actual",
    speciesId: "alpha",
    moves: ["bodyslam"],
  });
  expect(filtered.moveEntries()).toEqual(["tackle", "outsidemove"]);
  expect(filtered.html).toContain('value="bodyslam" selected=""');
  expect(filtered.html).toContain(
    '<option value="bodyslam" selected="">試験技二（選択対象外）</option>',
  );
});

it("候補外でも既知技の名称を残し、未知IDと名称欠損だけ名称不明と表示する", () => {
  const unknown = fieldsView({
    catalog: moveCatalog,
    rulesetId: "actual",
    speciesId: "alpha",
    moves: ["futuremove"],
  });
  expect(unknown.html).toContain(
    '<option value="futuremove" selected="">名称不明</option>',
  );
  expect(unknown.html).not.toContain("futuremove（選択対象外）");

  const nameless = fieldsView({
    catalog: {
      ...moveCatalog,
      moves: [...moveCatalog.moves, { id: "nameless" }],
    },
    rulesetId: "actual",
    speciesId: "alpha",
    moves: ["nameless"],
  });
  expect(nameless.html).toContain(
    '<option value="nameless" selected="">名称不明</option>',
  );
  expect(nameless.html).not.toContain("名称不明（選択対象外）");
});

it("指定ルールで習得技を絞れない場合は全技へ戻さず理由を表示し選択済みの技を保持する", () => {
  const cases = [
    ["指定ルールのデータなし", "alpha", "unknown", /ルール/],
    ["対象外フォルム", "alpha", "beta-only", /対象外/],
    ["ルールに対象フォルムなし", "alpha", "no-species", /対象/],
    ["習得技なし", "missing", "all", /習得技/],
    ["習得技が空", "empty", "all", /習得技/],
    ["技候補なし", "outside", "all", /(習得技|候補|指定ルール|選択できる技)/],
  ] as const;
  for (const [name, speciesId, rulesetId, reason] of cases) {
    const view = fieldsView({
      catalog: moveCatalog,
      speciesId,
      rulesetId,
      moves: ["outsidemove"],
    });
    expect(view.moveEntries(), name).toEqual([]);
    expect(
      view.html.replace(
        "日本語の候補から選択してください。形式検査は合法性の保証ではありません。",
        "",
      ),
      name,
    ).toMatch(reason);
    expect(view.html, name).toContain(
      '<option value="outsidemove" selected="">',
    );
  }
});

it("種族・フォルムまたは検査ルールを変更すると技候補を更新する", () => {
  const entries = (speciesId: string, rulesetId: string) =>
    fieldsView({ catalog: moveCatalog, speciesId, rulesetId }).moveEntries();
  expect(entries("alpha", "beta-only")).toEqual([]);
  expect(entries("alpha", "actual")).toEqual(["tackle", "outsidemove"]);
  expect(entries("beta", "actual")).toEqual(["bodyslam", "outsidemove"]);
  expect(entries("beta", "")).toEqual(["tackle", "bodyslam", "outsidemove"]);
});

it("種族を変更しても、特性がカタログに既知か未知かにかかわらず解除しない", () => {
  const make = (abilityId: string | null) => {
    const value = collectionResourceSchema.parse({
      schemaVersion: 1,
      revision: 2,
      id: build.id,
      kind: "individual",
      build: { ...build, revision: 2, speciesId: "alpha", abilityId },
      memo: "原本",
      boxId: null,
    });
    if (value.kind !== "individual") throw new Error("individual required");
    return value;
  };
  const retained = make("pressure");
  const original = structuredClone(retained);
  expect(changeSpecies(retained, "beta")).toEqual({
    ...retained,
    build: { ...retained.build, speciesId: "beta" },
  });
  expect(changeSpecies(make("roughskin"), "gamma").build.abilityId).toBe(
    "roughskin",
  );
  const unknown = make("futureability");
  expect(changeSpecies(unknown, "alpha")).toBe(unknown);
  expect(changeSpecies(unknown, "beta").build.abilityId).toBe("futureability");
  expect(changeSpecies(make(null), "alpha").build).toMatchObject({
    speciesId: "alpha",
    abilityId: null,
  });
  expect(changeSpecies(retained, "").build).toMatchObject({
    speciesId: "",
    abilityId: "pressure",
  });
  expect(changeSpecies(retained, "empty").build.abilityId).toBe("pressure");
  expect(retained).toEqual(original);
});

it("種族を選択解除・変更または複製しても特性を保持する", () => {
  const retained = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 2,
    id: build.id,
    kind: "individual",
    build: { ...build, revision: 2, speciesId: "alpha", abilityId: "pressure" },
    memo: "原本",
    boxId: null,
  });
  if (retained.kind !== "individual") throw new Error("individual required");
  const copied = copyCollection(retained, crypto.randomUUID());
  if (copied.kind !== "individual") throw new Error("individual required");
  for (const value of [retained, copied])
    expect(speciesChange(value, "").build).toMatchObject({
      speciesId: "",
      abilityId: "pressure",
    });
  expect(speciesChange(retained, "beta").build).toMatchObject({
    speciesId: "beta",
    abilityId: "pressure",
  });
});

it("パーティのルール候補は日本語名・名称欠損の番号・未知値を区別し、保存IDと元データを保持する", () => {
  const partyCatalog: CollectionCatalog = {
    ...catalog,
    rulesets: [
      { id: "synthetic", nameJa: "試験ルール" },
      { id: "nameless" },
      { id: "blank", nameJa: "   " },
    ],
  };
  const value = (rulesetId: string) =>
    collectionResourceSchema.parse({
      schemaVersion: 1,
      revision: 0,
      id: crypto.randomUUID(),
      kind: "party",
      name: "構築",
      rulesetId,
      dataVersion: "v1",
      engineVersion: "m02-v2",
      slots: [null, null, null, null, null, null],
    });
  const render = (resource: CollectionResource) =>
    createElement(CollectionFields, {
      value: resource,
      change: () => {},
      catalog: partyCatalog,
    });
  expect(renderToStaticMarkup(render(value("synthetic")))).toContain(
    '<option value="synthetic" selected="">試験ルール</option>',
  );
  const named = renderToStaticMarkup(render(value("synthetic")));
  expect(named).toContain("ルール: 試験ルール / データ版: v1");

  const nameless = renderToStaticMarkup(render(value("nameless")));
  expect(nameless).toContain("ルール: 名称不明（2） / データ版: v1");
  expect(nameless).toContain(
    '<option value="nameless" selected="">名称不明（2）</option>',
  );
  expect(nameless).toContain('<option value="blank">名称不明（3）</option>');

  const unknownValue = value("unknown");
  const original = structuredClone(unknownValue);
  const unknown = renderToStaticMarkup(render(unknownValue));
  expect(unknown).toContain("ルール: 名称不明（選択対象外） / データ版: v1");
  expect(unknown).toContain(
    '<option value="unknown" selected="">名称不明（選択対象外）</option>',
  );
  expect(unknown).toContain('<option value="nameless">名称不明（2）</option>');
  expect(unknown).toContain('<option value="blank">名称不明（3）</option>');
  expect(unknownValue).toEqual(original);
  const withoutCatalog = renderToStaticMarkup(
    createElement(CollectionFields, {
      value: unknownValue,
      change: () => {},
    }),
  );
  expect(withoutCatalog).toContain(
    '<label>ルール<input readOnly="" value="名称不明"/></label>',
  );
  expect(withoutCatalog).not.toContain("unknown");
});

it("パーティの未選択ルールを空の入力と保存用の値で往復し、元データを変更しない", () => {
  expect(partyRulesetForInput("未選択")).toBe("");
  expect(partyRulesetForInput("synthetic")).toBe("synthetic");
  expect(partyRulesetFromInput("")).toBe("未選択");
  expect(partyRulesetFromInput("synthetic")).toBe("synthetic");
  const value = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "party",
    name: "構築",
    rulesetId: partyRulesetFromInput(""),
    dataVersion: "v1",
    engineVersion: "m02-v2",
    slots: [null, null, null, null, null, null],
  });
  const original = structuredClone(value);
  const html = renderToStaticMarkup(
    createElement(CollectionFields, {
      value,
      change: () => {},
      catalog: {
        species: [],
        abilities: [],
        items: [],
        moves: [],
        rulesets: [{ id: "synthetic", nameJa: "試験ルール" }],
      },
    }),
  );
  expect(html).toContain('<option value="" selected="">未選択</option>');
  expect(html).not.toContain("不明・選択対象外: 未選択");
  expect(value).toEqual(original);
});

it("自分の個体は全能力0で新規保存でき、既存の不明配分は確定まで保存を拒否する", () => {
  const value = newCollection("individual", crypto.randomUUID());
  if (value.kind !== "individual") throw new Error("individual required");
  expect(value.build.statPoints).toEqual({
    hp: 0,
    atk: 0,
    def: 0,
    spa: 0,
    spd: 0,
    spe: 0,
  });
  expect(() => assertOwnStatPoints(value)).not.toThrow();
  value.build.statPoints = null;
  const original = structuredClone(value);
  const html = renderToStaticMarkup(
    createElement(CollectionFields, { value, change: () => {} }),
  );
  expect(html).toContain("既存の努力値配分は不明");
  expect(html).toContain("全能力0で配分を確定");
  expect(html).not.toContain('type="checkbox"');
  expect(() => assertOwnStatPoints(value)).toThrow("配分不明");
  expect(value).toEqual(original);
  expect(() =>
    assertOwnStatPoints(newCollection("party", crypto.randomUUID())),
  ).not.toThrow();
});

it("種族が未確定の間は種族検索だけを表示し、確定後は選択名と詳細を表示する", () => {
  const draft = newCollection("individual", crypto.randomUUID());
  if (draft.kind !== "individual") throw new Error("individual required");
  const searchHtml = renderToStaticMarkup(
    createElement(CollectionFields, {
      value: draft,
      catalog,
      speciesSearchOnly: true,
      change: () => {},
    }),
  );
  expect(searchHtml).toContain("種族・フォルムを検索");
  expect(searchHtml).not.toContain("<select");
  for (const label of [
    "性格を検索",
    "特性を検索",
    "持ち物を検索",
    "レベル",
    "HP 配分",
    "技1を検索",
    "メモ",
    "合法性の保証ではありません",
  ])
    expect(searchHtml).not.toContain(label);

  const selected = changeSpecies(draft, "alpha");
  const detailHtml = renderToStaticMarkup(
    createElement(CollectionFields, {
      value: selected,
      catalog,
      change: () => {},
    }),
  );
  for (const label of [
    "試験種族",
    "性格を検索",
    "特性を検索",
    "持ち物を検索",
    "レベル",
    "HP 配分",
    "技1を検索",
    "メモ",
  ])
    expect(detailHtml).toContain(label);
});

it("個体のルール欄は登録用の変更処理がある場合だけ日本語のカタログ選択になる", () => {
  const draft = newCollection("individual", crypto.randomUUID());
  const without = renderToStaticMarkup(
    createElement(CollectionFields, { value: draft, change: () => {} }),
  );
  expect(without).not.toContain("ルールを検索");
  const changed: string[] = [];
  const tree = collectionFieldsTree({
    value: draft,
    catalog,
    change: () => {},
    rulesetId: "synthetic",
    onRulesetIdChange: (rulesetId) => changed.push(rulesetId),
  });
  const ruleChoice = descendants(tree).find(
    (element) =>
      element.type === CatalogChoice && element.props.label === "ルール",
  );
  expect(ruleChoice).toBeDefined();
  ruleChoice?.props.onChange?.("beta");
  expect(changed).toEqual(["beta"]);
  const withRule = renderToStaticMarkup(tree as ReactElement);
  expect(withRule).toContain("ルールを検索");
  expect(withRule).toContain('<option value="">未選択</option>');
  expect(withRule).toContain(
    '<option value="synthetic" selected="">試験ルール</option>',
  );

  const emptyRule = renderToStaticMarkup(
    createElement(CollectionFields, {
      value: draft,
      catalog,
      change: () => {},
      rulesetId: "未選択",
      onRulesetIdChange: () => {},
    }),
  );
  expect(emptyRule).toContain('<option value="" selected="">未選択</option>');

  const unknownRule = renderToStaticMarkup(
    createElement(CollectionFields, {
      value: draft,
      catalog,
      change: () => {},
      rulesetId: "futurerule",
      onRulesetIdChange: () => {},
    }),
  );
  expect(unknownRule).toContain(
    '<option value="futurerule" selected="">名称不明（選択対象外）</option>',
  );
});

it("CollectionReview は合法性の表示だけを日本語化し、内部レポートと開始時コピーを保持する", async () => {
  const party = collectionResourceSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "party",
    name: "構築",
    rulesetId: "synthetic",
    dataVersion: "v1",
    engineVersion: "m02-v2",
    slots: [null, null, null, null, null, null],
  });
  if (party.kind !== "party") throw new Error("party required");
  const hooks = { values: [] as unknown[], cursor: 0 };
  vi.resetModules();
  vi.doMock("react", async () => {
    const actual = await vi.importActual<typeof import("react")>("react");
    return {
      ...actual,
      useState: () => [hooks.values[hooks.cursor++], () => {}],
      useEffect: () => {},
    };
  });
  try {
    const { CollectionReview } = await import("./CollectionReview");
    const session = {} as Parameters<typeof CollectionReview>[0]["session"];
    const renderReview = (report: unknown, error = "") => {
      hooks.values = [{ value: party }, report, error, false];
      hooks.cursor = 0;
      return renderToStaticMarkup(
        CollectionReview({ session, value: party }) as ReactElement,
      );
    };

    const snapshot = {
      partyId: party.id,
      slots: [null, null, null, null, null, null],
    };
    const ready = { status: "ready", stale: false, snapshot };
    const readyOriginal = structuredClone(ready);
    const readyHtml = renderReview(ready);
    expect(readyHtml).toContain("開始時コピー（対戦は作成していません）");
    expect(readyHtml).toContain(party.id);
    expect(ready).toEqual(readyOriginal);

    const failureMessage =
      "検査できません。版・ルール・参照個体・接続を確認してください。開始時コピーは作成していません。";
    const failureHtml = renderReview(null, failureMessage);
    expect(failureHtml).toContain(failureMessage);

    const cases = [
      [
        "非合法",
        {
          status: "rejected",
          stale: false,
          legality: {
            status: "illegal",
            reasons: ["Species unavailable", "Unknown check"],
          },
        },
        "合法性: 非合法 / 種族が利用できません / 確認が必要な条件",
        ["illegal", "Species unavailable", "Unknown check"],
      ],
      [
        "未対応",
        {
          status: "rejected",
          stale: true,
          legality: {
            status: "unsupported",
            reasons: ["Unknown or unsupported ruleset"],
          },
        },
        "合法性: 未対応 / 未対応のルールです",
        ["unsupported", "Unknown or unsupported ruleset"],
      ],
      [
        "制限なし",
        {
          status: "rejected",
          stale: false,
          legality: { status: "unrestricted", reasons: [] },
        },
        "合法性: ルール未指定（合法性制約なし）",
        ["unrestricted"],
      ],
    ] as const;
    for (const [label, report, expected, hidden] of cases) {
      const original = structuredClone(report);
      const html = renderReview(report);
      expect(html, label).toContain(expected);
      for (const text of hidden) expect(html, label).not.toContain(text);
      expect(report, label).toEqual(original);
    }
  } finally {
    vi.doUnmock("react");
    vi.resetModules();
  }
});
