// Synthetic spike only: these unverified hypotheses must not exclude candidates.
export function displayPercent(hp, maxHp, policy = "half-up") {
  if (!Number.isInteger(maxHp) || maxHp < 1 || maxHp > 10000)
    throw new RangeError("maxHp: integer 1..10000 (spike limit)");
  if (!Number.isInteger(hp) || hp < 0 || hp > maxHp)
    throw new RangeError("hp: integer 0..maxHp");
  if (policy === "floor") return Math.floor((100 * hp) / maxHp);
  if (policy === "ceil") return Math.floor((100 * hp + maxHp - 1) / maxHp);
  if (policy !== "half-up") throw new RangeError("unknown policy");
  return Math.floor((200 * hp + maxHp) / (2 * maxHp));
}

export function hpCandidates(maxHp, observation, policy = "half-up") {
  displayPercent(0, maxHp, policy);
  const { percent, full, fainted } = observation;
  if (!Number.isInteger(percent) || percent < 0 || percent > 100)
    throw new RangeError("percent: integer 0..100");
  for (const flag of [full, fainted]) {
    if (flag !== undefined && flag !== null && typeof flag !== "boolean")
      throw new TypeError("flags: boolean, null or omitted (unknown)");
  }
  const result = [];
  for (let hp = 0; hp <= maxHp; hp++) {
    if (typeof full === "boolean" && full !== (hp === maxHp)) continue;
    if (typeof fainted === "boolean" && fainted !== (hp === 0)) continue;
    if (displayPercent(hp, maxHp, policy) === percent) result.push(hp);
  }
  return result;
}

// Signed net loss: negative means recovery; overkill is not recoverable.
export function netLossCandidates(maxHp, before, after, policy = "half-up") {
  const first = hpCandidates(maxHp, before, policy);
  const last = hpCandidates(maxHp, after, policy);
  const result = new Set();
  for (const a of first) for (const b of last) result.add(a - b);
  return [...result].sort((a, b) => a - b);
}
