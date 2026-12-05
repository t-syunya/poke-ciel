import { hpSchema } from "../../../packages/domain/src/index";

export type Hp = ReturnType<typeof hpSchema.parse>;
export type HpDraft = {
  kind: Hp["kind"];
  value: string;
  max: string;
  full: "unknown" | "yes" | "no";
  fainted: "unknown" | "yes" | "no";
};

export function hpDraft(hp: Hp): HpDraft {
  return {
    kind: hp.kind,
    value: String(hp.kind === "approximate" ? hp.min : hp.value),
    max: hp.kind === "approximate" ? String(hp.max) : "",
    full: hp.full === null ? "unknown" : hp.full ? "yes" : "no",
    fainted: hp.fainted === null ? "unknown" : hp.fainted ? "yes" : "no",
  };
}

export function parseHpDraft(draft: HpDraft): Hp {
  const integer = (text: string) =>
    /^\d+$/.test(text) ? Number(text) : Number.NaN;
  const flag = (value: HpDraft["full"]) =>
    value === "unknown" ? null : value === "yes";
  return hpSchema.parse({
    kind: draft.kind,
    ...(draft.kind === "approximate"
      ? { min: integer(draft.value), max: integer(draft.max) }
      : { value: integer(draft.value) }),
    full: flag(draft.full),
    fainted: flag(draft.fainted),
  });
}
