import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const environments = ["development", "staging", "production"];
const secretNames = [
  "BETTER_AUTH_SECRET",
  "DISCORD_CLIENT_SECRET",
  "GOOGLE_CLIENT_SECRET",
].sort();

export function validateContract(contract) {
  if (
    !contract ||
    Object.keys(contract).sort().join() !== [...environments].sort().join()
  ) {
    throw new Error("Exactly three explicit environments are required");
  }
  const names = new Set();
  for (const environment of environments) {
    const entry = contract[environment];
    const expected = {
      worker: `poke-ciel-${environment}`,
      database: `poke-ciel-${environment}-db`,
      bucket: `poke-ciel-${environment}-data`,
      state: `.cache/terraform/${environment}/terraform.tfstate`,
    };
    if (
      !entry ||
      Object.keys(entry).sort().join() !==
        [...Object.keys(expected), "bindings", "secrets"].sort().join()
    ) {
      throw new Error("Unknown or missing contract field");
    }
    for (const [key, value] of Object.entries(expected)) {
      if (entry[key] !== value || names.has(value)) {
        throw new Error("Resource/state must be isolated under poke-ciel");
      }
      names.add(value);
    }
    if (
      !entry.bindings ||
      Object.keys(entry.bindings).sort().join() !== "bucket,database" ||
      entry.bindings.database !== "DB" ||
      entry.bindings.bucket !== "DATA" ||
      !Array.isArray(entry.secrets) ||
      entry.secrets.length !== secretNames.length ||
      !entry.secrets.every((name) => typeof name === "string") ||
      [...entry.secrets]
        .sort()
        .some((name, index) => name !== secretNames[index])
    ) {
      throw new Error("Bindings and secret names must match the contract");
    }
  }
  return contract;
}

export function selectEnvironment(contract, environment) {
  validateContract(contract);
  if (!environments.includes(environment)) {
    throw new Error("Select an explicit environment; no default is allowed");
  }
  return contract[environment];
}

export function loadContract() {
  return validateContract(
    JSON.parse(
      readFileSync(
        new URL("../../infra/spike/environments.json", import.meta.url),
        "utf8",
      ),
    ),
  );
}

// Read-only audit; never invokes a CLI or reads secret values.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadContract();
  console.log("P00-10: three environment contracts validated (offline only)");
}
