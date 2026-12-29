import { expect, it, vi } from "vitest";
import {
  collectionResourceSchema,
  individualSchema,
} from "../../../packages/domain/src/index";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import build from "../../../tests/fixtures/domain/build-v1.json";
import fixture from "../../../tests/fixtures/m04-catalog.json";
import { CollectionManager } from "./CollectionManager";

type Effect = () => undefined | (() => void);

function catalogEditorElement(
  node: unknown,
): { props: { onCatalogLoaded: (catalog: unknown) => void } } | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = catalogEditorElement(child);
      if (found) return found;
    }
    return;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return;
  const props = (node as { props?: Record<string, unknown> }).props;
  if (typeof props?.onCatalogLoaded === "function")
    return node as {
      props: { onCatalogLoaded: (catalog: unknown) => void };
    };
  return catalogEditorElement(props?.children);
}

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
  effects: [] as Effect[],
  dependencies: [] as (readonly unknown[])[],
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values))
      hooks.values[index] =
        typeof initial === "function" ? (initial as () => unknown)() : initial;
    const set = (next: unknown) => {
      hooks.values[index] =
        typeof next === "function"
          ? (next as (current: unknown) => unknown)(hooks.values[index])
          : next;
    };
    return [hooks.values[index], set];
  },
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = { current: initial };
    return hooks.values[index];
  },
  useEffect: (effect: Effect, dependencies: readonly unknown[] = []) => {
    hooks.effects.push(effect);
    hooks.dependencies.push(dependencies);
  },
}));

it("入力時の検査はメモでカタログを再取得せず、キャッシュを無効化した後の取得失敗で旧理由を消去する", async () => {
  hooks.values = [];
  hooks.cursor = 0;
  hooks.effects = [];
  hooks.dependencies = [];
  const individual = individualSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: {
      ...build,
      speciesId: "alpha",
      natureId: "hardy",
      abilityId: "pressure",
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      moves: ["tackle"],
    },
    boxId: null,
    memo: "",
  });
  const savedCatalog = {
    ...structuredClone(fixture),
    schemaVersion: 1 as const,
    status: "stale" as const,
  };
  const currentCatalog = {
    ...structuredClone(fixture),
    schemaVersion: 1 as const,
    status: "fresh" as const,
  };
  const alpha = currentCatalog.master.species.find(
    (species) => species.id === "alpha",
  );
  if (!alpha) throw new Error("alpha missing");
  alpha.abilities = [];
  const loadCatalog = vi.fn().mockResolvedValue(currentCatalog);
  loadCatalog.mockResolvedValueOnce(savedCatalog);
  const session = {
    generation: 1,
    loadCatalog,
  } as unknown as SyncSession;
  const onEditing = () => {};
  let previousDependencies: (readonly unknown[])[] = [];
  const cleanups: (() => void)[] = [];
  let rendered: unknown;
  const rerender = () => {
    hooks.cursor = 0;
    hooks.effects = [];
    hooks.dependencies = [];
    rendered = CollectionManager({ session, onEditing });
    hooks.effects.forEach((effect, index) => {
      const dependencies = hooks.dependencies[index] ?? [];
      const previous = previousDependencies[index];
      const unchanged =
        previous &&
        previous.length === dependencies.length &&
        dependencies.every((value, position) =>
          Object.is(value, previous[position]),
        );
      if (unchanged) return;
      cleanups[index]?.();
      delete cleanups[index];
      const cleanup = effect();
      if (cleanup) cleanups[index] = cleanup;
    });
    previousDependencies = hooks.dependencies;
  };

  rerender();
  hooks.values[4] = {
    resourceId: individual.id,
    revision: 0,
    payload: individual,
  };
  hooks.values[8] = "synthetic";
  hooks.values[10] = individual;
  rerender();
  await vi.waitFor(() =>
    expect(hooks.values[9]).toMatchObject({
      build: individual.build,
      rulesetId: "synthetic",
      stale: true,
    }),
  );
  expect(loadCatalog).toHaveBeenCalledTimes(1);

  for (const memo of ["あ", "あい", "あいう"]) {
    hooks.values[10] = {
      ...(hooks.values[10] as typeof individual),
      memo,
    };
    rerender();
  }
  expect(loadCatalog).toHaveBeenCalledTimes(1);

  const changed = collectionResourceSchema.parse(hooks.values[10]);
  if (changed.kind !== "individual") throw new Error("individual required");
  const changedBuild = { ...changed.build, level: 1 };
  hooks.values[10] = { ...changed, build: changedBuild };
  rerender();
  await vi.waitFor(() =>
    expect(hooks.values[9]).toMatchObject({ build: changedBuild }),
  );
  expect(loadCatalog).toHaveBeenCalledTimes(1);

  hooks.values[4] = {
    ...(hooks.values[4] as { resourceId: string; revision: number }),
    revision: 1,
  };
  rerender();
  await vi.waitFor(() =>
    expect(hooks.values[9]).toMatchObject({
      build: changedBuild,
      rulesetId: "synthetic",
      stale: false,
      violations: { abilityId: ["Ability unavailable"] },
    }),
  );
  expect(loadCatalog).toHaveBeenCalledTimes(2);

  const editor = catalogEditorElement(rendered);
  if (!editor) throw new Error("catalog editor missing");
  expect(hooks.values[9]).toMatchObject({
    violations: { abilityId: ["Ability unavailable"] },
  });
  const failure = Promise.reject(new Error("catalog unavailable"));
  loadCatalog.mockReturnValueOnce(failure);
  editor.props.onCatalogLoaded(currentCatalog);
  rerender();
  await expect(failure).rejects.toThrow("catalog unavailable");
  expect(loadCatalog).toHaveBeenCalledTimes(3);
  await vi.waitFor(() => expect(hooks.values[9]).toBeNull());
  expect(hooks.values[10]).toMatchObject({ build: changedBuild });
});
