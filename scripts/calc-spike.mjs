import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

export const revisions = {
  calc: "a47b552c30c132c692c57e848691ffebaf17639b",
  showdown: "c06359d6f639525900f26cd90cefeb9761b74209",
};

// Only administrator-provided local sources; no installation or network.
function loader() {
  const cache = new Map();
  function load(filename) {
    const path = resolve(filename);
    if (cache.has(path)) return cache.get(path).exports;
    const source = readFileSync(path, "utf8");
    const module = { exports: {} };
    cache.set(path, module);
    const code = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText;
    const localRequire = (name) => {
      if (!name.startsWith("."))
        throw new Error(`Unexpected source dependency: ${name}`);
      const base = resolve(dirname(path), name);
      for (const candidate of [`${base}.ts`, `${base}/index.ts`]) {
        try {
          return load(candidate);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
      throw new Error(`Missing local module: ${name}`);
    };
    vm.runInThisContext(`(function(require,module,exports){${code}\n})`, {
      filename: path,
    })(localRequire, module, module.exports);
    return module.exports;
  }
  return load;
}

export function distribution(rolls) {
  if (
    !Array.isArray(rolls) ||
    rolls.length !== 16 ||
    Array.from(rolls).some((n) => !Number.isInteger(n) || n < 0)
  ) {
    throw new Error(
      `Expected sixteen nonnegative integer damage rolls: ${JSON.stringify(rolls)}`,
    );
  }
  const counts = new Map();
  for (const damage of rolls) counts.set(damage, (counts.get(damage) ?? 0) + 1);
  return [...counts].map(([damage, count]) => ({
    damage,
    probability: count / 16,
  }));
}

export function compare(calc, showdown) {
  return JSON.stringify(calc) === JSON.stringify(showdown)
    ? "supported"
    : "unsupported";
}

export function runSpike(root = "data/phase00-sources") {
  for (const [name, revision] of Object.entries(revisions)) {
    if (
      readFileSync(`${root}/${name}/UPSTREAM_COMMIT.txt`, "utf8").trim() !==
      revision
    ) {
      throw new Error(`Source revision mismatch: ${name}`);
    }
  }
  const load = loader();
  const calc = {
    ...load(`${root}/calc/calc/src/adaptable.ts`),
    ...load(`${root}/calc/calc/src/data/index.ts`),
  };
  const { Scripts } = load(`${root}/showdown/data/mods/champions/scripts.ts`);
  const { Natures } = load(`${root}/showdown/data/natures.ts`);
  const { Pokedex } = load(`${root}/showdown/data/pokedex.ts`);
  const { Moves } = load(`${root}/showdown/data/moves.ts`);
  const { Moves: ChampionMoves } = load(
    `${root}/showdown/data/mods/champions/moves.ts`,
  );
  const gen = calc.Generations.get(0);
  const trunc = (n, bits = 32) => (n >>> 0) % 2 ** bits;
  const statRows = [];
  for (const stat of ["hp", "atk", "def", "spa", "spd", "spe"]) {
    for (const base of [1, 80, 100]) {
      for (const points of [0, 1, 31, 32]) {
        for (const nature of ["Hardy", "Adamant", "Modest"]) {
          const context = {
            trunc,
            ruleTable: new Set(),
            dex: { natures: { get: (name) => Natures[name.toLowerCase()] } },
          };
          const actual = calc.Stats.calcStat(
            gen,
            stat,
            base,
            31,
            points,
            50,
            nature,
          );
          const expected = Scripts.statModify.call(
            context,
            { [stat]: base },
            { evs: { [stat]: points }, nature },
            stat,
          );
          statRows.push({
            stat,
            base,
            points,
            nature,
            calc: actual,
            showdown: expected,
            status: compare(actual, expected),
          });
        }
      }
    }
  }
  const scenarios = [
    { id: "physical", move: "Body Slam" },
    { id: "special-stab", move: "Flamethrower" },
    { id: "critical", move: "Flamethrower", critical: true },
    { id: "burn", move: "Body Slam", burn: true },
    { id: "points-max", move: "Flamethrower", points: 32 },
    { id: "rain", move: "Flamethrower", weather: "Rain" },
    { id: "champions-slash", move: "Slash" },
  ];
  const damageRows = scenarios.map((s) => {
    const attacker = new calc.Pokemon(gen, "Charizard", {
      ability: "Blaze",
      nature: "Hardy",
      evs: { atk: s.points ?? 0, spa: s.points ?? 0 },
      status: s.burn ? "brn" : "",
    });
    const defender = new calc.Pokemon(gen, "Snorlax", {
      ability: "Immunity",
      nature: "Hardy",
    });
    const move = new calc.Move(gen, s.move, { isCrit: s.critical ?? false });
    const result = calc.calculate(
      gen,
      attacker,
      defender,
      move,
      new calc.Field({ weather: s.weather }),
    );
    const physical = move.category === "Physical";
    // Controlled base input: inherited simulator getDamage/randomizer were not supplied.
    const statContext = {
      trunc,
      ruleTable: new Set(),
      dex: { natures: { get: (name) => Natures[name.toLowerCase()] } },
    };
    const statValue = (species, stat, points) =>
      Scripts.statModify.call(
        statContext,
        Pokedex[species].baseStats,
        { evs: { [stat]: points }, nature: "Hardy" },
        stat,
      );
    const moveId = s.move.toLowerCase().replaceAll(" ", "");
    const power = ChampionMoves[moveId]?.basePower ?? Moves[moveId].basePower;
    const baseDamage = Math.floor(
      Math.floor(
        (22 *
          power *
          statValue("charizard", physical ? "atk" : "spa", s.points ?? 0)) /
          statValue("snorlax", physical ? "def" : "spd", 0),
      ) / 50,
    );
    const expected = Array.from({ length: 16 }, (_, index) => {
      const battle = {
        trunc,
        gen: 9,
        clampIntRange: (n, min, max) => Math.max(min, Math.min(max, n)),
        modify: (n, modifier) => Math.ceil(n * modifier - 0.5),
        priorityEvent: (_event, _a, _d, _m, value) =>
          s.weather === "Rain" ? Math.ceil(value * 0.5 - 0.5) : value,
        runEvent: (_event, _a, _d, _m, value) => value,
        randomizer: (n) => Math.floor((n * (85 + index)) / 100),
      };
      const pokemon = {
        hasType: (type) => attacker.types.includes(type),
        getTypes: () => attacker.types,
        hasAbility: () => false,
        status: attacker.status,
      };
      const target = {
        getMoveHitData: () => ({ crit: s.critical ?? false }),
        runEffectiveness: () => 0,
      };
      return Scripts.actions.modifyDamage.call(
        { battle },
        baseDamage,
        pokemon,
        target,
        { type: move.type, category: move.category },
        true,
      );
    });
    const rolls = result.damage;
    return {
      ...s,
      calc: rolls,
      showdown: expected,
      distribution: distribution(rolls),
      status: compare(rolls, expected),
    };
  });
  return {
    revisions,
    oracle:
      "Champions statModify and actions.modifyDamage; controlled neutral event harness",
    statRows,
    damageRows,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const check = process.argv[2] === "--check";
  const report = runSpike(check ? undefined : process.argv[2]);
  if (check) {
    assert.deepEqual(
      report,
      JSON.parse(readFileSync("tests/fixtures/calc-spike.json", "utf8")),
    );
    process.stdout.write(
      "P00-04: source comparison matches recorded evidence\n",
    );
  } else {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
}
