export const DAY_MS: number;
export const TEMPORARY_MS: number;
export const ABANDONED_MS: number;
export type TemporaryDates = {
  lastAcceptedEditAt: number;
  finishedAt: number | null;
};
export function temporaryLifetime(
  record: TemporaryDates,
  now: number,
): {
  finishedAt: number;
  expiresAt: number;
  abandoned: boolean;
  expired: boolean;
  editable: boolean;
};
export function mayRestoreTemporary(
  snapshot: unknown,
  authority: unknown,
  now: number,
): boolean;
export function sweepTemporary<T extends TemporaryDates>(
  store: {
    listMetadata(): AsyncIterable<T> | Iterable<T>;
    expire(
      record: T,
      lifetime: ReturnType<typeof temporaryLifetime>,
      now: number,
    ): Promise<boolean>;
  },
  now: number,
): Promise<{ expired: number }>;
