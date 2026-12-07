import {
  type CalculationResult,
  type Context,
  contextSchema,
  type Infer,
  versionsSchema,
} from "../../domain/src/index";
import { calculateStats, type StatMaster } from "./stats";

/** Only M01-validated, hash-checked master data may enter this boundary. */
export type DamageMaster = Omit<StatMaster, "species"> & {
  dataVersion: string;
  species: (StatMaster["species"][number] & { types: string[] })[];
  moves: {
    id: string;
    type: string;
    category: string;
    basePower: number;
    accuracy?: number | true;
    critRatio?: number;
    willCrit?: boolean;
  }[];
  types: { id: string; effectiveness: Record<string, number> }[];
};
type Versions = Infer<typeof versionsSchema>;
// Explicit semantics: variable/multihit moves cannot become ordinary attacks
// just because their master entry happens to have a positive basePower.
const ordinary: Record<string, [string, string, number]> = {
  bodyslam: ["normal", "physical", 85],
  tackle: ["normal", "physical", 40],
  flamethrower: ["fire", "special", 90],
  surf: ["water", "special", 90],
  energyball: ["grass", "special", 90],
  bugbuzz: ["bug", "special", 90],
  thunderbolt: ["electric", "special", 90],
  icebeam: ["ice", "special", 90],
  psychic: ["psychic", "special", 90],
  psyshock: ["psychic", "special", 80],
  shadowball: ["ghost", "special", 80],
  earthquake: ["ground", "physical", 100],
  bodypress: ["fighting", "physical", 80],
  foulplay: ["dark", "physical", 95],
};
const fixed: Record<string, [string, string, number | "level"]> = {
  seismictoss: ["fighting", "physical", "level"],
  nightshade: ["ghost", "special", "level"],
  dragonrage: ["dragon", "special", 40],
  sonicboom: ["normal", "special", 20],
};
// Fixed two-hit moves with one accuracy check.
const doubleStrike: Record<string, [string, string, number]> = {
  doublekick: ["fighting", "physical", 30],
  doublehit: ["normal", "physical", 35],
};
// Ordinary 2–5-hit moves. Hit-count-changing abilities and items remain unsupported.
const variableStrike: Record<string, [string, string, number]> = {
  bulletseed: ["grass", "physical", 25],
  iciclespear: ["ice", "physical", 25],
  rockblast: ["rock", "physical", 25],
  armthrust: ["fighting", "physical", 15],
};
const hpScaled: Record<string, [string, string, number]> = {
  eruption: ["fire", "special", 150],
  waterspout: ["water", "special", 150],
};
const statusScaled: Record<string, [string, string, number]> = {
  facade: ["normal", "physical", 70],
};
const targetStatusScaled: Record<string, [string, string, number]> = {
  hex: ["ghost", "special", 65],
};
const targetHpScaled: Record<string, [string, string, number]> = {
  brine: ["water", "special", 65],
};
const supportedAbilities = [
  "pressure",
  "static",
  "immunity",
  "hugepower",
  "purepower",
  "guts",
  "adaptability",
  "technician",
  "blaze",
  "torrent",
  "overgrow",
  "swarm",
  "thickfat",
  "furcoat",
];
const lowHpTypes: Record<string, string> = {
  blaze: "fire",
  torrent: "water",
  overgrow: "grass",
  swarm: "bug",
};
const supportedItems = ["choiceband", "choicespecs", "lifeorb"];
const round = (n: number) => Math.ceil(n - 0.5);
const stage = (value: number, rank: number) =>
  Math.floor(value * (rank >= 0 ? (2 + rank) / 2 : 2 / (2 - rank)));

/** Conditional damage in singles. Unknown mechanics never receive neutral values. */
export function calculateDamage(
  master: DamageMaster,
  pinned: Versions,
  input: unknown,
): CalculationResult {
  return calculateDamageCore(master, pinned, input, false);
}

/** Internal per-strike adapter; retains move validation and per-hit rounding. */
export function calculateStrikeDamage(
  master: DamageMaster,
  pinned: Versions,
  input: unknown,
): CalculationResult {
  return calculateDamageCore(master, pinned, input, true);
}

function calculateDamageCore(
  master: DamageMaster,
  pinned: Versions,
  input: unknown,
  singleStrike: boolean,
): CalculationResult {
  const versions = versionsSchema.parse(pinned);
  const unsupported = (reason: string): CalculationResult => ({
    status: "unsupported",
    versions,
    reason,
  });
  let context: Context;
  try {
    context = contextSchema.parse(input);
  } catch {
    return unsupported("Invalid domain context");
  }
  if (
    master.dataVersion !== versions.dataVersion ||
    Object.entries(versions).some(
      ([key, value]) => context.versions[key as keyof Versions] !== value,
    )
  )
    return unsupported("Version mismatch; latest fallback is forbidden");
  const attacker = calculateStats(master, versions.rulesetId, context.attacker);
  const defender = calculateStats(master, versions.rulesetId, context.defender);
  if (attacker.status !== "success")
    return unsupported(attacker.reasons.join("; "));
  if (defender.status !== "success")
    return unsupported(defender.reasons.join("; "));
  if (!context.attacker.moves.includes(context.moveId))
    return unsupported("Move is not in attacker build");
  const move = master.moves.find((m) => m.id === context.moveId);
  const twoHits = Object.hasOwn(doubleStrike, context.moveId);
  const variableHits = Object.hasOwn(variableStrike, context.moveId);
  const scalesWithHp = Object.hasOwn(hpScaled, context.moveId);
  const scalesWithTargetHp = Object.hasOwn(targetHpScaled, context.moveId);
  const scalesWithStatus = Object.hasOwn(statusScaled, context.moveId);
  const scalesWithTargetStatus = Object.hasOwn(
    targetStatusScaled,
    context.moveId,
  );
  const standard = variableHits
    ? variableStrike[context.moveId]
    : twoHits
      ? doubleStrike[context.moveId]
      : scalesWithHp
        ? hpScaled[context.moveId]
        : scalesWithStatus
          ? statusScaled[context.moveId]
          : scalesWithTargetStatus
            ? targetStatusScaled[context.moveId]
            : scalesWithTargetHp
              ? targetHpScaled[context.moveId]
              : Object.hasOwn(ordinary, context.moveId)
                ? ordinary[context.moveId]
                : undefined;
  const constant = Object.hasOwn(fixed, context.moveId)
    ? fixed[context.moveId]
    : undefined;
  if (
    !move ||
    (!standard && !constant) ||
    (standard &&
      (move.type !== standard[0] ||
        move.category !== standard[1] ||
        move.basePower !== standard[2])) ||
    (constant &&
      (move.type !== constant[0] ||
        move.category !== constant[1] ||
        move.basePower !== 0))
  )
    return unsupported("Unsupported move semantics or master parameters");
  const a = context.attackerState;
  const d = context.defenderState;
  // Record mechanics at the point of application, rather than reconstructing
  // them in the UI. Branch labels survive unconditional distribution mixing.
  const corrections: string[] = [];
  const record = (detail: string) =>
    corrections.push(
      `補正内訳（${context.critical ? "急所" : "通常"}・各打）: ${detail}`,
    );
  let power = move.basePower;
  if (scalesWithTargetHp) {
    const hp = d.currentHp;
    const maxHp = defender.stats.hp;
    if (
      hp?.kind !== "exact" ||
      hp.value <= 0 ||
      hp.value > maxHp ||
      (hp.full !== null && hp.full !== (hp.value === maxHp)) ||
      hp.fainted === true
    )
      return unsupported(
        "Brine requires consistent, positive exact defender HP",
      );
    if (hp.value * 2 <= maxHp) {
      power *= 2;
      record("しおみず: 威力 ×2（相手HPが半分以下）");
    }
  }
  if (
    scalesWithStatus &&
    ["brn", "par", "psn", "tox"].includes(a.status ?? "")
  ) {
    power *= 2;
    record("からげんき: 威力 ×2（使用者の状態異常）");
  }
  if (scalesWithTargetStatus && d.status !== null && d.status !== "healthy") {
    power *= 2;
    record("たたりめ: 威力 ×2（相手の状態異常）");
  }
  if (scalesWithHp) {
    const hp = a.currentHp;
    const maxHp = attacker.stats.hp;
    if (
      hp?.kind !== "exact" ||
      hp.value <= 0 ||
      hp.value > maxHp ||
      (hp.full !== null && hp.full !== (hp.value === maxHp)) ||
      hp.fainted === true
    )
      return unsupported(
        "HP-scaled moves require consistent, positive exact HP",
      );
    power = Math.max(1, Math.floor((150 * hp.value) / maxHp));
    record(`HP依存威力: floor(150 × ${hp.value} / ${maxHp})、最低1 → ${power}`);
  }
  if (!singleStrike && (twoHits || variableHits) && context.critical !== false)
    return unsupported("Per-hit critical combinations are not supported");
  if (
    context.critical === "unknown" ||
    !["none", "sun", "rain", "sandstorm", "snow"].includes(
      context.weather ?? "",
    ) ||
    context.terrain !== "none" ||
    a.status === null ||
    d.status === null ||
    !supportedAbilities.includes(a.abilityId ?? "") ||
    !supportedAbilities.includes(d.abilityId ?? "") ||
    (a.itemId !== null &&
      (typeof a.itemId !== "string" || !supportedItems.includes(a.itemId))) ||
    (d.itemId !== null &&
      (typeof d.itemId !== "string" || !supportedItems.includes(d.itemId))) ||
    Object.values(context.defenderScreens).some((s) => s === null)
  )
    return unsupported("Unknown or unsupported ability, item, status or field");
  const speciesA = master.species.find(
    (s) => s.id === context.attacker.speciesId,
  );
  const speciesD = master.species.find(
    (s) => s.id === context.defender.speciesId,
  );
  const chart = master.types.find((t) => t.id === move.type);
  if (
    !speciesA?.types.length ||
    !speciesD?.types.length ||
    speciesA.types.length > 2 ||
    speciesD.types.length > 2 ||
    new Set(speciesD.types).size !== speciesD.types.length ||
    !chart ||
    speciesD.types.some(
      (t) => ![0, 0.5, 1, 2].includes(chart.effectiveness[t] ?? -1),
    )
  )
    return unsupported("Missing or invalid type chart");
  const effectiveness = speciesD.types.reduce(
    (factor, type) => factor * (chart.effectiveness[type] ?? Number.NaN),
    1,
  );
  const condition = context.critical ? "on-critical-hit" : "on-hit";
  const finish = (rolls: number[]): CalculationResult => {
    const counts = new Map<number, number>();
    for (const damage of rolls)
      counts.set(damage, (counts.get(damage) ?? 0) + 1 / rolls.length);
    if (!singleStrike && variableHits && effectiveness !== 0) {
      const single = new Map(counts);
      counts.clear();
      let previous = new Map([[0, 1]]);
      for (let hits = 1; hits <= 5; hits++) {
        const next = new Map<number, number>();
        for (const [sum, probability] of previous)
          for (const [damage, weight] of single) {
            const total = sum + damage;
            next.set(total, (next.get(total) ?? 0) + probability * weight);
          }
        previous = next;
        const countProbability = hits < 2 ? 0 : hits <= 3 ? 0.35 : 0.15;
        if (countProbability)
          for (const [damage, probability] of next)
            counts.set(
              damage,
              (counts.get(damage) ?? 0) + probability * countProbability,
            );
      }
    }
    return {
      status: "partial",
      versions,
      verified: false,
      distribution: {
        condition,
        outcomes: [...counts].map(([damage, probability]) => ({
          damage,
          probability,
        })),
      },
      assumptions: [
        ...corrections,
        "Single target in singles; no transformation or external effects",
        context.critical
          ? "Conditioned on a landed critical hit"
          : "Conditioned on a landed non-critical hit",
        "Secondary effects and subsequent battle-state changes are excluded",
        ...(scalesWithHp ? ["Power uses exact attacker HP at execution"] : []),
        ...(scalesWithStatus
          ? [
              "Power uses attacker status at execution; Facade ignores burn reduction",
            ]
          : []),
        ...(scalesWithTargetStatus
          ? ["Power uses defender status at execution"]
          : []),
        ...(scalesWithTargetHp
          ? ["Power uses exact defender HP at execution"]
          : []),
        ...(!singleStrike && variableHits
          ? [
              "Standard 2/3/4/5-hit probabilities 35/35/15/15 percent",
              "Hit count and independent per-strike damage rolls are independent; all strikes land without critical hits",
              "Total potential damage before HP capping; no intervening effects",
            ]
          : []),
        ...(!singleStrike && twoHits
          ? [
              "Both strikes land without critical hits, with independent damage rolls",
              "Total potential damage before HP capping; no intervening effects",
            ]
          : []),
      ],
      warnings: ["Not hardware-verified; do not exclude candidates"],
    };
  };
  if (effectiveness === 0) {
    corrections.length = 0;
    record("タイプ無効: ダメージ0。他のダメージ補正は適用しない");
    return finish([0]);
  }
  if (constant) {
    record(
      "固定ダメージ: タイプ無効のみ判定し、能力・天候・急所・壁などの倍率は適用しない",
    );
    return finish([
      constant[2] === "level" ? context.attacker.level : constant[2],
    ]);
  }
  let lowHpBoost = false;
  if (
    a.abilityId !== null &&
    Object.hasOwn(lowHpTypes, a.abilityId) &&
    lowHpTypes[a.abilityId] === move.type
  ) {
    const hp = a.currentHp;
    const maxHp = attacker.stats.hp;
    if (
      hp?.kind !== "exact" ||
      hp.value <= 0 ||
      hp.value > maxHp ||
      (hp.full !== null && hp.full !== (hp.value === maxHp)) ||
      hp.fainted === true
    )
      return unsupported(
        "Low-HP ability requires consistent, positive exact attacker HP",
      );
    lowHpBoost = hp.value * 3 <= maxHp;
  }
  // Test the resolved power (including HP scaling), once per strike.
  // Fixed-damage moves returned above never receive a base-power modifier.
  if (a.abilityId === "technician" && power <= 60) {
    power = Math.max(1, round(power * 1.5));
    record(`テクニシャン: 威力 ×1.5、五捨五超入 → ${power}`);
  }
  const physical = move.category === "physical";
  // These moves change the raw stat and rank source, while attack modifiers,
  // burn, STAB and screens still belong to the user and damage category.
  const attackKey =
    context.moveId === "bodypress" ? "def" : physical ? "atk" : "spa";
  const attackSource = context.moveId === "foulplay" ? defender : attacker;
  const attackState = context.moveId === "foulplay" ? d : a;
  // Psyshock changes the defending stat, not its special damage category.
  const defenseKey = physical || context.moveId === "psyshock" ? "def" : "spd";
  const attackRank = attackState.ranks[attackKey];
  const defenseRank = d.ranks[defenseKey];
  if (attackRank === null || defenseRank === null)
    return unsupported("Unknown attacking or defending rank");
  let attack = stage(
    attackSource.stats[attackKey],
    context.critical ? Math.max(0, attackRank) : attackRank,
  );
  record(
    `攻撃参照: ${context.moveId === "foulplay" ? "相手" : "使用者"} ${attackKey}、ランク ${attackRank} → ${context.critical ? Math.max(0, attackRank) : attackRank}、適用後 ${attack}`,
  );
  // Chain exact factors before rounding the attacking stat once.
  let attackModifier = 1;
  if (d.abilityId === "thickfat" && ["fire", "ice"].includes(move.type)) {
    attackModifier *= 0.5;
    record("あついしぼう: 攻撃補正 ×0.5");
  }
  if (lowHpBoost) {
    attackModifier *= 1.5;
    record(`特性 ${a.abilityId}: HPが1/3以下、攻撃補正 ×1.5`);
  }
  if (physical && ["hugepower", "purepower"].includes(a.abilityId ?? "")) {
    attackModifier *= 2;
    record(`特性 ${a.abilityId}: 攻撃補正 ×2`);
  }
  const guts = a.abilityId === "guts" && a.status !== "healthy";
  if (physical && guts) {
    attackModifier *= 1.5;
    record("こんじょう: 攻撃補正 ×1.5、やけどによる半減なし");
  }
  if (
    (physical && a.itemId === "choiceband") ||
    (!physical && a.itemId === "choicespecs")
  ) {
    attackModifier *= 1.5;
    record(`道具 ${a.itemId}: 攻撃補正 ×1.5`);
  }
  attack = Math.max(1, round(attack * attackModifier));
  record(
    `攻撃補正: 特性 ${a.abilityId} / 相手特性 ${d.abilityId} / 道具 ${a.itemId ?? "なし"}、合成倍率 ×${attackModifier}、五捨五超入 → ${attack}`,
  );
  let defense = stage(
    defender.stats[defenseKey],
    context.critical ? Math.min(0, defenseRank) : defenseRank,
  );
  record(
    `防御参照: 相手 ${defenseKey}、ランク ${defenseRank} → ${context.critical ? Math.min(0, defenseRank) : defenseRank}、適用後 ${defense}`,
  );
  // Weather boosts the selected defending stat, even on critical hits.
  // Psyshock targets Defense, so it receives snow's boost but not sand's.
  if (
    (context.weather === "sandstorm" &&
      speciesD.types.includes("rock") &&
      defenseKey === "spd") ||
    (context.weather === "snow" &&
      speciesD.types.includes("ice") &&
      defenseKey === "def")
  ) {
    defense = Math.max(1, round(defense * 1.5));
    record(`天候 ${context.weather}: 防御能力 ×1.5、五捨五超入 → ${defense}`);
  }
  // Weather rounds before ability modifiers, including Fur Coat.
  if (d.abilityId === "furcoat" && defenseKey === "def") {
    defense *= 2;
    record(`ファーコート: 防御 ×2 → ${defense}`);
  }
  let base =
    Math.floor(
      Math.floor(
        ((Math.floor((2 * context.attacker.level) / 5) + 2) * power * attack) /
          defense,
      ) / 50,
    ) + 2;
  if (move.type === "fire" || move.type === "water") {
    if (context.weather === "sun") {
      base = round(base * (move.type === "fire" ? 1.5 : 0.5));
      record(
        `晴れ: 基礎ダメージ ×${move.type === "fire" ? 1.5 : 0.5}、五捨五超入 → ${base}`,
      );
    }
    if (context.weather === "rain") {
      base = round(base * (move.type === "water" ? 1.5 : 0.5));
      record(
        `雨: 基礎ダメージ ×${move.type === "water" ? 1.5 : 0.5}、五捨五超入 → ${base}`,
      );
    }
  }
  if (context.critical) base = Math.floor(base * 1.5);
  record(
    `基礎ダメージ: 威力 ${power} / 攻撃 ${attack} / 防御 ${defense}、天候 ${context.weather}、急所 ${context.critical ? "×1.5" : "なし"}、適用後 ${base}`,
  );
  const screen =
    context.defenderScreens.auroraVeil ||
    (physical
      ? context.defenderScreens.reflect
      : context.defenderScreens.lightScreen);
  // Screens and Life Orb are final modifiers. Chain their fixed-point factors
  // before rounding damage once; 5324/4096 is not exactly 1.3.
  let finalModifier = screen && !context.critical ? 2048 : 4096;
  if (a.itemId === "lifeorb")
    finalModifier = Math.floor((finalModifier * 5324 + 2048) / 4096);
  record(
    `乱数: 85〜100の16通り / タイプ一致 ×${speciesA.types.includes(move.type) ? (a.abilityId === "adaptability" ? 2 : 1.5) : 1} / タイプ相性 ×${effectiveness}`,
  );
  record(
    `やけど ×${physical && a.status === "brn" && !guts && !scalesWithStatus ? 0.5 : 1} / 壁 ${screen ? (context.critical ? "急所で無視" : "×0.5（重複なし）") : "なし"} / いのちのたま ${a.itemId === "lifeorb" ? "5324/4096" : "なし"}、最終合成倍率 ${finalModifier}/4096`,
  );
  const rolls = Array.from({ length: 16 }, (_, index) => {
    let damage = Math.floor((base * (85 + index)) / 100);
    if (speciesA.types.includes(move.type))
      damage = round(damage * (a.abilityId === "adaptability" ? 2 : 1.5));
    damage = Math.floor(damage * effectiveness);
    if (physical && a.status === "brn" && !guts && !scalesWithStatus)
      damage = round(damage / 2);
    damage = round((damage * finalModifier) / 4096);
    // Champions truncates each strike to 16 bits after minimum damage.
    return Math.max(1, damage) % 65536;
  });
  // Round each strike before convolving the two independent 16-roll branches.
  return finish(
    !singleStrike && twoHits
      ? rolls.flatMap((x) => rolls.map((y) => x + y))
      : rolls,
  );
}
