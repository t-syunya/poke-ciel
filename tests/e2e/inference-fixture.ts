import { createHash } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { encode } from "../../packages/master/src/catalog.mjs";
import { normalizeSynthetic } from "../../packages/meta/src/index";
import build from "../fixtures/domain/build-v1.json";
import catalog from "../fixtures/m04-catalog.json";

/** Synthetic HTTP authority; the product inference Worker is never mocked. */
export async function prepareInference(
  page: Page,
  checkExpiry = false,
  retainedMeta = false,
  expandCandidates = false,
  forceCutoff = false,
  { verifiedObservation = false }: { verifiedObservation?: boolean } = {},
) {
  const responseCatalog = forceCutoff ? structuredClone(catalog) : catalog;
  if (forceCutoff) {
    const alpha = responseCatalog.master.species.find(
      ({ id }) => id === "alpha",
    );
    const template = responseCatalog.master.moves.find(
      ({ id }) => id === "tackle",
    );
    if (!alpha || !template)
      throw new Error("Missing inference fixture entries");
    const extraMoves = ["doubleedge", "quickattack"].map((id) => ({
      ...template,
      id,
    }));
    const extraMoveIds = extraMoves.map(({ id }) => id);
    alpha.learnset = [...alpha.learnset, ...extraMoveIds].sort();
    alpha.moves = [...alpha.moves, ...extraMoveIds].sort();
    responseCatalog.master.moves = [
      ...responseCatalog.master.moves,
      ...extraMoves,
    ].sort((a, b) => a.id.localeCompare(b.id));
    responseCatalog.sha256 = createHash("sha256")
      .update(encode(responseCatalog.master))
      .digest("hex");
  }
  const now = Date.now();
  const battleId = "11111111-1111-4111-8111-111111111111";
  const ownerId = "m07-product";
  const expiresAt = new Date(
    now + (checkExpiry ? 60_000 : 600_000),
  ).toISOString();
  const state = {
    currentHp: null,
    ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 },
    status: "healthy",
    abilityId: "pressure",
    itemId: null,
  };
  const screens = { reflect: false, lightScreen: false, auroraVeil: false };
  const candidate = expandCandidates
    ? {
        ...build,
        natureId: "hardy",
        statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
        stats: { hp: 155, atk: 100, def: 100, spa: 100, spd: 100, spe: 100 },
      }
    : build;
  const observation = {
    schemaVersion: 1,
    revision: 0,
    id: battleId,
    battleId,
    targetPokemonId: build.id,
    eventId: battleId,
    type: "damage",
    payload: {
      before: { kind: "exact", value: 100, full: null, fainted: null },
      after: { kind: "exact", value: 50, full: null, fainted: null },
    },
    context: {
      versions: {
        rulesetId: "synthetic",
        dataVersion: catalog.dataVersion,
        engineVersion: "m02-v2",
      },
      attacker: {
        ...candidate,
        speciesId: "alpha",
        moves: ["tackle"],
        abilityId: forceCutoff ? "pressure" : candidate.abilityId,
      },
      defender: {
        ...candidate,
        id: battleId,
        speciesId: "beta",
        abilityId: "pressure",
        moves: ["tackle"],
      },
      attackerState: state,
      defenderState: state,
      moveId: "tackle",
      weather: "none",
      terrain: "none",
      attackerScreens: screens,
      defenderScreens: screens,
      critical: false,
    },
    reliability: verifiedObservation ? "verified" : "unverified",
    enabled: true,
    expiresAt,
  };
  let authority: Record<string, unknown> = {
    schemaVersion: 1,
    battleId,
    ownerId,
    revision: 0,
    lastAcceptedEditAt: now,
    finishedAt: null,
    deletedAt: null,
    payload: observation,
  };
  const writes: Record<string, unknown>[] = [];
  const workers: string[] = [];
  page.on("worker", (worker) => workers.push(worker.url()));
  // Workerは実時計で計算するため、画面の時計も期限の検証までは進める。
  if (checkExpiry) await page.clock.install();
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: ownerId } }),
  );
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: responseCatalog }),
  );
  const metaVersion = "a".repeat(64);
  const metaRequests: string[] = [];
  await page.route(`**/api/temporary/${battleId}/meta?**`, (route) => {
    if (!retainedMeta) return route.fulfill({ status: 404, json: {} });
    metaRequests.push(route.request().url());
    // Keep serving the old reference even after expiry to test client gates.
    return route.fulfill({
      json: {
        status: "fresh",
        version: metaVersion,
        data: normalizeSynthetic(
          {
            showdownId: "alpha",
            format: "Singles",
            season: "Current",
            date: null,
            rows: [],
          },
          "alpha",
          {
            species: { alpha: "合成" },
            move: {},
            held_item: {},
            ability: {},
            stat_alignment: {},
            teammate: {},
          },
          now,
        ),
      },
    });
  });
  await page.route(`**/api/temporary/${battleId}`, (route) =>
    route.fulfill({ json: authority }),
  );
  await page.route(`**/api/temporary/${battleId}/sync`, async (route) => {
    const mutation = route.request().postDataJSON();
    writes.push(mutation);
    expect(mutation).toMatchObject({ operation: "edit", baseRevision: 0 });
    authority = { ...authority, revision: 1, payload: mutation.payload };
    await route.fulfill({ json: { id: battleId, revision: 1 } });
  });
  const open = async () => {
    await page
      .getByRole("region", { name: "対戦の一時情報", exact: true })
      .getByLabel("対戦ID", { exact: true })
      .fill(battleId);
    await page
      .getByRole("button", { name: "一時情報を確認", exact: true })
      .click();
  };
  return {
    open,
    writes,
    workers,
    observation,
    expiresAt,
    metaVersion,
    metaRequests,
  };
}
