import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  duplicateIndividual,
  moveIndividual,
} from "../../../packages/domain/src/collection";
import {
  type CollectionResource,
  collectionResourceSchema,
} from "../../../packages/domain/src/index";
import type {
  CollectionDraft,
  SyncSession,
} from "../../../packages/sync/src/session.mjs";
import { CatalogChoice, type NamedEntry } from "./CatalogChoice";
import { CollectionReview } from "./CollectionReview";
import {
  type CollectionReviewCatalog,
  type IndividualViolationField,
  individualViolationFields,
  reviewCollection,
} from "./collectionReviewModel";
import {
  catalogDisplayName,
  rulesetDisplayName,
  statLabels,
  validationReasonsLabel,
} from "./freeCalculationPresentation";
import { NatureChoice, natureChoices } from "./NatureChoice";
import { assertOwnStatPoints } from "./ownStatPoints";

export { assertOwnStatPoints } from "./ownStatPoints";

export function newCollection(
  kind: CollectionResource["kind"],
  id: string,
): CollectionResource {
  const header = { schemaVersion: 1, revision: 0, id, kind };
  if (kind === "box")
    return collectionResourceSchema.parse({
      ...header,
      name: "新しいボックス",
    });
  if (kind === "party")
    return collectionResourceSchema.parse({
      ...header,
      name: "新しいパーティ",
      rulesetId: "未選択",
      dataVersion: "未選択",
      engineVersion: "未選択",
      slots: Array(6).fill(null),
    });
  const value = collectionResourceSchema.parse({
    ...header,
    memo: "",
    boxId: null,
    build: {
      schemaVersion: 1,
      revision: 0,
      id,
      speciesId: "unknown",
      level: 50,
      stats: { hp: 1, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      natureId: null,
      abilityId: null,
      itemId: null,
      moves: [],
    },
  });
  if (value.kind !== "individual") throw new Error("individual required");
  // Empty species is an editing value; saving still requires a valid ID.
  value.build.speciesId = "" as typeof value.build.speciesId;
  return value;
}

export function copyCollection(
  input: CollectionResource,
  id: string,
): CollectionResource {
  if (input.kind === "individual") return duplicateIndividual(input, id);
  if (input.id.toLowerCase() === id.toLowerCase())
    throw new Error("new identity required");
  return collectionResourceSchema.parse({ ...input, id, revision: 0 });
}

export function partyRulesetForInput(rulesetId: string) {
  return rulesetId === "未選択" ? "" : rulesetId;
}

export function partyRulesetFromInput(rulesetId: string) {
  return rulesetId === "" ? "未選択" : rulesetId;
}

async function individualSaveReview(
  session: SyncSession,
  value: CollectionResource,
  rulesetId: string,
) {
  if (value.kind !== "individual" || rulesetId === "" || rulesetId === "未選択")
    return null;
  const result = await reviewCollection(session, value, {
    dataVersion: "",
    rulesetId,
  });
  return result.status === "reviewed" ? result : null;
}

function savedMessage(
  review: Awaited<ReturnType<typeof individualSaveReview>>,
) {
  const notices: string[] = [];
  if (review?.stale)
    notices.push("端末の保存版を使用して指定ルールを検査しました。");
  if (review?.legality.status === "illegal")
    notices.push(
      `警告: 指定ルールに違反しています（${validationReasonsLabel(review.legality.reasons)}）。`,
    );
  if (review?.legality.status === "unsupported")
    notices.push(
      `警告: 指定ルールを確認できませんでした（${validationReasonsLabel(review.legality.reasons)}）。`,
    );
  return `端末に保存しました。クラウドへの反映は同期状態を確認してください。${notices.length ? ` ${notices.join(" ")}` : ""}`;
}

function collectionEmptyMessage(
  kind: CollectionResource["kind"],
  wholeList: boolean,
) {
  if (kind === "box")
    return wholeList
      ? "保存済みのボックスはありません。"
      : "このページにボックスはありません。";
  if (kind === "party")
    return wholeList
      ? "保存済みのパーティはありません。"
      : "このページにパーティはありません。";
  return "このページに保存済みデータはありません。";
}

type InputReviewCatalogCache = {
  session: SyncSession;
  generation: number;
  draft: CollectionDraft;
  catalog: Promise<CollectionReviewCatalog>;
};

function inputReviewCatalog(
  session: SyncSession,
  draft: CollectionDraft,
  cache: { current: InputReviewCatalogCache | null },
) {
  const cached = cache.current;
  if (
    cached?.session === session &&
    cached.generation === session.generation &&
    cached.draft === draft
  )
    return cached.catalog;
  const catalog = session.loadCatalog(null);
  const next = { session, generation: session.generation, draft, catalog };
  cache.current = next;
  void catalog.catch(() => {
    if (cache.current === next) cache.current = null;
  });
  return catalog;
}

export function movePartySlot(
  value: Extract<CollectionResource, { kind: "party" }>,
  from: number,
  to: number,
) {
  if (![from, to].every((n) => Number.isInteger(n) && n >= 0 && n < 6))
    throw new RangeError("Invalid slot");
  const slots = [...value.slots];
  const [slot] = slots.splice(from, 1);
  slots.splice(to, 0, slot ?? null);
  return { ...value, slots };
}

/** Persist the independent individual before changing the party reference.
 * A failed read/write leaves the editor's party and registered source intact. */
export async function copyPartyMember(
  session: Pick<SyncSession, "loadCollection" | "createCollection">,
  party: Extract<CollectionResource, { kind: "party" }>,
  slot: number,
  newId: string,
) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= 6)
    throw new RangeError("Invalid slot");
  const sourceId = party.slots[slot];
  if (!sourceId) throw new TypeError("Empty slot");
  if (
    [party.id, ...party.slots].some(
      (id) => id?.toLowerCase() === newId.toLowerCase(),
    )
  )
    throw new TypeError("Identity collision");
  const source = await session.loadCollection(sourceId);
  if (source.payload.kind !== "individual" || source.payload.id !== sourceId)
    throw new TypeError("Individual required");
  const copy = duplicateIndividual(source.payload, newId);
  assertOwnStatPoints(copy);
  const slots = [...party.slots];
  slots[slot] = copy.id;
  await session.createCollection(copy);
  return { ...party, slots };
}

export type CollectionSpeciesEntry = NamedEntry & {
  abilities?: string[];
  learnset?: string[];
  requiredItems?: string[];
};

export type CollectionCatalog = {
  species: CollectionSpeciesEntry[];
  abilities: NamedEntry[];
  items: NamedEntry[];
  moves: NamedEntry[];
  rulesets: (NamedEntry & { species?: string[]; items?: string[] })[];
};

const localCollectionStatusLabels: Record<string, string> = {
  synced: "同期済み",
  pending: "未同期",
  trashed: "ゴミ箱",
  conflict: "競合",
  blocked: "保存停止",
};

function localCollectionStatusLabel(status: string) {
  return Object.hasOwn(localCollectionStatusLabels, status)
    ? (localCollectionStatusLabels[status] ?? "確認が必要")
    : "確認が必要";
}

function collectionBaseDisplayName(
  payload: CollectionResource,
  catalog: CollectionCatalog | undefined,
) {
  if (payload.kind === "individual")
    return catalog
      ? catalogDisplayName(catalog.species, payload.build.speciesId)
      : "名称不明";
  return payload.name.trim() || "名称不明";
}

function collectionMemoLabel(item: { payload: CollectionResource }) {
  if (item.payload.kind !== "individual") return "";
  const memo = Array.from(item.payload.memo.replace(/\s+/g, " ").trim());
  const snippet = memo.slice(0, 24).join("");
  return memo.length > 24 ? `${snippet}…` : snippet;
}

type CollectionIdentityField = { label: string; value: string };

function catalogEntryName(
  entries: readonly NamedEntry[] | undefined,
  id: string | null,
) {
  if (!id) return "未選択";
  return (
    entries?.find((entry) => entry.id === id)?.nameJa?.trim() || "名称不明"
  );
}

function collectionIndividualIdentity(
  payload: Extract<CollectionResource, { kind: "individual" }>,
  catalog: CollectionCatalog | undefined,
): CollectionIdentityField[] {
  const nature = payload.build.natureId
    ? (natureChoices.find((entry) => entry.id === payload.build.natureId)
        ?.nameJa ?? "名称不明")
    : "未設定";
  return [
    { label: "レベル", value: `Lv${payload.build.level}` },
    { label: "性格", value: nature },
    {
      label: "特性",
      value: catalogEntryName(catalog?.abilities, payload.build.abilityId),
    },
    {
      label: "持ち物",
      value: catalogEntryName(catalog?.items, payload.build.itemId),
    },
  ];
}

function collectionIndividualDescription(
  payload: Extract<CollectionResource, { kind: "individual" }>,
  catalog: CollectionCatalog | undefined,
) {
  const memo = collectionMemoLabel({ payload });
  return [
    memo ? `メモ: ${memo}` : "",
    ...collectionIndividualIdentity(payload, catalog).map(
      ({ label, value }) => `${label}: ${value}`,
    ),
  ]
    .filter(Boolean)
    .join(" / ");
}

export function collectionDisplayLabels(
  items: readonly { payload: CollectionResource }[],
  catalog?: CollectionCatalog,
) {
  const baseLabels = items.map(({ payload }) =>
    collectionBaseDisplayName(payload, catalog),
  );
  const baseCounts = new Map<string, number>();
  for (const label of baseLabels)
    baseCounts.set(label, (baseCounts.get(label) ?? 0) + 1);
  const suffixParts = items.map((item, index) => {
    const base = baseLabels[index] ?? "名称不明";
    if ((baseCounts.get(base) ?? 0) < 2) return [];
    const memo = collectionMemoLabel(item);
    return memo ? [`メモ: ${memo}`] : [];
  });
  const formattedLabels = () =>
    items.map((_, index) => {
      const base = baseLabels[index] ?? "名称不明";
      const suffix = suffixParts[index] ?? [];
      return suffix.length ? `${base}（${suffix.join(" / ")}）` : base;
    });
  const labelCounts = (labels: readonly string[]) => {
    const counts = new Map<string, number>();
    for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
    return counts;
  };
  const labelsAfterMemo = formattedLabels();
  const memoCounts = labelCounts(labelsAfterMemo);
  const duplicateGroups = new Map<string, number[]>();
  for (const [index, label] of labelsAfterMemo.entries()) {
    if ((memoCounts.get(label) ?? 0) < 2) continue;
    duplicateGroups.set(label, [...(duplicateGroups.get(label) ?? []), index]);
  }
  for (const indices of duplicateGroups.values()) {
    const identities = indices.map((index) => {
      const item = items[index];
      return item?.payload.kind === "individual"
        ? collectionIndividualIdentity(item.payload, catalog)
        : null;
    });
    if (identities.some((identity) => identity === null)) continue;
    const fields = identities[0] ?? [];
    for (const [fieldIndex, field] of fields.entries()) {
      const values = identities.map(
        (identity) => identity?.[fieldIndex]?.value ?? "",
      );
      if (new Set(values).size < 2) continue;
      for (const [position, index] of indices.entries()) {
        const value = values[position];
        if (value) suffixParts[index]?.push(`${field.label}: ${value}`);
      }
    }
  }
  const labels = formattedLabels();
  const counts = labelCounts(labels);
  const seen = new Map<string, number>();
  return labels.map((label) => {
    if (counts.get(label) === 1) return label;
    let ordinal = (seen.get(label) ?? 0) + 1;
    while (counts.has(`${label}（${ordinal}）`)) ordinal++;
    seen.set(label, ordinal);
    return `${label}（${ordinal}）`;
  });
}

function ruleSpeciesScope(
  speciesId: string,
  catalog: CollectionCatalog | undefined,
  rulesetId: string | undefined,
) {
  if (rulesetId === undefined || rulesetId === "" || rulesetId === "未選択")
    return { kind: "unrestricted" as const };
  if (!catalog)
    return { kind: "missing-rule-data" as const, species: undefined };
  const species = catalog.species.find(({ id }) => id === speciesId);
  const rule = catalog.rulesets.find(({ id }) => id === rulesetId);
  if (!rule) return { kind: "missing-rule-data" as const, species };
  if (!rule.species?.includes(speciesId))
    return { kind: "out-of-scope" as const, species };
  if (!species) return { kind: "missing-species" as const, rule };
  return { kind: "in-scope" as const, catalog, rule, species };
}

function abilityChoicesForSpecies(
  speciesId: string,
  catalog: Pick<CollectionCatalog, "species" | "abilities">,
) {
  const preferred = catalog.species.find(
    ({ id }) => id === speciesId,
  )?.abilities;
  if (!preferred?.length) return catalog.abilities;
  return [
    ...catalog.abilities.filter(({ id }) => preferred.includes(id)),
    ...catalog.abilities.filter(({ id }) => !preferred.includes(id)),
  ];
}

function abilityChoicesForIndividual(
  speciesId: string,
  catalog: CollectionCatalog | undefined,
  rulesetId: string | undefined,
): { entries: NamedEntry[]; reason?: string } {
  const scope = ruleSpeciesScope(speciesId, catalog, rulesetId);
  if (scope.kind === "unrestricted")
    return {
      entries: catalog ? abilityChoicesForSpecies(speciesId, catalog) : [],
    };
  if (scope.kind === "missing-rule-data")
    return {
      entries: [],
      reason: "指定ルールのデータがありません。特性候補は表示できません。",
    };
  if (scope.kind === "out-of-scope")
    return {
      entries: [],
      reason:
        "選択した種族・フォルムは指定ルールの対象外です。特性候補は表示できません。",
    };
  if (scope.kind === "missing-species")
    return {
      entries: [],
      reason:
        "選択した種族・フォルムのデータがありません。特性候補は表示できません。",
    };
  if (!scope.species.abilities?.length)
    return {
      entries: [],
      reason:
        "選択した種族・フォルムには特性データがありません。特性候補は表示できません。",
    };
  const allowed = new Set(scope.species.abilities);
  const entries = scope.catalog.abilities.filter(({ id }) => allowed.has(id));
  if (!entries.length)
    return {
      entries: [],
      reason:
        "指定ルールで絞り込んだ特性候補がありません。特性候補は表示できません。",
    };
  return { entries };
}

function moveChoicesForIndividual(
  speciesId: string,
  catalog: CollectionCatalog | undefined,
  rulesetId: string | undefined,
): { entries: NamedEntry[]; reason?: string } {
  const scope = ruleSpeciesScope(speciesId, catalog, rulesetId);
  if (scope.kind === "unrestricted") return { entries: catalog?.moves ?? [] };
  if (scope.kind === "missing-rule-data")
    return {
      entries: [],
      reason: "指定ルールのデータがありません。技候補は表示できません。",
    };
  if (scope.kind === "out-of-scope")
    return {
      entries: [],
      reason:
        "選択した種族・フォルムは指定ルールの対象外です。技候補は表示できません。",
    };
  if (scope.kind === "missing-species")
    return {
      entries: [],
      reason:
        "選択した種族・フォルムには習得技データがありません。技候補は表示できません。",
    };
  const learnset = scope.species.learnset;
  if (!learnset?.length)
    return {
      entries: [],
      reason:
        "選択した種族・フォルムには習得技データがありません。技候補は表示できません。",
    };
  const learned = new Set(learnset);
  const entries = scope.catalog.moves.filter(({ id }) => learned.has(id));
  if (!entries.length)
    return {
      entries: [],
      reason:
        "指定ルールで絞り込んだ技候補がありません。技候補は表示できません。",
    };
  return { entries };
}

function itemChoicesForIndividual(
  speciesId: string,
  catalog: CollectionCatalog | undefined,
  rulesetId: string | undefined,
): { entries: NamedEntry[]; requiredItemIds: string[]; reason?: string } {
  const scope = ruleSpeciesScope(speciesId, catalog, rulesetId);
  if (scope.kind === "unrestricted")
    return { entries: catalog?.items ?? [], requiredItemIds: [] };
  if (scope.kind === "missing-rule-data") {
    const requiredItemIds = [...(scope.species?.requiredItems ?? [])];
    return {
      entries: [],
      requiredItemIds,
      reason: "指定ルールのデータがありません。持ち物候補は表示できません。",
    };
  }
  if (scope.kind === "out-of-scope") {
    const requiredItemIds = [...(scope.species?.requiredItems ?? [])];
    return {
      entries: [],
      requiredItemIds,
      reason:
        "選択した種族・フォルムは指定ルールの対象外です。持ち物候補は表示できません。",
    };
  }
  if (scope.kind === "missing-species")
    return {
      entries: [],
      requiredItemIds: [],
      reason:
        "選択した種族・フォルムのデータがありません。持ち物候補は表示できません。",
    };
  const { rule, species } = scope;
  const requiredItemIds = [...(species.requiredItems ?? [])];
  if (!Array.isArray(rule.items))
    return {
      entries: [],
      requiredItemIds,
      reason:
        "指定ルールの持ち物データがありません。持ち物候補は表示できません。",
    };
  const required = new Set(requiredItemIds);
  const allowed = new Set(rule.items);
  const entries = scope.catalog.items
    .filter(({ id }) => allowed.has(id) && (!required.size || required.has(id)))
    .map((entry) => {
      if (!required.has(entry.id)) return entry;
      const name = entry.nameJa?.trim();
      return name
        ? { ...entry, nameJa: `${name}（必須）` }
        : { ...entry, nameJa: "名称不明" };
    });
  if (!entries.length)
    return {
      entries: [],
      requiredItemIds,
      reason: required.size
        ? "指定ルールに選択したフォルムの必須持ち物がありません。持ち物候補は表示できません。"
        : "指定ルールで絞り込んだ持ち物候補がありません。持ち物候補は表示できません。",
    };
  return { entries, requiredItemIds };
}

export function changeSpecies(
  value: Extract<CollectionResource, { kind: "individual" }>,
  speciesId: string,
) {
  if (value.build.speciesId === speciesId) return value;
  return {
    ...value,
    build: {
      ...value.build,
      speciesId: speciesId as typeof value.build.speciesId,
    },
  };
}

export function CollectionFields({
  value,
  change,
  catalog,
  rulesetId,
  onRulesetIdChange,
  copyMember,
  violations,
  showInputGuide = true,
  speciesSearchOnly = false,
}: {
  value: CollectionResource;
  change: (value: CollectionResource) => void;
  catalog?: CollectionCatalog | undefined;
  rulesetId?: string | undefined;
  onRulesetIdChange?: ((rulesetId: string) => void) | undefined;
  copyMember?: ((slot: number) => void) | undefined;
  violations?:
    | Partial<Record<IndividualViolationField, readonly string[]>>
    | undefined;
  showInputGuide?: boolean | undefined;
  speciesSearchOnly?: boolean;
}) {
  const memoId = useId();
  const violationsId = useId();
  const violationReasons = (field: IndividualViolationField) =>
    violations?.[field] ?? [];
  const violationIdFor = (field: IndividualViolationField) =>
    `${violationsId}-${field}`;
  const violationAria = (field: IndividualViolationField) =>
    violationReasons(field).length
      ? { describedBy: violationIdFor(field), invalid: true }
      : {};
  const violationNode = (field: IndividualViolationField) => {
    const reasons = violationReasons(field);
    return reasons.length ? (
      <p id={violationIdFor(field)}>{validationReasonsLabel([...reasons])}</p>
    ) : null;
  };
  const abilityChoices =
    value.kind === "individual"
      ? abilityChoicesForIndividual(value.build.speciesId, catalog, rulesetId)
      : { entries: [] };
  const moveChoices =
    value.kind === "individual"
      ? moveChoicesForIndividual(value.build.speciesId, catalog, rulesetId)
      : { entries: catalog?.moves ?? [] };
  const itemChoices =
    value.kind === "individual"
      ? itemChoicesForIndividual(value.build.speciesId, catalog, rulesetId)
      : { entries: catalog?.items ?? [], requiredItemIds: [] };
  const unknownMoveLabel = (moveId: string) => {
    const name = catalog?.moves.find(({ id }) => id === moveId)?.nameJa?.trim();
    return name ? `${name}（選択対象外）` : "名称不明";
  };
  const abilityValueLabel = (abilityId: string) => {
    const name = catalog?.abilities
      .find(({ id }) => id === abilityId)
      ?.nameJa?.trim();
    if (!name) return "名称不明";
    return abilityChoices.entries.some(({ id }) => id === abilityId)
      ? name
      : `${name}（選択対象外）`;
  };
  const itemValueLabel = (itemId: string) => {
    const name = catalog?.items.find(({ id }) => id === itemId)?.nameJa?.trim();
    if (!name) return "名称不明";
    const states = [
      itemChoices.requiredItemIds.includes(itemId) ? "必須" : "",
      itemChoices.entries.some(({ id }) => id === itemId) ? "" : "選択対象外",
    ].filter(Boolean);
    return states.length ? `${name}（${states.join("・")}）` : name;
  };
  const partyRulesets =
    catalog?.rulesets.map((rule, index) => ({
      ...rule,
      nameJa: rulesetDisplayName(
        rule,
        catalog.rulesets.length > 1 ? index + 1 : undefined,
      ),
    })) ?? [];
  const partyRuleset =
    value.kind === "party"
      ? partyRulesets.find((rule) => rule.id === value.rulesetId)
      : undefined;
  if (value.kind === "individual" && speciesSearchOnly) {
    if (!catalog)
      return <p>新規登録で種族を選ぶにはカタログの取得が必要です。</p>;
    return (
      <>
        <CatalogChoice
          label="種族・フォルム"
          entries={catalog.species}
          value={value.build.speciesId}
          empty="未選択"
          missingNameLabel="名称不明"
          unknownValueLabel="名称不明"
          searchOnly
          {...violationAria("speciesId")}
          onChange={(selected) => change(changeSpecies(value, selected))}
        />
        {violationNode("speciesId")}
      </>
    );
  }
  if (value.kind === "individual")
    return (
      <>
        <p>
          {showInputGuide &&
            (catalog
              ? "日本語の候補から選択してください。"
              : "種族・フォルム・特性・持ち物・技はカタログを取得するまで変更できず、保存済みの値と未保存の入力を保持します。新規登録で種族を選ぶにはカタログの取得が必要です。")}
          形式検査は合法性の保証ではありません。
        </p>
        {onRulesetIdChange && (
          <CatalogChoice
            label="ルール"
            entries={partyRulesets}
            value={rulesetId === "未選択" ? "" : (rulesetId ?? "")}
            empty="未選択"
            missingNameLabel="名称不明"
            unknownValueLabel="名称不明（選択対象外）"
            onChange={onRulesetIdChange}
          />
        )}
        {(["speciesId", "natureId", "abilityId", "itemId"] as const).map(
          (key) =>
            key === "natureId" ? (
              <Fragment key={key}>
                <NatureChoice
                  value={value.build.natureId}
                  missingNameLabel="名称不明"
                  unknownValueLabel="名称不明"
                  {...violationAria(key)}
                  onChange={(natureId) =>
                    change({
                      ...value,
                      build: {
                        ...value.build,
                        natureId: natureId as typeof value.build.natureId,
                      },
                    })
                  }
                />
                {violationNode(key)}
              </Fragment>
            ) : catalog ? (
              <Fragment key={key}>
                <CatalogChoice
                  label={
                    {
                      speciesId: "種族・フォルム",
                      abilityId: "特性",
                      itemId: "持ち物",
                    }[key]
                  }
                  keepOrder={key === "abilityId" || key === "itemId"}
                  entries={
                    key === "abilityId"
                      ? abilityChoices.entries
                      : key === "itemId"
                        ? itemChoices.entries
                        : catalog[
                            {
                              speciesId: "species",
                              abilityId: "abilities",
                              itemId: "items",
                            }[key] as "species" | "abilities" | "items"
                          ]
                  }
                  value={value.build[key] ?? ""}
                  empty="未選択"
                  missingNameLabel="名称不明"
                  {...violationAria(key)}
                  unknownValueLabel={
                    key === "abilityId"
                      ? abilityValueLabel(value.build.abilityId ?? "")
                      : key === "itemId"
                        ? itemValueLabel(value.build.itemId ?? "")
                        : "名称不明"
                  }
                  onChange={(selected) => {
                    if (key === "speciesId") {
                      change(changeSpecies(value, selected));
                      return;
                    }
                    change({
                      ...value,
                      build: {
                        ...value.build,
                        [key]: selected || null,
                      },
                    });
                  }}
                />
                {violationNode(key)}
                {key === "abilityId" && abilityChoices.reason && (
                  <p>{abilityChoices.reason}</p>
                )}
                {key === "abilityId" &&
                  !abilityChoices.reason &&
                  abilityChoices.entries.length === 0 && (
                    <output>特性候補はありません。</output>
                  )}
                {key === "itemId" && itemChoices.reason && (
                  <p>{itemChoices.reason}</p>
                )}
                {key === "itemId" &&
                  !itemChoices.reason &&
                  itemChoices.entries.length === 0 && (
                    <output>持ち物候補はありません。</output>
                  )}
              </Fragment>
            ) : (
              <Fragment key={key}>
                <label>
                  {
                    {
                      speciesId: "種族・フォルム",
                      natureId: "性格",
                      abilityId: "特性",
                      itemId: "持ち物",
                    }[key]
                  }
                  <input
                    readOnly
                    aria-describedby={
                      violationReasons(key).length
                        ? violationIdFor(key)
                        : undefined
                    }
                    aria-invalid={
                      violationReasons(key).length ? true : undefined
                    }
                    value={value.build[key] ? "名称不明" : "未選択"}
                  />
                </label>
                {violationNode(key)}
              </Fragment>
            ),
        )}
        <label>
          レベル
          <input
            type="number"
            min={1}
            max={100}
            aria-describedby={
              violationReasons("level").length
                ? violationIdFor("level")
                : undefined
            }
            aria-invalid={violationReasons("level").length ? true : undefined}
            value={value.build.level}
            onChange={(event) =>
              change({
                ...value,
                build: { ...value.build, level: Number(event.target.value) },
              })
            }
          />
        </label>
        {violationNode("level")}
        {value.build.statPoints === null && (
          <p>
            既存の努力値配分は不明です。保存前に配分を確定してください。
            <button
              type="button"
              onClick={() =>
                change({
                  ...value,
                  build: {
                    ...value.build,
                    statPoints: {
                      hp: 0,
                      atk: 0,
                      def: 0,
                      spa: 0,
                      spd: 0,
                      spe: 0,
                    },
                  },
                })
              }
            >
              全能力0で配分を確定
            </button>
          </p>
        )}
        {value.build.statPoints &&
          (["hp", "atk", "def", "spa", "spd", "spe"] as const).map((key) => (
            <label key={key}>
              {statLabels[key]} 配分
              <input
                type="number"
                min={0}
                max={32}
                aria-describedby={
                  violationReasons("statPoints").length
                    ? violationIdFor("statPoints")
                    : undefined
                }
                aria-invalid={
                  violationReasons("statPoints").length ? true : undefined
                }
                value={value.build.statPoints?.[key]}
                onChange={(event) =>
                  change({
                    ...value,
                    build: {
                      ...value.build,
                      statPoints: {
                        hp: 0,
                        atk: 0,
                        def: 0,
                        spa: 0,
                        spd: 0,
                        spe: 0,
                        ...value.build.statPoints,
                        [key]: Number(event.target.value),
                      },
                    },
                  })
                }
              />
            </label>
          ))}
        {violationNode("statPoints")}
        {moveChoices.reason && <p>{moveChoices.reason}</p>}
        {[0, 1, 2, 3].map((slot) =>
          catalog ? (
            <CatalogChoice
              key={slot}
              label={`技${slot + 1}`}
              entries={moveChoices.entries}
              value={value.build.moves[slot] ?? ""}
              empty="空枠"
              missingNameLabel="名称不明"
              {...violationAria("moves")}
              unknownValueLabel={unknownMoveLabel(
                value.build.moves[slot] ?? "",
              )}
              onChange={(selected) => {
                const moves = [...value.build.moves];
                moves[slot] = selected as (typeof moves)[number];
                change({
                  ...value,
                  build: { ...value.build, moves: moves.filter(Boolean) },
                });
              }}
            />
          ) : (
            <label key={slot}>
              技{slot + 1}
              <input
                readOnly
                aria-describedby={
                  violationReasons("moves").length
                    ? violationIdFor("moves")
                    : undefined
                }
                aria-invalid={
                  violationReasons("moves").length ? true : undefined
                }
                value={value.build.moves[slot] ? "名称不明" : "空枠"}
              />
            </label>
          ),
        )}
        {violationNode("moves")}
        <label htmlFor={memoId}>メモ</label>
        <textarea
          id={memoId}
          maxLength={2000}
          value={value.memo}
          onChange={(event) => change({ ...value, memo: event.target.value })}
        />
      </>
    );
  return (
    <>
      <label>
        名前
        <input
          maxLength={100}
          value={value.name}
          onChange={(event) => change({ ...value, name: event.target.value })}
        />
      </label>
      {value.kind === "party" && (
        <>
          <p>
            ルール:{" "}
            {value.rulesetId === "未選択"
              ? "未選択"
              : (partyRuleset?.nameJa ??
                (catalog ? "名称不明（選択対象外）" : "名称不明"))}{" "}
            / データ版: {value.dataVersion}
          </p>
          {copyMember && (
            <p>
              枠の個体を複製すると、新しい個体を先に端末保存します。パーティの差し替えは別途保存してください。保存せず閉じても複製個体は残ります。
            </p>
          )}
          {(["rulesetId"] as const).map((key) =>
            catalog && key === "rulesetId" ? (
              <CatalogChoice
                key={key}
                label="ルール"
                entries={partyRulesets}
                value={partyRulesetForInput(value.rulesetId)}
                empty="未選択"
                missingNameLabel="名称不明"
                unknownValueLabel="名称不明（選択対象外）"
                onChange={(rulesetId) =>
                  change({
                    ...value,
                    rulesetId: partyRulesetFromInput(rulesetId),
                  })
                }
              />
            ) : (
              <label key={key}>
                ルール
                <input
                  readOnly
                  value={
                    value.rulesetId === "未選択" || value.rulesetId === ""
                      ? "未選択"
                      : "名称不明"
                  }
                />
              </label>
            ),
          )}
          {value.slots.map((id, index) => (
            // Slot position, including an empty slot, is its identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed six positions
            <div key={index}>
              {copyMember && (
                <button
                  type="button"
                  disabled={!id}
                  onClick={() => copyMember(index)}
                >
                  枠{index + 1}の個体を複製して差し替える
                </button>
              )}
              <button
                type="button"
                disabled={index === 0}
                onClick={() => change(movePartySlot(value, index, index - 1))}
              >
                枠{index + 1}を前へ
              </button>
              <button
                type="button"
                disabled={index === 5}
                onClick={() => change(movePartySlot(value, index, index + 1))}
              >
                枠{index + 1}を後へ
              </button>
              <label>
                枠{index + 1} 個体ID（空欄で空枠）
                <input
                  value={id ?? ""}
                  onChange={(event) =>
                    change({
                      ...value,
                      slots: value.slots.map((slot, position) =>
                        position === index
                          ? ((event.target.value || null) as typeof slot)
                          : slot,
                      ),
                    })
                  }
                />
              </label>
            </div>
          ))}
        </>
      )}
    </>
  );
}

export function CollectionIndividualReadOnly({
  value,
  catalog,
}: {
  value: Extract<CollectionResource, { kind: "individual" }>;
  catalog?: CollectionCatalog | undefined;
}) {
  const namedValue = (
    entries: readonly NamedEntry[] | undefined,
    id: string | null,
    empty: string,
  ) => {
    if (!id) return empty;
    return catalog && entries
      ? catalogDisplayName([...entries], id)
      : "名称不明";
  };
  const moves = (["技1", "技2", "技3", "技4"] as const).map((label, slot) => {
    const id = value.build.moves[slot] ?? "";
    return {
      label,
      value: namedValue(catalog?.moves, id || null, "空枠"),
    };
  });
  const natureId = value.build.natureId;
  const nature = natureId
    ? (natureChoices.find((entry) => entry.id === natureId)?.nameJa ??
      "名称不明")
    : "不明";
  return (
    <>
      <p>形式検査は合法性の保証ではありません。</p>
      <label>
        種族・フォルム
        <input
          readOnly
          value={namedValue(
            catalog?.species,
            value.build.speciesId || null,
            "未選択",
          )}
        />
      </label>
      <label>
        性格
        <input readOnly value={nature} />
      </label>
      <label>
        特性
        <input
          readOnly
          value={namedValue(
            catalog?.abilities,
            value.build.abilityId,
            "未選択",
          )}
        />
      </label>
      <label>
        持ち物
        <input
          readOnly
          value={namedValue(catalog?.items, value.build.itemId, "未選択")}
        />
      </label>
      <label>
        レベル
        <input readOnly value={value.build.level} />
      </label>
      {value.build.statPoints ? (
        (["hp", "atk", "def", "spa", "spd", "spe"] as const).map((key) => (
          <label key={key}>
            {statLabels[key]} 配分
            <input readOnly value={value.build.statPoints?.[key] ?? 0} />
          </label>
        ))
      ) : (
        <p>既存の努力値配分は不明です。</p>
      )}
      {moves.map(({ label, value: moveLabel }) => (
        <label key={label}>
          {label}
          <input readOnly value={moveLabel} />
        </label>
      ))}
      <label>
        メモ
        <textarea readOnly value={value.memo} />
      </label>
    </>
  );
}

export function CollectionManager({
  session,
  onEditing,
}: {
  session: SyncSession;
  onEditing: (editing: boolean) => void;
}) {
  const [kind, setKind] = useState<CollectionResource["kind"]>("individual");
  const [items, setItems] = useState<CollectionDraft[]>([]);
  const [localItems, setLocalItems] = useState<
    Awaited<ReturnType<SyncSession["listLocalCollection"]>>
  >([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [draft, setDraft] = useState<CollectionDraft | null>(null);
  const [creating, setCreating] = useState(false);
  const [speciesSearchFirst, setSpeciesSearchFirst] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [registrationRulesetId, setRegistrationRulesetId] = useState("");
  const [individualLegality, setIndividualLegality] = useState<{
    build: Extract<CollectionResource, { kind: "individual" }>["build"];
    rulesetId: string;
    violations: Partial<Record<IndividualViolationField, readonly string[]>>;
    stale: boolean;
  } | null>(null);
  const [value, setValue] = useState<CollectionResource | null>(null);
  const [destinations, setDestinations] = useState<{
    item: CollectionDraft;
    boxes: CollectionDraft[];
    nextCursor: string | null;
    firstPage: boolean;
  } | null>(null);
  const individualBuild = value?.kind === "individual" ? value.build : null;
  const currentIndividualLegality =
    individualBuild !== null &&
    individualLegality?.build === individualBuild &&
    individualLegality.rulesetId === registrationRulesetId
      ? individualLegality
      : null;
  const individualViolations = currentIndividualLegality?.violations;
  const individualLegalityStale = currentIndividualLegality?.stale ?? false;

  function showBoxes(item: CollectionDraft, cursor?: string) {
    void perform(async (active) => {
      const page = await session.listCollection(
        "box",
        cursor,
        undefined,
        () => {
          if (active()) setDestinations(null);
        },
      );
      if (active())
        setDestinations({
          item,
          boxes: page.items,
          nextCursor: page.nextCursor,
          firstPage: cursor === undefined || page.restarted === true,
        });
    });
  }

  function move(item: CollectionDraft, boxId: string | null) {
    void perform(async (active) => {
      const loaded = await session.loadCollection(item.resourceId);
      if (!active()) return;
      if (loaded.revision !== item.revision)
        throw new RangeError(
          "個体が更新されています。一覧を再取得してください。",
        );
      assertOwnStatPoints(loaded.payload);
      await session.saveCollectionLocally(
        loaded,
        moveIndividual(loaded.payload, boxId),
      );
      if (!active()) return;
      setDestinations(null);
      setItems([]);
      setLocalItems([]);
      setCursor(null);
      setMessage(
        "所属変更を端末に保存しました。クラウドへの反映は同期状態を確認してください。",
      );
    });
  }

  function copyIndividualId(resourceId: string) {
    void perform(async (active) => {
      try {
        if (!navigator.clipboard?.writeText)
          throw new Error("clipboard unavailable");
        await navigator.clipboard.writeText(resourceId);
      } catch {
        throw new RangeError(
          "個体IDをコピーできませんでした。クリップボードへの書き込みを許可してから再試行してください。",
        );
      }
      if (!active()) return;
      setMessage(
        "個体IDをコピーしました。パーティの枠や自由計算の読込先へ貼り付けられます。",
      );
    });
  }

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [inputCatalogRevision, setInputCatalogRevision] = useState(0);
  const [displayCatalog, setDisplayCatalog] = useState<CollectionCatalog>();
  const generation = useRef(0);
  const displayCatalogRequest = useRef(0);
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const inputCatalog = useRef<InputReviewCatalogCache | null>(null);
  const latestValue = useRef<CollectionResource | null>(value);
  latestValue.current = value;
  const searchingSpecies =
    speciesSearchFirst &&
    value?.kind === "individual" &&
    value.build.speciesId === "";
  const individualDialogFlow =
    creating && speciesSearchFirst && value?.kind === "individual";
  useEffect(
    () => () => {
      generation.current++;
      onEditing(false);
    },
    [onEditing],
  );
  useEffect(() => {
    void inputCatalogRevision;
    setIndividualLegality(null);
    const reviewedValue = latestValue.current;
    if (
      reviewedValue?.kind !== "individual" ||
      individualBuild === null ||
      draft === null ||
      registrationRulesetId === "" ||
      registrationRulesetId === "未選択"
    )
      return;
    let active = true;
    void inputReviewCatalog(session, draft, inputCatalog)
      .then((catalog) =>
        reviewCollection(
          session,
          reviewedValue,
          {
            dataVersion: "",
            rulesetId: registrationRulesetId,
          },
          catalog,
        ),
      )
      .then((result) => {
        if (!active || result.status !== "reviewed") return;
        setIndividualLegality({
          build: individualBuild,
          rulesetId: registrationRulesetId,
          stale: result.stale,
          violations: individualViolationFields(
            registrationRulesetId,
            result.legality.reasons,
          ),
        });
      })
      .catch(() => {
        if (active) setIndividualLegality(null);
      });
    return () => {
      active = false;
    };
  }, [
    session,
    session.generation,
    draft,
    individualBuild,
    registrationRulesetId,
    inputCatalogRevision,
  ]);

  function loadDisplayCatalogFor(targetKind: CollectionResource["kind"]) {
    const request = ++displayCatalogRequest.current;
    const requestGeneration = generation.current;
    if (targetKind !== "individual") return;
    void session
      .loadCatalog(null)
      .then((loaded) => {
        if (
          request !== displayCatalogRequest.current ||
          requestGeneration !== generation.current ||
          kindRef.current !== targetKind
        )
          return;
        setDisplayCatalog(loaded.master as CollectionCatalog);
      })
      .catch(() => {
        if (
          request !== displayCatalogRequest.current ||
          requestGeneration !== generation.current ||
          kindRef.current !== targetKind
        )
          return;
        setDisplayCatalog(undefined);
      });
  }

  async function perform(action: (active: () => boolean) => Promise<void>) {
    const token = generation.current;
    const active = () => token === generation.current;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await action(active);
    } catch (error) {
      if (active())
        setError(
          error instanceof RangeError
            ? error.message
            : "操作できませんでした。編集中の内容は保持しています。接続・入力・編集権限を確認してください。",
        );
    } finally {
      if (active()) setBusy(false);
    }
  }

  const itemLabelList = collectionDisplayLabels(items, displayCatalog);
  const itemLabels = new Map(
    items.map((item, index) => [
      item.resourceId,
      itemLabelList[index] ?? "名称不明",
    ]),
  );
  const localItemLabels = collectionDisplayLabels(localItems, displayCatalog);
  const destinationLabels = destinations
    ? collectionDisplayLabels(destinations.boxes)
    : [];

  return (
    <section aria-label="個体・ボックス・パーティ管理">
      <h2>個体・ボックス・パーティ</h2>
      <p>
        一覧はクラウドの保存済みデータです。未同期の作成・編集と、この端末から移したゴミ箱は端末の保存内容で確認できます。復元期限は30日で、サーバーが判定します。
      </p>
      <fieldset disabled={busy}>
        <legend>保存済みデータ</legend>
        <button
          type="button"
          disabled={!!draft}
          onClick={() => {
            const payload = newCollection(kind, crypto.randomUUID());
            setDraft({ resourceId: payload.id, revision: 0, payload });
            setValue(payload);
            setCreating(true);
            setDetailOpen(false);
            setRegistrationRulesetId("");
            setError("");
            setSpeciesSearchFirst(kind === "individual");
            onEditing(true);
          }}
        >
          新規作成
        </button>
        <label>
          種類
          <select
            value={kind}
            disabled={!!draft}
            onChange={(event) => {
              const nextKind = event.target.value as CollectionResource["kind"];
              kindRef.current = nextKind;
              displayCatalogRequest.current++;
              setKind(nextKind);
              setItems([]);
              setLocalItems([]);
              setDisplayCatalog(undefined);
              setCursor(null);
              setRegistrationRulesetId("");
              setMessage("");
              setError("");
            }}
          >
            <option value="individual">個体</option>
            <option value="box">ボックス</option>
            <option value="party">パーティ</option>
          </select>
        </label>
        <button
          type="button"
          disabled={!!draft}
          onClick={() =>
            void perform(async (active) => {
              const targetKind = kind;
              const page = await session.listCollection(targetKind);
              if (!active()) return;
              setDisplayCatalog(undefined);
              loadDisplayCatalogFor(targetKind);
              setItems(page.items);
              setCursor(page.nextCursor);
              if (!page.items.length)
                setMessage(
                  collectionEmptyMessage(targetKind, page.nextCursor === null),
                );
            })
          }
        >
          一覧を取得
        </button>
        <button
          type="button"
          disabled={!!draft}
          onClick={() =>
            void perform(async (active) => {
              const targetKind = kind;
              const saved = await session.listLocalCollection(targetKind);
              if (!active()) return;
              setDisplayCatalog(undefined);
              loadDisplayCatalogFor(targetKind);
              setLocalItems(saved);
              setMessage(
                saved.length
                  ? "この端末で保存した内容です。クラウドの最新状態は未確認です。"
                  : targetKind === "box"
                    ? "この端末に保存したボックスはありません。"
                    : targetKind === "party"
                      ? "この端末に保存したパーティはありません。"
                      : "この端末に保存したデータはありません。",
              );
            })
          }
        >
          端末の保存内容を表示（オフライン可）
        </button>
        {localItems.map((item, index) => (
          <details key={item.resourceId}>
            <summary>
              {localItemLabels[index] ?? "名称不明"}
              （同期状態: {localCollectionStatusLabel(item.status)}）
            </summary>
            <p>
              端末の保存版です。同期済みの内容はオフラインでも編集できます。クラウド反映時に編集権限と競合を確認します。
            </p>
            {item.payload.kind === "individual" && (
              <button
                type="button"
                disabled={!!draft}
                onClick={() => copyIndividualId(item.resourceId)}
              >
                個体IDをコピー
              </button>
            )}
            <fieldset disabled>
              <legend>端末に保存した入力</legend>
              {item.payload.kind === "individual" ? (
                <CollectionIndividualReadOnly
                  value={item.payload}
                  catalog={displayCatalog}
                />
              ) : (
                <CollectionFields
                  value={item.payload}
                  change={() => {}}
                  showInputGuide={false}
                />
              )}
            </fieldset>
            {item.status === "synced" && (
              <button
                type="button"
                disabled={!!draft}
                onClick={() =>
                  void perform(async (active) => {
                    const loaded = await session.loadLocalCollection(
                      item.resourceId,
                      kind,
                    );
                    if (!active()) return;
                    setDraft(loaded);
                    setCreating(false);
                    setRegistrationRulesetId("");
                    setSpeciesSearchFirst(false);
                    setValue(structuredClone(loaded.payload));
                    onEditing(true);
                  })
                }
              >
                端末の保存版を編集（オフライン可）
              </button>
            )}
            {item.status === "trashed" && (
              <button
                type="button"
                disabled={!!draft}
                onClick={() =>
                  void perform(async (active) => {
                    await session.restoreCollectionLocally(
                      item.resourceId,
                      kind,
                    );
                    if (!active()) return;
                    setLocalItems([]);
                    setItems([]);
                    setMessage(
                      "復元を端末に保存しました。クラウドへの反映は同期状態を確認してください。",
                    );
                  })
                }
              >
                ゴミ箱から復元
              </button>
            )}
          </details>
        ))}
        {items.map((item) => (
          <div key={item.resourceId}>
            <span>{itemLabels.get(item.resourceId) ?? "名称不明"}</span>
            {item.payload.kind === "individual" && !draft && (
              <div>
                <button type="button" onClick={() => showBoxes(item)}>
                  ボックスを選ぶ
                </button>
                {item.payload.boxId && (
                  <button type="button" onClick={() => move(item, null)}>
                    未所属に戻す
                  </button>
                )}
                {destinations?.item === item && (
                  <fieldset>
                    <legend>移動先</legend>
                    <p>
                      移動する個体:{" "}
                      {itemLabels.get(item.resourceId) ?? "名称不明"}
                    </p>
                    <p>
                      {collectionIndividualDescription(
                        item.payload,
                        displayCatalog,
                      )}
                    </p>
                    {destinations.boxes.length === 0 && (
                      <p>
                        {destinations.firstPage &&
                        destinations.nextCursor === null
                          ? "移動できるボックスがありません。"
                          : "このページに移動できるボックスはありません。"}
                      </p>
                    )}
                    {destinations.boxes.map(
                      ({ payload }, boxIndex) =>
                        payload.kind === "box" && (
                          <button
                            type="button"
                            key={payload.id}
                            disabled={
                              item.payload.kind === "individual" &&
                              item.payload.boxId === payload.id
                            }
                            onClick={() => move(item, payload.id)}
                          >
                            {destinationLabels[boxIndex] ?? "名称不明"}へ移動
                          </button>
                        ),
                    )}
                    {destinations.nextCursor && (
                      <button
                        type="button"
                        onClick={() =>
                          showBoxes(item, destinations.nextCursor ?? undefined)
                        }
                      >
                        次のボックスを表示
                      </button>
                    )}
                  </fieldset>
                )}
              </div>
            )}
            {item.payload.kind === "individual" && (
              <button
                type="button"
                disabled={!!draft}
                onClick={() => copyIndividualId(item.resourceId)}
              >
                個体IDをコピー
              </button>
            )}
            <button
              type="button"
              disabled={!!draft}
              onClick={() =>
                void perform(async (active) => {
                  const loaded = await session.loadCollection(item.resourceId);
                  if (!active()) return;
                  setDraft(loaded);
                  setCreating(false);
                  setRegistrationRulesetId("");
                  setSpeciesSearchFirst(false);
                  setValue(structuredClone(loaded.payload));
                  onEditing(true);
                })
              }
            >
              編集
            </button>
            <button
              type="button"
              disabled={!!draft}
              onClick={() =>
                void perform(async (active) => {
                  const loaded = await session.loadCollection(item.resourceId);
                  if (!active()) return;
                  const payload = copyCollection(
                    loaded.payload,
                    crypto.randomUUID(),
                  );
                  setDraft({ resourceId: payload.id, revision: 0, payload });
                  setValue(payload);
                  setCreating(true);
                  setRegistrationRulesetId("");
                  setSpeciesSearchFirst(false);
                  onEditing(true);
                })
              }
            >
              複製{kind === "party" ? "（個体参照を維持）" : ""}
            </button>
          </div>
        ))}
        {cursor && (
          <button
            type="button"
            disabled={!!draft}
            onClick={() =>
              void perform(async (active) => {
                const page = await session.listCollection(
                  kind,
                  cursor,
                  undefined,
                  () => {
                    if (active()) {
                      setItems([]);
                      setCursor(null);
                    }
                  },
                );
                if (!active()) return;
                setItems(page.items);
                setCursor(page.nextCursor);
                if ((kind === "box" || kind === "party") && !page.items.length)
                  setMessage(
                    collectionEmptyMessage(
                      kind,
                      page.restarted === true && page.nextCursor === null,
                    ),
                  );
              })
            }
          >
            次のページ
          </button>
        )}
        {draft && value && (
          <>
            {!creating && (
              <button
                type="button"
                onClick={() =>
                  void perform(async (active) => {
                    await session.trashCollectionLocally(draft);
                    if (!active()) return;
                    setDraft(null);
                    setValue(null);
                    setDetailOpen(false);
                    setRegistrationRulesetId("");
                    setSpeciesSearchFirst(false);
                    setItems([]);
                    setLocalItems([]);
                    setCursor(null);
                    onEditing(false);
                    setMessage(
                      "ゴミ箱への移動を端末に保存しました。編集中の変更は保存していません。クラウドの結果は同期状態を確認してください。",
                    );
                  })
                }
              >
                保存済みの内容をゴミ箱へ移動（編集中の変更は破棄）
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setDraft(null);
                setValue(null);
                setCreating(false);
                setDetailOpen(false);
                setRegistrationRulesetId("");
                setError("");
                setSpeciesSearchFirst(false);
                onEditing(false);
                setMessage(
                  "編集画面を閉じました。未保存の変更は登録されていません。",
                );
              }}
            >
              未保存の変更を破棄して閉じる
            </button>
            {creating && (
              <p>
                新規登録の下書きです。保存するまで端末・クラウドに登録されません。計算の実数値はカタログと配分から算出します。
              </p>
            )}
            <CollectionCatalogEditor
              session={session}
              value={value}
              change={setValue}
              rulesetId={
                value.kind === "individual" ? registrationRulesetId : undefined
              }
              onRulesetIdChange={setRegistrationRulesetId}
              onCatalogLoaded={() => {
                inputCatalog.current = null;
                setInputCatalogRevision((revision) => revision + 1);
              }}
              violations={individualViolations}
              legalityStale={individualLegalityStale}
              speciesSearchOnly={searchingSpecies && !individualDialogFlow}
              registrationDialog={
                individualDialogFlow
                  ? {
                      open: detailOpen,
                      disabled: busy,
                      error,
                      onOpenChange: (open) => {
                        setDetailOpen(open);
                        if (open) setMessage("");
                        setError("");
                      },
                      onCancel: () => {
                        if (busy) return;
                        setDetailOpen(false);
                        setError("");
                      },
                      content: (
                        <>
                          <div className="collection-detail-actions">
                            <button
                              type="button"
                              onClick={() => {
                                setDetailOpen(false);
                                setError("");
                              }}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void perform(async (active) => {
                                  assertOwnStatPoints(value);
                                  const review = await individualSaveReview(
                                    session,
                                    value,
                                    registrationRulesetId,
                                  );
                                  if (!active()) return;
                                  await session.createCollection(value);
                                  if (!active()) return;
                                  const next = newCollection(
                                    "individual",
                                    crypto.randomUUID(),
                                  );
                                  setDetailOpen(false);
                                  setRegistrationRulesetId("");
                                  setDraft({
                                    resourceId: next.id,
                                    revision: 0,
                                    payload: next,
                                  });
                                  setValue(next);
                                  setCreating(true);
                                  setSpeciesSearchFirst(true);
                                  setItems([]);
                                  setLocalItems([]);
                                  setCursor(null);
                                  setMessage(savedMessage(review));
                                })
                              }
                            >
                              端末に保存して同期
                            </button>
                          </div>
                        </>
                      ),
                    }
                  : undefined
              }
              copyMember={(slot) => {
                if (value.kind !== "party") return;
                void perform(async (active) => {
                  const copied = await copyPartyMember(
                    session,
                    value,
                    slot,
                    crypto.randomUUID(),
                  );
                  if (!active()) return;
                  setValue(copied);
                  setMessage(
                    "複製した個体を端末に保存しました。パーティの差し替えは未保存です。パーティを保存せず閉じても複製個体は残ります。同期状態を確認してください。",
                  );
                });
              }}
            />
            {!individualDialogFlow && !searchingSpecies && (
              <>
                {value.kind === "party" && (
                  <CollectionReview session={session} value={value} />
                )}
                <button
                  type="button"
                  onClick={() =>
                    void perform(async (active) => {
                      if (value.kind === "box" && !value.name.trim())
                        throw new RangeError("ボックス名を入力してください。");
                      assertOwnStatPoints(value);
                      const review = await individualSaveReview(
                        session,
                        value,
                        registrationRulesetId,
                      );
                      if (!active()) return;
                      if (creating) await session.createCollection(value);
                      else await session.saveCollectionLocally(draft, value);
                      if (!active()) return;
                      setDraft(null);
                      setValue(null);
                      setCreating(false);
                      setDetailOpen(false);
                      setRegistrationRulesetId("");
                      setSpeciesSearchFirst(false);
                      setItems([]);
                      setLocalItems([]);
                      setCursor(null);
                      onEditing(false);
                      setMessage(savedMessage(review));
                    })
                  }
                >
                  端末に保存して同期
                </button>
              </>
            )}
          </>
        )}
      </fieldset>
      {error &&
        !(individualDialogFlow && detailOpen) &&
        (kind === "box" ? (
          <output>{error}</output>
        ) : (
          <p role="alert">{error}</p>
        ))}
      {message && <output>{message}</output>}
    </section>
  );
}

export function CollectionCatalogEditor({
  session,
  value,
  change,
  rulesetId,
  onRulesetIdChange,
  onCatalogLoaded,
  copyMember,
  violations,
  legalityStale = false,
  speciesSearchOnly = false,
  registrationDialog,
}: {
  session: Pick<SyncSession, "loadCatalog">;
  value: CollectionResource;
  change: (value: CollectionResource) => void;
  rulesetId?: string | undefined;
  onRulesetIdChange?: ((rulesetId: string) => void) | undefined;
  onCatalogLoaded?: ((catalog: CollectionReviewCatalog) => void) | undefined;
  copyMember?: ((slot: number) => void) | undefined;
  violations?:
    | Partial<Record<IndividualViolationField, readonly string[]>>
    | undefined;
  legalityStale?: boolean;
  speciesSearchOnly?: boolean;
  registrationDialog?:
    | {
        open: boolean;
        disabled: boolean;
        error: string;
        onOpenChange: (open: boolean) => void;
        onCancel: () => void;
        content: ReactNode;
      }
    | undefined;
}) {
  const [retry, setRetry] = useState(0);
  const [catalog, setCatalog] = useState<CollectionCatalog>();
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const latest = useRef({ value, change, onCatalogLoaded });
  const dialog = useRef<HTMLDialogElement>(null);
  const dialogTitle = useRef<HTMLHeadingElement>(null);
  const errorAlert = useRef<HTMLParagraphElement>(null);
  const searchArea = useRef<HTMLDivElement>(null);
  const dialogWasOpen = useRef(false);
  const titleId = useId();
  latest.current = { value, change, onCatalogLoaded };
  const selectedVersion =
    value.kind === "party" && value.dataVersion !== "未選択"
      ? value.dataVersion
      : null;
  useEffect(() => {
    // A retry explicitly restarts the request without replacing the draft.
    void retry;
    if (value.kind === "box") return;
    setCatalog(undefined);
    setFailed(false);
    let active = true;
    setMessage("検索用カタログを読込中");
    void session
      .loadCatalog(selectedVersion)
      .then((result) => {
        if (!active) return;
        if (selectedVersion && result.dataVersion !== selectedVersion)
          throw new TypeError("Version mismatch");
        latest.current.onCatalogLoaded?.(result);
        setCatalog(result.master as CollectionCatalog);
        const currentState = latest.current;
        const current = currentState.value;
        if (current.kind === "party" && selectedVersion === null) {
          currentState.change({
            ...current,
            dataVersion: result.dataVersion,
            engineVersion: "m02-v2",
          });
        }
        const guidance =
          value.kind === "party"
            ? "合法性は別途検査してください。"
            : onRulesetIdChange
              ? "指定ルールは入力時と保存時に自動検査します。"
              : "";
        setMessage(
          result.status === "stale"
            ? `端末の保存版で検索しています。${guidance}`
            : `検索できます。${guidance}`,
        );
      })
      .catch(() => {
        if (active) {
          setFailed(true);
          setMessage(
            "指定カタログを取得・検証できません。入力内容は保持しています。接続・ログインを確認して再試行してください。",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [session, selectedVersion, retry, value.kind, onRulesetIdChange]);
  useEffect(() => {
    if (!registrationDialog?.open) return;
    const current = dialog.current;
    if (!current) return;
    if (!current.open) {
      current.showModal();
      dialogTitle.current?.focus();
    }
    dialogWasOpen.current = true;
    return () => {
      if (current.open) current.close();
    };
  }, [registrationDialog?.open]);
  useEffect(() => {
    if (registrationDialog?.open || registrationDialog?.disabled) return;
    if (!dialogWasOpen.current) return;
    dialogWasOpen.current = false;
    searchArea.current
      ?.querySelector<HTMLInputElement>('input[role="combobox"]')
      ?.focus();
  }, [registrationDialog?.disabled, registrationDialog?.open]);
  useEffect(() => {
    if (registrationDialog?.error) errorAlert.current?.focus();
  }, [registrationDialog?.error]);
  const changeSearch = (next: CollectionResource) => {
    change(next);
    if (
      registrationDialog &&
      next.kind === "individual" &&
      next.build.speciesId !== ""
    )
      registrationDialog.onOpenChange(true);
  };
  const changeDetail = (next: CollectionResource) => {
    change(next);
    if (
      registrationDialog &&
      next.kind === "individual" &&
      next.build.speciesId === ""
    )
      registrationDialog.onOpenChange(false);
  };
  const status = (
    <>
      {value.kind !== "box" &&
        message &&
        (failed ? <p role="alert">{message}</p> : <output>{message}</output>)}
      {failed && (
        <button type="button" onClick={() => setRetry(retry + 1)}>
          カタログ取得を再試行
        </button>
      )}
    </>
  );
  const legalityNotice = value.kind === "individual" && legalityStale && (
    <p>端末の保存版を使用して指定ルールを検査しています。</p>
  );
  const detailDialogOpen =
    !!registrationDialog?.open &&
    value.kind === "individual" &&
    value.build.speciesId !== "";
  if (registrationDialog)
    return (
      <>
        {status}
        {!detailDialogOpen && legalityNotice}
        <div ref={searchArea}>
          <CollectionFields
            key={value.id}
            value={value}
            change={changeSearch}
            catalog={catalog}
            rulesetId={rulesetId}
            onRulesetIdChange={onRulesetIdChange}
            copyMember={copyMember}
            violations={violations}
            speciesSearchOnly
          />
        </div>
        {detailDialogOpen && (
          <dialog
            ref={dialog}
            className="collection-detail-dialog"
            aria-labelledby={titleId}
            closedby={registrationDialog.disabled ? "none" : "closerequest"}
            onCancel={(event) => {
              event.preventDefault();
              registrationDialog.onCancel();
            }}
          >
            <h3 id={titleId} ref={dialogTitle} tabIndex={-1}>
              個体の詳細入力
            </h3>
            {registrationDialog.error && (
              <p ref={errorAlert} role="alert" tabIndex={-1}>
                {registrationDialog.error}
              </p>
            )}
            {legalityNotice}
            <CollectionFields
              value={value}
              change={changeDetail}
              catalog={catalog}
              rulesetId={rulesetId}
              onRulesetIdChange={onRulesetIdChange}
              copyMember={copyMember}
              violations={violations}
            />
            {registrationDialog.content}
          </dialog>
        )}
      </>
    );
  return (
    <>
      {status}
      {legalityNotice}
      <CollectionFields
        value={value}
        change={change}
        catalog={catalog}
        rulesetId={rulesetId}
        onRulesetIdChange={onRulesetIdChange}
        copyMember={copyMember}
        violations={violations}
        speciesSearchOnly={speciesSearchOnly}
      />
    </>
  );
}
