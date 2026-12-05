import { expect, it } from "vitest";
import { versionsSchema } from "../packages/domain/src/index";

it("reuses object schemas without sharing parsed results or relaxing own-key checks", () => {
  const input = {
    rulesetId: "singles",
    dataVersion: "data",
    engineVersion: "v1",
  };
  const first = versionsSchema.parse(input);
  first.engineVersion = "changed";
  expect(versionsSchema.parse(input)).toEqual(input);
  expect(first).not.toBe(input);
  expect(() => versionsSchema.parse({ ...input, extra: true })).toThrow();
  expect(() => versionsSchema.parse({ ...input, engineVersion: 1 })).toThrow();
  expect(() => versionsSchema.parse({ rulesetId: "singles" })).toThrow();
  expect(() => versionsSchema.parse(Object.create(input))).toThrow();
  expect(() => versionsSchema.parse(null)).toThrow();
  expect(() => versionsSchema.parse([])).toThrow();
});
