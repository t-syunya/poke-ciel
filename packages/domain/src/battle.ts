import { captureParty } from "./collection.ts";
import {
  type Build,
  buildSchema,
  type CollectionResource,
  type Context,
  contextSchema,
  type Party,
  pokemonStateSchema,
  type RevealedInfo,
  revealedInfoSchema,
  type Schema,
  showdownIdSchema,
  type UUID,
  utcSchema,
  uuidSchema,
  versionsSchema,
} from "./index.ts";

export type Selection = {
  status: "unknown" | "selected" | "not-selected";
  order: number | null;
};
export type BattleMember = {
  id: UUID;
  speciesId: Build["speciesId"];
  // The registered identity is retained inside this detached start copy.
  // It is never used as the identity of the combatant.
  startBuild: Build | null;
  selection: Selection;
  revealed: RevealedInfo;
};
export type BattleState = {
  activeSlots: { own: UUID[]; opponent: UUID[] };
  pokemon: {
    pokemonId: UUID;
    maxHp: number | null;
    state: Context["attackerState"];
  }[];
  weather: Context["weather"];
  terrain: Context["terrain"];
  screens: {
    own: Context["attackerScreens"];
    opponent: Context["defenderScreens"];
  };
};
export type BattleResult = {
  outcome: "win" | "loss" | "draw" | "unknown";
  reason: string;
  tags: string[];
  memo: string;
  finishedAt: string;
};
export type Battle = {
  schemaVersion: 1;
  kind: "battle";
  id: UUID;
  revision: number;
  startedAt: string;
  status: "preparing" | "active" | "finished";
  versions: Context["versions"];
  partyId: UUID;
  partyRevision: number;
  own: (BattleMember | null)[];
  opponent: (BattleMember | null)[];
  latest: BattleState | null;
  result: BattleResult | null;
};

const invalid = (): never => {
  throw new TypeError("Invalid battle input");
};
function record(input: unknown, keys: string[]) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return invalid();
  const value = input as Record<string, unknown>;
  if (
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  )
    return invalid();
  return value;
}
function integer(input: unknown, max = Number.MAX_SAFE_INTEGER) {
  if (
    typeof input !== "number" ||
    !Number.isSafeInteger(input) ||
    input < 0 ||
    input > max
  )
    return invalid();
  return input;
}
function text(input: unknown, max: number) {
  if (typeof input !== "string" || input.length > max) return invalid();
  return input;
}
function choice<const T extends string>(input: unknown, values: readonly T[]) {
  if (typeof input !== "string" || !values.includes(input as T))
    return invalid();
  return input as T;
}
function list<T>(input: unknown, parse: (value: unknown) => T): T[] {
  if (!Array.isArray(input)) return invalid();
  return Array.from(input, parse);
}
const identity = (id: string) => id.toLowerCase();
function unique(values: string[]) {
  if (new Set(values.map(identity)).size !== values.length) invalid();
}
const sides = ["own", "opponent"] as const;
export type BattleSide = (typeof sides)[number];

export function parseSelection(input: unknown): Selection {
  const value = record(input, ["status", "order"]);
  const status = choice(value.status, ["unknown", "selected", "not-selected"]);
  const order = value.order === null ? null : integer(value.order, 3);
  if (order === 0 || (status !== "selected" && order !== null)) invalid();
  return { status, order };
}
function parseMember(input: unknown): BattleMember | null {
  if (input === null) return null;
  const value = record(input, [
    "id",
    "speciesId",
    "startBuild",
    "selection",
    "revealed",
  ]);
  const id = uuidSchema.parse(value.id);
  const speciesId = showdownIdSchema.parse(value.speciesId);
  const startBuild =
    value.startBuild === null ? null : buildSchema.parse(value.startBuild);
  const revealed = revealedInfoSchema.parse(value.revealed);
  if (
    revealed.pokemonId !== id ||
    revealed.moves.length > 4 ||
    (startBuild !== null &&
      (startBuild.speciesId !== speciesId || startBuild.moves.length > 4))
  )
    invalid();
  unique(revealed.moves);
  if (startBuild) unique(startBuild.moves);
  return {
    id,
    speciesId,
    startBuild,
    revealed,
    selection: parseSelection(value.selection),
  };
}
function parseSlots(input: unknown) {
  const slots = list(input, parseMember);
  if (slots.length !== 6) invalid();
  const selected = slots.flatMap((slot) =>
    slot?.selection.status === "selected" ? [slot] : [],
  );
  if (selected.length > 3) invalid();
  const orders = selected.flatMap((slot) =>
    slot.selection.order === null ? [] : [slot.selection.order],
  );
  if (new Set(orders).size !== orders.length) invalid();
  return slots;
}
function parseState(input: unknown, members: BattleMember[]): BattleState {
  const value = record(input, [
    "activeSlots",
    "pokemon",
    "weather",
    "terrain",
    "screens",
  ]);
  const active = record(value.activeSlots, [...sides]);
  const activeSlots = {
    own: list(active.own, uuidSchema.parse),
    opponent: list(active.opponent, uuidSchema.parse),
  };
  if (activeSlots.own.length > 1 || activeSlots.opponent.length > 1) invalid();
  const pokemon = list(value.pokemon, (raw) => {
    const entry = record(raw, ["pokemonId", "maxHp", "state"]);
    const pokemonId = uuidSchema.parse(entry.pokemonId);
    const maxHp = entry.maxHp === null ? null : integer(entry.maxHp);
    if (maxHp === 0) invalid();
    const state = pokemonStateSchema.parse(entry.state);
    const hp = state.currentHp;
    // A numerical HP assertion requires an explicit maximum. Percent HP does
    // not manufacture a maximum or turn an unknown build into a known one.
    if (hp && hp.kind !== "rounded-percent") {
      const upper = hp.kind === "approximate" ? hp.max : hp.value;
      if (maxHp === null || upper > maxHp) invalid();
    }
    return { pokemonId, maxHp, state };
  });
  unique(pokemon.map((row) => row.pokemonId));
  if (
    pokemon.length !== members.length ||
    members.some(
      (member) => !pokemon.some((entry) => entry.pokemonId === member.id),
    )
  )
    invalid();
  // Reuse the existing strict field/screen parser without exposing a new
  // permissive object parser or accepting arbitrary temporary information.
  const screens = record(value.screens, [...sides]);
  const parseScreens = (raw: unknown): Context["attackerScreens"] => {
    const screen = record(raw, ["reflect", "lightScreen", "auroraVeil"]);
    for (const flag of Object.values(screen))
      if (flag !== null && typeof flag !== "boolean") invalid();
    return screen as Context["attackerScreens"];
  };
  return {
    activeSlots,
    pokemon,
    weather:
      value.weather === null ? null : showdownIdSchema.parse(value.weather),
    terrain:
      value.terrain === null ? null : showdownIdSchema.parse(value.terrain),
    screens: {
      own: parseScreens(screens.own),
      opponent: parseScreens(screens.opponent),
    },
  };
}
function parseResult(input: unknown): BattleResult {
  const value = record(input, [
    "outcome",
    "reason",
    "tags",
    "memo",
    "finishedAt",
  ]);
  const tags = list(value.tags, (tag) => {
    const result = text(tag, 100);
    return result.trim() ? result : invalid();
  });
  if (tags.length > 20) invalid();
  unique(tags);
  return {
    outcome: choice(value.outcome, ["win", "loss", "draw", "unknown"]),
    reason: text(value.reason, 500),
    tags,
    memo: text(value.memo, 2000),
    finishedAt: utcSchema.parse(value.finishedAt),
  };
}

/** Strict keys ensure observations, inference and virtual assumptions cannot be
 * silently retained in the long-lived projection. Parsing always detaches. */
export const battleSchema: Schema<Battle> = {
  parse(input) {
    const value = record(input, [
      "schemaVersion",
      "kind",
      "id",
      "revision",
      "startedAt",
      "status",
      "versions",
      "partyId",
      "partyRevision",
      "own",
      "opponent",
      "latest",
      "result",
    ]);
    if (value.schemaVersion !== 1 || value.kind !== "battle") invalid();
    const own = parseSlots(value.own);
    const opponent = parseSlots(value.opponent);
    const members = [...own, ...opponent].filter(
      (slot): slot is BattleMember => slot !== null,
    );
    const id = uuidSchema.parse(value.id);
    const partyId = uuidSchema.parse(value.partyId);
    const registeredIds = own.flatMap((slot) =>
      slot?.startBuild ? [slot.startBuild.id] : [],
    );
    unique([id, partyId, ...members.map((member) => member.id)]);
    if (
      members.some((member) =>
        registeredIds.map(identity).includes(identity(member.id)),
      )
    )
      invalid();
    if (
      own.some((slot) => slot && !slot.startBuild) ||
      opponent.some((slot) => slot?.startBuild)
    )
      invalid();
    const status = choice(value.status, ["preparing", "active", "finished"]);
    const result = value.result === null ? null : parseResult(value.result);
    const latest =
      value.latest === null ? null : parseState(value.latest, members);
    const startedAt = utcSchema.parse(value.startedAt);
    if (
      (status === "finished"
        ? !result || latest !== null
        : result !== null || latest === null) ||
      (result && Date.parse(result.finishedAt) < Date.parse(startedAt))
    )
      invalid();
    if (latest) {
      for (const side of sides)
        if (
          latest.activeSlots[side].some(
            (activeId) =>
              !{ own, opponent }[side].some(
                (member) => member?.id === activeId,
              ),
          )
        )
          invalid();
    }
    return {
      schemaVersion: 1,
      kind: "battle",
      id,
      revision: integer(value.revision),
      startedAt,
      status,
      versions: versionsSchema.parse(value.versions),
      partyId,
      partyRevision: integer(value.partyRevision),
      own,
      opponent,
      latest,
      result,
    };
  },
};

const unknownSelection = (): Selection => ({ status: "unknown", order: null });
function member(
  id: string,
  speciesId: Build["speciesId"],
  build: Build | null,
): BattleMember {
  const pokemonId = uuidSchema.parse(id);
  return {
    id: pokemonId,
    speciesId,
    startBuild: build,
    selection: unknownSelection(),
    revealed: {
      schemaVersion: 1,
      revision: 0,
      pokemonId,
      moves: [],
      abilityId: null,
      itemId: { kind: "unknown" },
    },
  };
}
function initialState(pokemonId: UUID): BattleState["pokemon"][number] {
  return {
    pokemonId,
    maxHp: null,
    state: {
      currentHp: null,
      ranks: {
        atk: null,
        def: null,
        spa: null,
        spd: null,
        spe: null,
        accuracy: null,
        evasion: null,
      },
      status: null,
      abilityId: null,
      itemId: { kind: "unknown" },
    },
  };
}
export function prepareBattle(
  party: Party,
  resources: readonly CollectionResource[],
  versions: Context["versions"],
  checkTeam: Parameters<typeof captureParty>[3],
  options: { id: string; startedAt: string; nextPokemonId: () => string },
): Battle {
  const captured = captureParty(party, resources, versions, checkTeam);
  if (captured.status !== "ready") throw new TypeError("Legal party required");
  const own = captured.snapshot.slots.map((build) =>
    build ? member(options.nextPokemonId(), build.speciesId, build) : null,
  );
  const screens = { reflect: null, lightScreen: null, auroraVeil: null };
  return battleSchema.parse({
    schemaVersion: 1,
    kind: "battle",
    id: options.id,
    revision: 0,
    startedAt: options.startedAt,
    status: "preparing",
    versions: captured.snapshot.versions,
    partyId: captured.snapshot.partyId,
    partyRevision: captured.snapshot.partyRevision,
    own,
    opponent: Array(6).fill(null),
    result: null,
    latest: {
      activeSlots: { own: [], opponent: [] },
      pokemon: own.flatMap((slot) => (slot ? [initialState(slot.id)] : [])),
      weather: null,
      terrain: null,
      screens: { own: screens, opponent: screens },
    },
  });
}
export function checkBattleStart<
  Result extends { status: string; reasons: string[] },
>(
  input: unknown,
  checkTeam: (rulesetId: string, builds: Build[]) => Result,
): Result {
  const battle = battleSchema.parse(input);
  const builds = battle.own.flatMap((slot) =>
    slot?.startBuild ? [slot.startBuild] : [],
  );
  return checkTeam(battle.versions.rulesetId, structuredClone(builds));
}
function editable(input: unknown) {
  const battle = battleSchema.parse(input);
  if (battle.status === "finished") throw new TypeError("Battle finished");
  return battle;
}
export function setOpponent(
  input: unknown,
  slot: number,
  speciesId: string | null,
  newId: string,
): Battle {
  const battle = editable(input);
  integer(slot, 5);
  const old = battle.opponent[slot];
  if (old && battle.latest) {
    battle.latest.pokemon = battle.latest.pokemon.filter(
      (row) => row.pokemonId !== old.id,
    );
    battle.latest.activeSlots.opponent =
      battle.latest.activeSlots.opponent.filter((id) => id !== old.id);
  }
  const next =
    speciesId === null
      ? null
      : member(newId, showdownIdSchema.parse(speciesId), null);
  battle.opponent[slot] = next;
  if (next && battle.latest) battle.latest.pokemon.push(initialState(next.id));
  return battleSchema.parse(battle);
}
export function setSelection(
  input: unknown,
  side: BattleSide,
  pokemonId: string,
  selection: Selection,
): Battle {
  const battle = editable(input);
  choice(side, sides);
  const target = battle[side].find((slot) => slot?.id === pokemonId);
  if (!target) return invalid();
  target.selection = parseSelection(selection);
  return battleSchema.parse(battle);
}
export function setLatestState(input: unknown, state: BattleState): Battle {
  return battleSchema.parse({ ...editable(input), latest: state });
}
export function activateBattle(input: unknown): Battle {
  return battleSchema.parse({ ...editable(input), status: "active" });
}
export function revealBattleInfo(input: unknown, info: RevealedInfo): Battle {
  const battle = editable(input);
  const target = [...battle.own, ...battle.opponent].find(
    (slot) => slot?.id === info.pokemonId,
  );
  if (!target) return invalid();
  target.revealed = info;
  return battleSchema.parse(battle);
}
/** This is a terminal projection. Temporary information has a separate server
 * lifecycle; finishing this value does not claim to finish that lifecycle. */
export function finishBattle(input: unknown, result: BattleResult): Battle {
  const battle = editable(input);
  return battleSchema.parse({
    ...battle,
    status: "finished",
    latest: null,
    result,
  });
}

/** Build a calculation input using explicit assumptions. The supplied builds
 * belong only to this calculation; no operation promotes them to revealed facts. */
export function battleContext(
  input: unknown,
  attackerId: string,
  defenderId: string,
  assumptions: {
    attacker: Build;
    defender: Build;
    moveId: string;
    critical: boolean;
  },
): Context {
  const battle = editable(input);
  const find = (id: string) => {
    const own = battle.own.find((slot) => slot?.id === id);
    const target = own ?? battle.opponent.find((slot) => slot?.id === id);
    const current = battle.latest?.pokemon.find((row) => row.pokemonId === id);
    if (!target || !current) return invalid();
    return {
      target,
      current,
      side: own ? ("own" as const) : ("opponent" as const),
    };
  };
  const attacker = find(attackerId);
  const defender = find(defenderId);
  if (attacker.side === defender.side) return invalid();
  for (const [selected, build] of [
    [attacker, assumptions.attacker],
    [defender, assumptions.defender],
  ] as const)
    if (selected.target.speciesId !== build.speciesId) return invalid();
  return contextSchema.parse({
    versions: battle.versions,
    attacker: { ...assumptions.attacker, id: attacker.target.id },
    defender: { ...assumptions.defender, id: defender.target.id },
    attackerState: attacker.current.state,
    defenderState: defender.current.state,
    attackerScreens: battle.latest?.screens[attacker.side],
    defenderScreens: battle.latest?.screens[defender.side],
    weather: battle.latest?.weather,
    terrain: battle.latest?.terrain,
    moveId: assumptions.moveId,
    critical: assumptions.critical,
  });
}
