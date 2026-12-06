import type {
  Build,
  CollectionResource,
  Context,
  TemporaryEnvelope,
} from "../../domain/src/index.ts";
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
  loadCalculationDraft(dataVersion: string): {
    schemaVersion: 1;
    context: Context;
    defenderMoveId: string;
  } | null;
  saveCalculationDraft(input: unknown): void;
  enqueue(mutation: unknown): Promise<void>;
  loadBuild(resourceId: string): Promise<BuildDraft>;
  loadCollection(resourceId: string): Promise<CollectionDraft>;
  listLocalCollection(kind: CollectionResource["kind"]): Promise<
    {
      resourceId: string;
      status: "synced" | "trashed" | "pending" | "conflict" | "blocked";
      payload: CollectionResource;
    }[]
  >;
  listCollection(
    kind: CollectionResource["kind"],
    cursor?: string | null,
  ): Promise<{ items: CollectionDraft[]; nextCursor: string | null }>;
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
  ): Promise<void>;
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
  adoptConflict(
    comparison: ConflictComparison | CollectionOperationComparison,
    rescue?: unknown,
  ): Promise<void>;
  collectionOperationConflicts(): Promise<CollectionOperationComparison[]>;
  resolveCreateConflict(
    comparison: CollectionOperationComparison,
    input?: unknown,
  ): Promise<void>;
  retryCollectionOperation(
    comparison: CollectionOperationComparison,
  ): Promise<void>;
}
