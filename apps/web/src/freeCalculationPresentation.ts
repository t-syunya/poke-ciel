import type { CalculationResult } from "../../../packages/domain/src/index";
import type { FreeDraft } from "./freeCalculationModel";

export type DisplayEntry = { id: string; nameJa?: string };
export type PresentationCatalog = {
  abilities: DisplayEntry[];
  items: DisplayEntry[];
  moves: DisplayEntry[];
  rulesets: DisplayEntry[];
};

export const statLabels = {
  hp: "HP",
  atk: "攻撃",
  def: "防御",
  spa: "特攻",
  spd: "特防",
  spe: "素早さ",
} as const;
export const rankLabels = {
  ...statLabels,
  accuracy: "命中",
  evasion: "回避",
} as const;
export const statusLabels = {
  healthy: "状態なし",
  brn: "やけど",
  par: "まひ",
  slp: "ねむり",
  psn: "どく",
  tox: "もうどく",
  frz: "こおり",
} as const;
export const weatherLabels = {
  none: "なし",
  sun: "にほんばれ",
  rain: "あまごい",
  sandstorm: "すなあらし",
  snow: "ゆき",
} as const;
export const terrainLabels = {
  none: "なし",
  electricterrain: "エレキフィールド",
  grassyterrain: "グラスフィールド",
  psychicterrain: "サイコフィールド",
  mistyterrain: "ミストフィールド",
} as const;
export const screenLabels = {
  reflect: "リフレクター",
  lightScreen: "ひかりのかべ",
  auroraVeil: "オーロラベール",
} as const;
const distributionLabels = {
  "on-hit": "通常（命中時）",
  "on-critical-hit": "急所（命中時）",
  unconditional: "命中・急所率を含む無条件分布",
} as const;
const legalityLabels = {
  legal: "合法",
  illegal: "非合法",
  unsupported: "未対応",
} as const;
const missingName = "名称不明";

function labelFrom(labels: Record<string, string>, key: string) {
  return Object.hasOwn(labels, key) ? labels[key] : undefined;
}

const reasonLabels: Record<string, string> = {
  "エンジン m02-v1 では無条件分布は未対応です":
    "エンジン m02-v1 では無条件分布は未対応です",
  "Invalid domain context": "計算入力が不正です",
  "Invalid domain build": "個体データが不正です",
  "Version mismatch; latest fallback is forbidden":
    "版が一致しません。別の版で代用できません",
  "Unknown or unsupported ruleset": "未対応のルールです",
  "Species unavailable": "種族が利用できません",
  "Ability unavailable": "特性が利用できません",
  "Item unavailable": "持ち物が利用できません",
  "Required form item": "フォルムに必要な持ち物がありません",
  "Nature unavailable": "性格が利用できません",
  Level: "レベルがルールの範囲外です",
  "Moves unavailable": "技が利用できません",
  "Move combination": "禁止された技の組み合わせです",
  "Stat points": "能力配分がルールの範囲外です",
  "Requires known nature, points, level 50 and HP base above 1":
    "性格・能力配分が判明し、レベル50かつHP種族値2以上である必要があります",
  "Invalid master base stats": "マスターの種族値が不正です",
  "Move is not in attacker build": "指定した技は攻撃側の技構成にありません",
  "Unsupported move semantics or master parameters":
    "未対応の技またはマスターパラメータです",
  "Brine requires consistent, positive exact defender HP":
    "しおみずには矛盾のない正の防御側HPが必要です",
  "HP-scaled moves require consistent, positive exact HP":
    "HP依存の威力には矛盾のない正のHPが必要です",
  "Per-hit critical combinations are not supported":
    "各打ごとに異なる急所を組み合わせた計算には未対応です",
  "Unknown or unsupported ability, item, status or field":
    "未対応または不明な特性・持ち物・状態・フィールドが含まれています",
  "Missing or invalid type chart": "タイプ相性表が不足しているか不正です",
  "Low-HP ability requires consistent, positive exact attacker HP":
    "低HP時に発動する特性には矛盾のない正の攻撃側HPが必要です",
  "Unknown attacking or defending rank": "攻撃・防御能力ランクが不明です",
  "Unknown accuracy/evasion rank or unsupported move rate mechanics":
    "命中・回避ランクが不明か、技の命中・急所計算に未対応です",
  "Team size": "構築の人数がルールの範囲外です",
  "Duplicate individual": "同じ個体が重複しています",
  "Species clause": "同じ種族が重複しています",
  "Item clause": "同じ持ち物が重複しています",
  "Form cycle": "フォルムの変身元が循環しています",
  "Invalid Pokemon state": "ポケモンの状態が不正です",
  "Unknown speed state or field": "素早さの状態またはフィールドが不明です",
  "Unsupported speed ability": "未対応の素早さ特性です",
  "Unsupported speed item": "未対応の素早さ持ち物です",
  "Positive, consistent exact target HP required":
    "防御側のHPが正確かつ整合している必要があります",
  "KO convolution work limit exceeded": "撃破率の計算上限を超えました",
  "All selected attacks must be supported":
    "選択したすべての攻撃を計算できる必要があります",
  "Same target HP required": "同じ相手のHPが必要です",
  "Aggregate work limit exceeded": "合算の計算上限を超えました",
  "Inconsistent candidate HP": "候補のHPが整合しません",
};

const detailLabels: Record<string, string> = {
  "Single target in singles; no transformation or external effects":
    "シングル対象の単体攻撃です。変身や外部効果は含みません",
  "Conditioned on a landed critical hit": "命中かつ急所の条件です",
  "Conditioned on a landed non-critical hit": "命中かつ非急所の条件です",
  "Secondary effects and subsequent battle-state changes are excluded":
    "追加効果と以降の対戦状態変化は含みません",
  "Power uses exact attacker HP at execution":
    "威力は実行時の攻撃側HPで計算します",
  "Power uses attacker status at execution; Facade ignores burn reduction":
    "威力は実行時の攻撃側状態で計算します。からげんきはやけどの威力低下を受けません",
  "Power uses defender status at execution":
    "威力は実行時の防御側状態で計算します",
  "Power uses exact defender HP at execution":
    "威力は実行時の防御側HPで計算します",
  "Standard 2/3/4/5-hit probabilities 35/35/15/15 percent":
    "標準の2/3/4/5回攻撃の確率は35/35/15/15%です",
  "Hit count and independent per-strike damage rolls are independent; all strikes land without critical hits":
    "ヒット数と各打のダメージ乱数は独立し、各打は急所なしで命中します",
  "Total potential damage before HP capping; no intervening effects":
    "HP上限で切り詰める前の合計ダメージです。途中の効果はありません",
  "Total potential damage before HP capping; no intervening effects or state changes":
    "HP上限で切り詰める前の合計ダメージです。途中の効果や状態変化はありません",
  "Both strikes land without critical hits, with independent damage rolls":
    "2回とも急所なしで命中し、各打のダメージ乱数は独立です",
  "Not hardware-verified; do not exclude candidates":
    "実機未検証です。候補除外の根拠には使用しないでください",
  "Ordinary move accuracy with clamped accuracy/evasion rank difference":
    "通常技の命中率として命中・回避ランク差を±6に制限して計算します",
  "The input critical flag is replaced by the move's base critical probability":
    "入力した急所指定を技の基礎急所率に置き換えます",
  "Move accuracy and critical rules are not hardware-verified; do not exclude candidates":
    "技の命中・急所仕様は実機未検証です。候補除外の根拠には使用しないでください",
  "The input critical flag is replaced by the explicit conditional critical probability":
    "入力した急所指定を明示した条件付き急所率に置き換えます",
  "Explicit rates are host-supplied; mechanics are not hardware-verified":
    "率はホスト提供値です。計算仕様は実機未検証です",
  "Hit probability and critical probability conditional on hitting are explicit inputs":
    "命中率と命中時の急所率は明示入力です",
  "A miss deals zero direct damage; secondary effects and state changes are excluded":
    "外れた場合の直接ダメージは0です。追加効果と状態変化は含みません",
  "Both damage branches describe the same attack and battle state":
    "通常・急所の両分岐は同じ攻撃と対戦状態を表します",
  "One accuracy check for the whole move; a miss deals zero direct damage":
    "技全体で命中判定は1回です。外れた場合の直接ダメージは0です",
  "Hit count is independent of per-strike criticals and damage rolls":
    "ヒット数は各打の急所・ダメージ乱数と独立です",
  "The input critical flag is replaced by independent per-strike critical probabilities":
    "入力した急所指定を各打の独立した急所率に置き換えます",
  "Independent repetitions of an identical damage distribution":
    "同一のダメージ分布を独立に反復します",
  "No healing, residual damage, or changes to battle state between hits":
    "各打の間に回復・定数ダメージ・状態変化はありません",
};

export function distributionConditionLabel(value: string): string {
  return labelFrom(distributionLabels, value) ?? "不明";
}

export function weatherLabel(value: string | null): string {
  return value === null
    ? "不明"
    : (labelFrom(weatherLabels, value) ?? missingName);
}

export function terrainLabel(value: string | null): string {
  return value === null
    ? "不明"
    : (labelFrom(terrainLabels, value) ?? missingName);
}

export function statusLabel(value: string | null): string {
  return value === null
    ? "不明"
    : (labelFrom(statusLabels, value) ?? missingName);
}

export function catalogDisplayName(
  entries: DisplayEntry[],
  id: string | null,
): string {
  if (id === null) return "なし";
  return (
    entries.find((entry) => entry.id === id)?.nameJa?.trim() || missingName
  );
}

export function rulesetDisplayName(
  rule: DisplayEntry,
  ordinal?: number,
): string {
  if (rule.id === "privatetrial") return "本人試用（公式ルール未照合）";
  return (
    rule.nameJa?.trim() ||
    (ordinal === undefined ? missingName : `${missingName}（${ordinal}）`)
  );
}

export function legalitySummary(legality: {
  status: string;
  reasons: string[];
}): string {
  const status = labelFrom(legalityLabels, legality.status) ?? "未対応";
  const reasons = legality.reasons.map(validationReasonLabel);
  return [status, ...reasons].join(" / ");
}

export function validationReasonLabel(reason: string): string {
  return labelFrom(reasonLabels, reason.trim()) ?? "確認が必要な条件";
}

export function validationReasonsLabel(reasons: string[]): string {
  return reasons.map(validationReasonLabel).join(" / ");
}

export function presentationReason(reason: string): string {
  const normalized = reason.trim();
  const exact = labelFrom(reasonLabels, normalized);
  if (exact) return exact;
  return (
    normalized
      .split(/\s*;\s*|\s+\/\s+/)
      .filter(Boolean)
      .map((part) => labelFrom(reasonLabels, part) ?? "未対応の計算条件")
      .join(" / ") || "未対応の計算条件"
  );
}

export function screensLabel(screens: {
  reflect: boolean | null;
  lightScreen: boolean | null;
  auroraVeil: boolean | null;
}): string {
  const active = [
    ["reflect", screens.reflect],
    ["lightScreen", screens.lightScreen],
    ["auroraVeil", screens.auroraVeil],
  ] as const;
  const names = active
    .filter(([, value]) => value === true)
    .map(([key]) => screenLabels[key]);
  if (names.length) return names.join(" / ");
  return active.some(([, value]) => value === null) ? "不明" : "なし";
}

function correctionLabel(line: string, catalog: PresentationCatalog): string {
  let result = line.replace(
    /(使用者|相手) (hp|atk|def|spa|spd|spe)/g,
    (_, subject: string, stat: keyof typeof statLabels) =>
      `${subject} ${statLabels[stat]}`,
  );
  result = result.replace(
    /(相手)?特性 ([^/\s、:]+)/g,
    (_, opponent: string | undefined, id: string) =>
      `${opponent ? "相手特性" : "特性"} ${catalogDisplayName(catalog.abilities, id)}`,
  );
  result = result.replace(
    /道具 ([^/\s、:]+)/g,
    (_, id: string) =>
      `道具 ${id === "なし" ? "なし" : catalogDisplayName(catalog.items, id)}`,
  );
  result = result.replace(
    /天候 ([^/\s、:]+)/g,
    (_, id: string) => `天候 ${weatherLabel(id)}`,
  );
  result = result.replaceAll("floor(", "切り捨て(");
  return result.replace(/\b(?!HP\b)[A-Za-z][A-Za-z0-9_-]*\b/g, missingName);
}

export function presentationDetail(
  line: string,
  catalog: PresentationCatalog,
): string {
  const normalized = line.trim();
  if (normalized.startsWith("補正内訳（"))
    return correctionLabel(normalized, catalog);
  const exact = labelFrom(detailLabels, normalized);
  if (exact) return exact;
  const masterCritical = normalized.match(
    /^Master critical probability (.+); no additional critical effects$/,
  );
  if (masterCritical)
    return `マスター急所率 ${masterCritical[1]}。追加の急所効果なし`;
  const independentCritical = normalized.match(
    /^Independent master critical probability (.+) and damage roll for every strike$/,
  );
  if (independentCritical)
    return `各打でマスター急所率 ${independentCritical[1]} とダメージ乱数を独立に判定します`;
  return "計算条件の詳細";
}

export function presentCalculationResult(
  result: CalculationResult,
  catalog: PresentationCatalog,
): CalculationResult {
  if (result.status === "unsupported")
    return { ...result, reason: presentationReason(result.reason) };
  if (result.status === "partial")
    return {
      ...result,
      assumptions: result.assumptions.map((line) =>
        presentationDetail(line, catalog),
      ),
      warnings: result.warnings.map((line) =>
        presentationDetail(line, catalog),
      ),
    };
  return result;
}

export function correctionInputLabel(
  draft: Pick<FreeDraft, "weather" | "terrain" | "attacker" | "defender">,
  catalog: PresentationCatalog,
): string {
  const ability = (id: string | null) =>
    id === null ? "なし" : catalogDisplayName(catalog.abilities, id);
  const item = (id: FreeDraft["attacker"]["state"]["itemId"]) =>
    id === null
      ? "なし"
      : typeof id === "string"
        ? catalogDisplayName(catalog.items, id)
        : "不明";
  return [
    `天候 ${weatherLabel(draft.weather)}`,
    `フィールド ${terrainLabel(draft.terrain)}`,
    `特性 ${ability(draft.attacker.state.abilityId)} → ${ability(draft.defender.state.abilityId)}`,
    `持ち物 ${item(draft.attacker.state.itemId)} → ${item(draft.defender.state.itemId)}`,
    `壁 ${screensLabel(draft.defender.screens)}`,
  ].join(" / ");
}
