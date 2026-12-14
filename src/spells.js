// Leximancer — pure spell logic. No DOM, no Three.js: importable from Node tests.

export const ALPHABET = "QWEASD";

export const TIER_UNLOCK_SECONDS = {
  short: 0,
  medium: 20,
  long: 60,
  higher: 140,
};

export const MANA_LADDER = [
  { at: 0, cap: 100 },
  { at: 20, cap: 130 },
  { at: 60, cap: 170 },
  { at: 140, cap: 250 },
];

// circle: "visible" = opponent sees the ground circle, "hidden" = caster only,
// "none" = no ground circle.
export const SPELLS = [
  { combo: "Q", name: "Quickstep", mp: 8, tier: "short", effect: "dash", circle: "hidden",
    desc: "Short forward dash." },
  { combo: "W", name: "Haste", mp: 12, tier: "short", effect: "haste", circle: "hidden",
    desc: "+35% movement speed for 4s." },
  { combo: "E", name: "Barrier", mp: 15, tier: "short", effect: "barrier", circle: "hidden",
    desc: "Absorbs 25 damage for 4s." },
  { combo: "A", name: "Empower", mp: 12, tier: "short", effect: "empower", circle: "hidden",
    desc: "+50% damage on your next spell." },
  { combo: "S", name: "Pulse", mp: 10, tier: "short", effect: "pulse", circle: "hidden",
    desc: "Point-blank shockwave, 8 damage and knockback." },
  { combo: "D", name: "Blink", mp: 18, tier: "short", effect: "blink", circle: "hidden",
    desc: "Teleport forward." },
  { combo: "SD", name: "Disrupt", mp: 18, tier: "short", effect: "disrupt", circle: "hidden",
    desc: "Interrupts enemy casting for 1.5s." },
  { combo: "QWE", name: "Fireball", mp: 30, tier: "medium", effect: "fireball", circle: "hidden",
    desc: "Explosive projectile: 18 direct, 10 splash." },
  { combo: "ASD", name: "Frostbite", mp: 35, tier: "medium", effect: "frostbite", circle: "visible",
    desc: "Ice spikes: 12 damage, 30% slow for 3s." },
  { combo: "WSD", name: "Earthwall", mp: 35, tier: "medium", effect: "earthwall", circle: "visible",
    desc: "Stone wall, 40 HP, lasts 6s." },
  { combo: "AWD", name: "Delayed Casting", mp: 0, tier: "medium", effect: "delayed", circle: "hidden",
    desc: "Your next spell fires 5s later, aiming where you aim at release." },
  { combo: "QWEAS", name: "Meteor Strike", mp: 55, tier: "long", effect: "meteor", circle: "visible",
    desc: "Heavy area damage: 35." },
  { combo: "ADQWE", name: "Void Lance", mp: 45, tier: "long", effect: "voidlance", circle: "hidden",
    desc: "Piercing beam: 25 damage." },
  { combo: "QWEASDQ", name: "Dragon's Wrath", mp: 50, tier: "higher", effect: "dragon", circle: "hidden",
    desc: "Fire cone: 30 damage over its duration." },
];

export function spellByCombo(combo) {
  return SPELLS.find((s) => s.combo === combo) || null;
}

export function unlockTimeForTier(tier) {
  return TIER_UNLOCK_SECONDS[tier] ?? 0;
}

export function isUnlocked(spell, elapsedSeconds) {
  return elapsedSeconds >= unlockTimeForTier(spell.tier);
}

export function manaCapAt(elapsedSeconds) {
  let cap = MANA_LADDER[0].cap;
  for (const step of MANA_LADDER) {
    if (elapsedSeconds >= step.at) cap = step.cap;
  }
  return cap;
}

// Edit distance where substitution, insertion, deletion, and one adjacent
// transposition each count as a single typo.
export function editDistance(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[m][n];
}

export function normalizeInput(input) {
  return String(input || "").toUpperCase().replace(/[^QWEASD]/g, "");
}

/**
 * Match one typed segment against the spellbook.
 * Returns { status, spell, distance, damageScale, aimErrorDeg } where status is
 * "empty" | "exact" | "typo1" | "typo2" | "backfire" | "fizzle" | "locked".
 */
export function matchSpell(rawInput, elapsedSeconds = 0, rng = Math.random) {
  const input = normalizeInput(rawInput);
  if (!input) {
    return { status: "empty", spell: null, distance: 0, damageScale: 0, aimErrorDeg: 0 };
  }
  const exact = spellByCombo(input);
  if (exact) {
    if (!isUnlocked(exact, elapsedSeconds)) {
      return { status: "locked", spell: exact, distance: 0, damageScale: 0, aimErrorDeg: 0 };
    }
    return { status: "exact", spell: exact, distance: 0, damageScale: 1, aimErrorDeg: 0 };
  }
  // 1-2 letter spells are exact-only: a near miss simply fizzles.
  if (input.length <= 2) {
    return { status: "fizzle", spell: null, distance: 1, damageScale: 0, aimErrorDeg: 0 };
  }
  // Typo matching only considers unlocked medium-or-longer spells.
  const candidates = SPELLS.filter(
    (s) => s.combo.length >= 3 && isUnlocked(s, elapsedSeconds));
  if (candidates.length === 0) {
    return { status: "backfire", spell: null, distance: 3, damageScale: 0, aimErrorDeg: 0 };
  }
  let best = Infinity;
  let tied = [];
  for (const spell of candidates) {
    const d = editDistance(input, spell.combo);
    if (d < best) { best = d; tied = [spell]; }
    else if (d === best) tied.push(spell);
  }
  const spell = tied[Math.floor(rng() * tied.length)] || tied[0];
  if (best === 1) {
    return { status: "typo1", spell, distance: 1, damageScale: 1, aimErrorDeg: 2 };
  }
  if (best === 2) {
    return { status: "typo2", spell, distance: 2, damageScale: 0.6, aimErrorDeg: 5 };
  }
  return { status: "backfire", spell: null, distance: best, damageScale: 0, aimErrorDeg: 0 };
}

// Split a buffer into chain segments. At most two spells per chain.
export function parseChain(buffer) {
  const parts = String(buffer || "").toUpperCase().split(" ")
    .map((p) => normalizeInput(p)).filter(Boolean);
  return parts.slice(0, 2);
}

export function evaluateBuffer(buffer, elapsedSeconds = 0, rng = Math.random) {
  const segments = parseChain(buffer);
  const results = segments.map((seg) => matchSpell(seg, elapsedSeconds, rng));
  const totalMp = results.reduce(
    (sum, r) => sum + (r.spell && r.status !== "locked" ? r.spell.mp : 0), 0);
  return { segments, results, totalMp };
}

/**
 * Guards spell-buffer entry against keys that were already held for movement
 * when casting began. A suppressed key must be released and freshly pressed
 * before it can enter the buffer; browser auto-repeat never counts as typing.
 */
export function createCastKeyGuard(alphabet = ALPHABET) {
  const allowed = new Set(String(alphabet).toUpperCase());
  const held = new Set();
  const suppressed = new Set();
  const normalize = (key) => String(key || "").toUpperCase();

  return {
    beginCasting(currentlyHeld = []) {
      for (const key of currentlyHeld) {
        const normalized = normalize(key);
        if (!allowed.has(normalized)) continue;
        held.add(normalized);
        suppressed.add(normalized);
      }
    },
    keyDown(key, { repeat = false } = {}) {
      const normalized = normalize(key);
      if (!allowed.has(normalized)) return false;
      if (repeat) {
        held.add(normalized);
        return false;
      }
      if (held.has(normalized)) return false;
      held.add(normalized);
      return !suppressed.has(normalized);
    },
    keyUp(key) {
      const normalized = normalize(key);
      held.delete(normalized);
      suppressed.delete(normalized);
    },
    isSuppressed(key) {
      return suppressed.has(normalize(key));
    },
  };
}

// Colour state for buffer feedback: how the current segment is tracking.
export function bufferQuality(rawInput, elapsedSeconds = 0) {
  const input = normalizeInput(rawInput);
  if (!input) return "empty";
  const exact = spellByCombo(input);
  if (exact) return isUnlocked(exact, elapsedSeconds) ? "exact" : "locked";
  if (input.length <= 2) {
    const prefix = SPELLS.some((s) => s.combo.startsWith(input) && isUnlocked(s, elapsedSeconds));
    return prefix ? "prefix" : "bad";
  }
  const r = matchSpell(input, elapsedSeconds, () => 0);
  if (r.status === "typo1") return "typo1";
  if (r.status === "typo2") return "typo2";
  const prefix = SPELLS.some((s) => s.combo.startsWith(input) && isUnlocked(s, elapsedSeconds));
  return prefix ? "prefix" : "bad";
}
