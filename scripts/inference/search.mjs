// Artificial finite domain, not a legality or damage oracle.
export function fixture(size = 32768) {
  if (!Number.isInteger(size) || size < 1 || size > 1000000)
    throw new RangeError("size: 1..1000000");
  return Array.from({ length: size }, (_, id) => ({
    id,
    usage: id < 32 ? 1 / (id + 1) : null,
    supported: id % 101 !== 0,
    rolls: Array.from({ length: 16 }, (_, r) => 20 + (id % 97) + r),
  }));
}

export function search(candidates, observation, options = {}) {
  const {
    maxVisits = candidates.length,
    budgetMs = Infinity,
    now = () => performance.now(),
    cancelled = () => false,
    onProgress = () => {},
  } = options;
  if (
    !Number.isInteger(maxVisits) ||
    maxVisits < 0 ||
    budgetMs < 0 ||
    Number.isNaN(budgetMs)
  )
    throw new RangeError("invalid limit");
  if (
    !Number.isInteger(observation.damage) ||
    observation.damage < 0 ||
    typeof observation.verified !== "boolean"
  )
    throw new TypeError("invalid observation");
  const ids = new Set();
  for (const c of candidates) {
    if (
      !Number.isInteger(c.id) ||
      ids.has(c.id) ||
      typeof c.supported !== "boolean" ||
      !Array.isArray(c.rolls) ||
      c.rolls.length !== 16 ||
      Array.from(c.rolls).some((n) => !Number.isInteger(n) || n < 0) ||
      (c.usage !== null &&
        (!Number.isFinite(c.usage) || c.usage < 0 || c.usage > 1))
    )
      throw new TypeError("invalid candidate");
    ids.add(c.id);
  }
  // Marginal usage orders exploration; it is never a joint probability.
  const stages = [
    candidates.filter((c) => c.usage !== null && c.usage >= 0.05),
    candidates.filter((c) => c.usage !== null && c.usage < 0.05),
    candidates.filter((c) => c.usage === null),
  ];
  const started = now();
  const survivors = [];
  let visited = 0;
  let excluded = 0;
  let reason = "complete";
  outer: for (const [stage, rows] of stages.entries()) {
    for (const c of rows) {
      if (cancelled()) {
        reason = "cancelled";
        break outer;
      }
      if (visited >= maxVisits) {
        reason = "visit-limit";
        break outer;
      }
      if (now() - started >= budgetMs) {
        reason = "deadline";
        break outer;
      }
      visited++;
      if (
        !observation.verified ||
        !c.supported ||
        c.rolls.includes(observation.damage)
      )
        survivors.push(c.id);
      else excluded++;
    }
    onProgress({ stage, visited, survivors: survivors.length });
  }
  return {
    survivors,
    visited,
    excluded,
    unexplored: candidates.length - visited,
    reason,
    complete: visited === candidates.length,
    contradiction: visited === candidates.length && survivors.length === 0,
  };
}

export function percentile95(values) {
  if (!values.length || values.some((n) => !Number.isFinite(n) || n < 0))
    throw new RangeError("invalid samples");
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
}
