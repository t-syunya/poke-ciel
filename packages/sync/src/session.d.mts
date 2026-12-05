import type { Build, TemporaryEnvelope } from "../../domain/src/index.ts";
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
  server: { resourceId: string; revision: number; payload: unknown };
};
export type TemporaryConflictComparison = {
  token: string;
  baseline: TemporaryEnvelope;
  current: TemporaryEnvelope;
  operation: "create" | "edit" | "finish";
  payload: TemporaryEnvelope["payload"];
};
export class SyncSession {
  constructor(options?: {
    notify?: (state: SyncStatus) => void;
    onUnsafe?: () => void;
  });
  hide(): void;
  tick(): Promise<void>;
  enqueue(mutation: unknown): Promise<void>;
  loadBuild(resourceId: string): Promise<BuildDraft>;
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
  retryConflict(comparison: ConflictComparison): Promise<void>;
}
