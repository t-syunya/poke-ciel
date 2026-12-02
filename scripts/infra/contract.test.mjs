import assert from "node:assert/strict";
import test from "node:test";
import {
  environments,
  loadContract,
  selectEnvironment,
  validateContract,
} from "./contract.mjs";

const fixture = loadContract();
test("binding keys may be supplied in any order", () => {
  const contract = structuredClone(fixture);
  contract.staging.bindings = { bucket: "DATA", database: "DB" };
  assert.equal(validateContract(contract), contract);
});

test("missing, extra and incorrect bindings are rejected", () => {
  for (const bindings of [
    undefined,
    null,
    {},
    { database: "DB" },
    { bucket: "DATA" },
    { database: "DB", bucket: "DATA", extra: "EXTRA" },
    { database: "OTHER_DB", bucket: "DATA" },
    { database: "DB", bucket: "OTHER_DATA" },
  ]) {
    const contract = structuredClone(fixture);
    contract.staging.bindings = bindings;
    assert.throws(
      () => validateContract(contract),
      /Bindings and secret names/,
    );
  }
});

test("secret names may be supplied in any order", () => {
  const contract = structuredClone(fixture);
  contract.staging.secrets.reverse();
  assert.equal(validateContract(contract), contract);
});

test("joined, nested and non-string secret names are rejected", () => {
  for (const secrets of [
    [fixture.staging.secrets.join(",")],
    [fixture.staging.secrets],
    fixture.staging.secrets.map((name) => [name]),
    [null, ...fixture.staging.secrets.slice(1)],
    [123, ...fixture.staging.secrets.slice(1)],
    [fixture.staging.secrets[0], ...fixture.staging.secrets.slice(0, 2)],
  ]) {
    const contract = structuredClone(fixture);
    contract.staging.secrets = secrets;
    assert.throws(
      () => validateContract(contract),
      /Bindings and secret names/,
    );
  }
});

test("three environments have isolated resources/state and matching binding names", () => {
  assert.equal(validateContract(fixture), fixture);
  for (const environment of environments) {
    const entry = selectEnvironment(fixture, environment);
    assert.equal(entry.worker, `poke-ciel-${environment}`);
    assert.deepEqual(entry.bindings, { database: "DB", bucket: "DATA" });
    assert.equal(entry.secrets.length, 3);
  }
});

test("missing, unknown and implicit environments fail closed", () => {
  for (const environment of [
    undefined,
    "",
    "main",
    "Production",
    "../staging",
  ]) {
    assert.throws(() => selectEnvironment(fixture, environment));
  }
  const missing = structuredClone(fixture);
  delete missing.staging;
  assert.throws(() => validateContract(missing));
  assert.throws(() =>
    validateContract({ ...fixture, preview: fixture.staging }),
  );
});

test("shared resources, state escape and existing main names are rejected", () => {
  for (const field of ["worker", "database", "bucket", "state"]) {
    for (const value of [
      fixture.production[field],
      "main",
      "../terraform.tfstate",
      "",
    ]) {
      const contract = structuredClone(fixture);
      contract.development[field] = value;
      assert.throws(() => validateContract(contract));
    }
  }
});

test("missing bindings/secrets, secret values and unexpected fields are rejected", () => {
  for (const [key, value] of [
    ["bindings", { database: "OTHER_DB", bucket: "DATA" }],
    ["secrets", ["BETTER_AUTH_SECRET"]],
    ["secrets", ["TOKEN=value", ...fixture.staging.secrets]],
    ["secrets", { BETTER_AUTH_SECRET: "value" }],
    ["account_id", "existing-account"],
  ]) {
    const contract = structuredClone(fixture);
    contract.staging[key] = value;
    assert.throws(() => validateContract(contract));
  }
});
