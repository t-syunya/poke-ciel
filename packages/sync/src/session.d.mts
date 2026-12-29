import type {
  Build,
  CollectionResource,
  Context,
  TemporaryEnvelope,
} from "../../domain/src/index.ts";
import type { Battle } from "../../domain/src/battle.ts";
import type { HistoryFilter } from "../../history/src/search.ts";
type DeepReadonly<Value> = {
  readonly [Key in keyof Value]: DeepReadonly<Value[Key]>;
};
export type BattleDraft = {
  resourceId: string;
  revision: number;
  payload: Battle;
};
export type CollectionDraft = {
  resourceId: string;
  revision: number;
  payload: CollectionResource;
};
export type BuildDraft = {
  resourceId: string;
  revision: number;
  payload: Build;
};
export type SyncStatus = {
  status: "ready" | "signed_out" | "offline";
  pending?: number;
  conflicts?: number;
  blocked?: number;
};
export type ConflictComparison = {
  mutationId: string;
  operation?: "create" | "trash" | "restore";
  local: unknown;
  server: { resourceId: string; revision: number; payload: unknown } | null;
  deleted: boolean | null;
  httpStatus: number;
};
export type CollectionOperationComparison = {
  mutationId: string;
  operation: "create" | "trash" | "restore";
  local: CollectionResource;
  server: CollectionDraft | BuildDraft | null;
  httpStatus: number;
  deleted: boolean | null;
};
export type BattleOperationComparison = {
  mutationId: string;
  operation: "create" | "trash" | "restore";
  local: Battle;
  server: BattleDraft | null;
  httpStatus: number;
  deleted: boolean | null;
};
export type ResourceOperationComparison =
  | CollectionOperationComparison
  | BattleOperationComparison;
export type TemporaryConflictComparison = {
  token: string;
  baseline: TemporaryEnvelope;
  current: TemporaryEnvelope;
  operation: "create" | "edit" | "finish";
  payload: TemporaryEnvelope["payload"];
};
export class SyncSession {
  readonly generation: number;
  readonly owner: string | null;
  constructor(options?: {
    notify?: (state: SyncStatus) => void;
    onUnsafe?: () => void;
  });
  hide(): void;
  tick(): Promise<void>;
  loadCatalog(version?: string | null): Promise<{
    status: "fresh" | "stale";
    schemaVersion: 1;
    dataVersion: string;
    sha256: string;
    master: unknown;
  }>;
  listCalculationDraftVersions(): string[];
  loadCalculationDraft(dataVersion: string): {
    schemaVersion: 1;
    context: Context;
    defenderMoveId: string;
  } | null;
  saveCalculationDraft(input: unknown): void;
  enqueue(mutation: unknown): Promise<void>;
  loadBuild(resourceId: string): Promise<BuildDraft>;
  loadBattle(resourceId: string): Promise<BattleDraft>;
  restoreCloudBattle(resourceId: string): Promise<BattleDraft>;
  loadLocalBattle(resourceId: string): Promise<BattleDraft>;
  listLocalBattles(): Promise<
    {
      resourceId: string;
      status: "synced" | "trashed" | "pending" | "conflict" | "blocked";
      payload: Battle;
    }[]
  >;
  createBattle(input: unknown): Promise<void>;
  confirmBattleStart(input: unknown): Promise<void>;
  saveBattleLocally(draft: BattleDraft, input: unknown): Promise<void>;
  finishBattleTemporary(resourceId: string): Promise<boolean>;
  loadCollection(resourceId: string): Promise<CollectionDraft>;
  listLocalCollection(kind: CollectionResource["kind"]): Promise<
    {
      resourceId: string;
      status: "synced" | "trashed" | "pending" | "conflict" | "blocked";
      payload: CollectionResource;
    }[]
  >;
  searchHistory(
    filter?: HistoryFilter,
    signal?: AbortSignal,
  ): Promise<DeepReadonly<Battle[]>>;
  listTrashHistory(signal?: AbortSignal): Promise<DeepReadonly<Battle[]>>;
  importHistory(text: string): Promise<{
    imported: number;
    resourceIds: string[];
  }>;
  listCollection(
    kind: CollectionResource["kind"],
    cursor?: string | null,
    signal?: AbortSignal,
    onRestart?: () => void,
  ): Promise<{
    items: CollectionDraft[];
    nextCursor: string | null;
    restarted?: boolean;
  }>;
  saveCollection(draft: CollectionDraft, input: unknown): Promise<void>;
  loadLocalCollection(
    resourceId: string,
    kind: CollectionResource["kind"],
  ): Promise<CollectionDraft>;
  saveCollectionLocally(draft: CollectionDraft, input: unknown): Promise<void>;
  trashCollectionLocally(draft: CollectionDraft): Promise<void>;
  restoreCollectionLocally(
    resourceId: string,
    kind: CollectionResource["kind"],
  ): Promise<void>;
  createCollection(input: unknown): Promise<void>;
  trashCollection(draft: CollectionDraft): Promise<void>;
  restoreCollection(
    resourceId: string,
    kind: CollectionResource["kind"],
    expectedRevision?: number,
  ): Promise<void>;
  reconcileRestoreConflict(
    resourceId: string,
    kind: CollectionResource["kind"],
  ): Promise<Battle | CollectionResource | false>;
  loadTemporary(battleId: string): Promise<TemporaryEnvelope>;
  saveTemporary(
    battleId: string,
    operation: "create",
    payload: TemporaryEnvelope["payload"],
    expected?: undefined,
    onPersisted?: () => void,
  ): Promise<void>;
  saveTemporary(
    battleId: string,
    operation: "edit" | "finish",
    payload: TemporaryEnvelope["payload"] | undefined,
    expected: TemporaryEnvelope,
    onPersisted?: () => void,
  ): Promise<void>;
  retryTemporary(battleId: string): Promise<void>;
  compareTemporaryConflict(
    battleId: string,
  ): Promise<TemporaryConflictComparison | null>;
  cancelTemporaryComparison(): void;
  resolveTemporaryConflict(battleId: string, token: string): Promise<void>;
  adoptTemporaryConflict(battleId: string, token: string): Promise<void>;
  prepareTemporaryDiscard(battleId: string): Promise<string | null>;
  prepareRetiredTemporaryCreate(battleId: string): Promise<{
    token: string;
    reason: "expired" | "deleted";
  } | null>;
  cancelTemporaryDiscard(): void;
  discardTemporaryPending(battleId: string, token: string): Promise<void>;
  saveBuild(draft: BuildDraft, input: unknown): Promise<void>;
  conflicts(): Promise<ConflictComparison[]>;
  retryConflict(comparison: ConflictComparison, input?: unknown): Promise<void>;
  retryBattleConflict(
    comparison: ConflictComparison,
    input: unknown,
  ): Promise<void>;
  adoptBattleConflict(
    comparison: ConflictComparison,
    input: unknown,
    persist: (server: Battle) => Promise<void>,
  ): Promise<void>;
  recoverBattleConflict(
    comparison: ConflictComparison,
    input: unknown,
    recoveredAs: string,
    persist: (copy: Battle) => Promise<void>,
  ): Promise<void>;
  adoptConflict(
    comparison: ConflictComparison | ResourceOperationComparison,
    rescue?: unknown,
  ): Promise<void>;
  collectionOperationConflicts(): Promise<ResourceOperationComparison[]>;
  resolveCreateConflict(
    comparison: ResourceOperationComparison,
    input?: unknown,
  ): Promise<void>;
  retryCollectionOperation(
    comparison: CollectionOperationComparison,
  ): Promise<void>;
}
