import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import build from "../fixtures/domain/build-v1.json";

test("計算専用Workerで一括処理・取消・再起動を行う", async ({ page }) => {
  const manifest = JSON.parse(
    readFileSync("apps/web/dist/.vite/manifest.json", "utf8"),
  );
  const entry = manifest["src/calculation.ts"].file as string;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "自由計算", exact: true })
    .click();
  const report = await page.evaluate(
    async ({ entry, build }) => {
      const { startMatchupWorker } = await import(
        /* @vite-ignore */ `/${entry}`
      );
      const versions = {
        rulesetId: "test",
        dataVersion: "fixture",
        engineVersion: "m02-v2",
      };
      const master = {
        dataVersion: "fixture",
        species: [],
        moves: [],
        types: [],
        rulesets: [
          {
            id: "test",
            verified: true,
            unsupported: [],
            species: [],
            items: [],
            minLevel: 50,
            maxLevel: 50,
            maxMoves: 4,
            maxPoints: 66,
            bannedCombinations: [],
          },
        ],
      };
      const state = {
        currentHp: null,
        ranks: {
          atk: 0,
          def: 0,
          spa: 0,
          spd: 0,
          spe: 0,
          accuracy: null,
          evasion: null,
        },
        status: "healthy",
        abilityId: null,
        itemId: null,
      };
      const screens = { reflect: false, lightScreen: false, auroraVeil: null };
      const request = (n: number) => ({
        protocolVersion: 1,
        requestId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
        revision: 0,
        versions: {
          ...versions,
          inferenceVersion: "fixture",
          metaVersion: null,
        },
        kind: "calculate",
        payload: {
          versions,
          attacker: build,
          defender: build,
          attackerState: state,
          defenderState: state,
          moveId: "synthetic",
          weather: null,
          terrain: null,
          attackerScreens: screens,
          defenderScreens: screens,
          critical: "unknown",
        },
      });
      const progress: number[] = [];
      const host = startMatchupWorker(master, versions, (done: number) =>
        progress.push(done),
      );
      try {
        const result = await host.run(
          Array.from({ length: 144 }, (_, n) => request(n)),
        );
        const cancelling = host.run([request(200), request(201)]);
        host.cancel();
        const cancelled = await cancelling;
        host.dispose();
        const restarted = startMatchupWorker(master, versions, () => {});
        try {
          const retry = await restarted.run([request(300)]);
          return {
            status: result.status,
            count: result.results.length,
            unsupported: result.results.every(
              (r: { status: string }) => r.status === "unsupported",
            ),
            progress: progress.slice(0, 145),
            cancelled: cancelled.status,
            retry: retry.status,
          };
        } finally {
          restarted.dispose();
        }
      } finally {
        host.dispose();
      }
    },
    { entry, build },
  );
  expect(report).toMatchObject({
    status: "completed",
    count: 144,
    unsupported: true,
    cancelled: "cancelled",
    retry: "completed",
  });
  expect(report.progress).toEqual(Array.from({ length: 145 }, (_, n) => n));
  expect(errors).toEqual([]);
});
