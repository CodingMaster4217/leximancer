// Leximancer — pure bot decision logic. No DOM, no Three.js: importable
// from Node tests. main.js feeds it a situation snapshot and executes the
// returned action through the same casting mechanics the player uses
// (buffer -> fireBuffer, so chains and Delayed Casting behave identically).
//
// Difficulty note: the bot's fingers do not get faster. Typing stays
// ~0.45s/letter with a ~10% typo chance per segment (see BOT_TUNING and
// main.js); only its choices get smarter.

import { SPELLS, spellByCombo, isUnlocked } from "./spells.js";

export const BOT_TUNING = {
  letterSeconds: 0.45,
  typoChance: 0.1, // per chain segment
  chainChance: 0.28, // of wand actions, when a sensible chain is available
  delayedChance: 0.16, // of wand actions, when off cooldown
  delayedCooldownSeconds: 18,
  powerShotChance: 0.18, // of wand actions, when off cooldown
  powerShotCooldownSeconds: 9,
};

// Curated two-spell chains: setup/buff first, damage second (the 0.55s gap
// between chained casts is the bot's aim-adjust moment, same as the player).
// `when` gates a pair on the situation; weights come from the second spell.
const CHAIN_PAIRS = [
  { pair: ["A", "QWE"] }, // Empower -> Fireball
  { pair: ["A", "ASD"] }, // Empower -> Frostbite
  { pair: ["A", "ADQWE"] }, // Empower -> Void Lance
  { pair: ["A", "QWEAS"] }, // Empower -> Meteor
  { pair: ["E", "QWE"] }, // Barrier -> Fireball
  { pair: ["E", "ASD"] }, // Barrier -> Frostbite
  { pair: ["W", "QWE"] }, // Haste -> Fireball
  { pair: ["ASD", "QWE"] }, // Frostbite slow -> Fireball
  { pair: ["SD", "QWE"], when: (c) => c.playerCasting }, // Disrupt -> Fireball
  { pair: ["A", "S"], when: (c) => c.dist < 4 }, // Empower -> Pulse, point blank
];

// Spells worth delaying: damage that benefits from 5s of re-aiming.
const DELAYED_FOLLOW_UPS = ["QWE", "ASD", "ADQWE", "QWEAS", "QWEASDQ"];

// Rough damage per effect, for finisher/overkill judgement only.
const ROUGH_DAMAGE = {
  pulse: 8, fireball: 18, frostbite: 12, meteor: 35, voidlance: 25, dragon: 30,
};

/**
 * Situational weight for casting `spell` as a single (or as a chain's
 * payload). 0 means "never cast this now": locked, unaffordable, wrong
 * range, already active, or a waste. ctx fields:
 * { elapsed, dist, botHp, botMp, playerHp, playerCasting,
 *   botEmpowered, botBarrierUp, botHasted }
 */
export function botSpellWeight(spell, ctx) {
  if (!spell || spell.effect === "delayed") return 0;
  if (!isUnlocked(spell, ctx.elapsed) || spell.mp > ctx.botMp) return 0;
  const { dist } = ctx;
  let w = 0;
  switch (spell.effect) {
    case "pulse": // point-blank only
      w = dist < 3.6 ? 9 : 0;
      break;
    case "fireball": // splash is wasted (and risky-feeling) point blank
      w = dist < 4 ? 0.6 : dist < 26 ? 7 : 3;
      break;
    case "frostbite":
      w = dist < 4 ? 1.5 : dist < 24 ? 6 : 2.5;
      break;
    case "meteor": // visible circle, self-damage inside 0.7x radius
      w = dist < 7 ? 0 : dist < 26 ? 6.5 : 3;
      break;
    case "voidlance": // instant beam, best at range
      w = dist < 4 ? 2 : 7;
      break;
    case "dragon": // cone reaches ~13
      w = dist < 4 ? 3 : dist < 13 ? 7.5 : 0;
      break;
    case "disrupt": // only worth it into an active cast
      w = ctx.playerCasting && dist < 30 ? 9 : 0;
      break;
    case "barrier":
      if (ctx.botBarrierUp) return 0;
      w = ctx.botHp < 35 ? 10 : ctx.botHp < 55 ? 4 : 0.8;
      break;
    case "empower": // setup only once there is a payload worth boosting
      if (ctx.botEmpowered) return 0;
      w = ctx.elapsed >= 20 && ctx.botMp >= 45 ? 3.5 : 0.7;
      break;
    case "haste":
      if (ctx.botHasted) return 0;
      w = ctx.botHp < 40 ? 3 : 1.6;
      break;
    case "dash":
      w = dist > 18 ? 3 : ctx.botHp < 30 ? 2.5 : 0.8;
      break;
    case "blink":
      w = ctx.botHp < 30 ? 4 : dist > 20 ? 2.5 : 0.8;
      break;
    case "earthwall": // cover when hurt or the player is winding up
      w = dist < 5 ? 0 : ctx.botHp < 50 || ctx.playerCasting ? 4.5 : 1.6;
      break;
    default:
      w = 1;
  }
  // Finisher judgement: a spell that can end the round is worth more;
  // a huge spell into a nearly-dead player is overkill when a cheap
  // reliable option exists, so trim it rather than forbidding it.
  const dmg = ROUGH_DAMAGE[spell.effect];
  if (dmg && w > 0) {
    if (ctx.playerHp <= 15 && dmg >= 30) w *= 0.45;
    else if (ctx.playerHp <= dmg) w *= 1.8;
  }
  // Low mana: prefer spells that leave something in reserve.
  if (ctx.botMp < 40 && spell.mp > 30) w *= 0.5;
  return w;
}

function weightedPick(items, rng) {
  const total = items.reduce((sum, i) => sum + i.weight, 0);
  if (total <= 0) return null;
  let roll = rng() * total;
  for (const item of items) {
    roll -= item.weight;
    if (roll <= 0) return item;
  }
  return items[items.length - 1];
}

function singleSpellAction(ctx, rng) {
  const options = SPELLS
    .map((spell) => ({ spell, weight: botSpellWeight(spell, ctx) }))
    .filter((o) => o.weight > 0);
  const pick = weightedPick(options, rng);
  return pick ? { kind: "spell", spells: [pick.spell] } : null;
}

function chainAction(ctx, rng) {
  const options = [];
  for (const { pair, when } of CHAIN_PAIRS) {
    if (when && !when(ctx)) continue;
    const [first, second] = pair.map(spellByCombo);
    if (!isUnlocked(first, ctx.elapsed) || !isUnlocked(second, ctx.elapsed)) continue;
    if (first.mp + second.mp > ctx.botMp) continue; // summed MP, as fireBuffer charges
    if (first.effect === "empower" && ctx.botEmpowered) continue;
    if (first.effect === "barrier" && ctx.botBarrierUp) continue;
    if (first.effect === "haste" && ctx.botHasted) continue;
    // Payload must make sense now; a hurt bot also values a defensive opener.
    let weight = botSpellWeight(second, { ...ctx, botMp: ctx.botMp - first.mp });
    if (weight <= 0) continue;
    if (first.effect === "barrier" && ctx.botHp < 45) weight *= 1.6;
    if (first.effect === "empower") weight *= 1.25;
    options.push({ spells: [first, second], weight });
  }
  const pick = weightedPick(options, rng);
  return pick ? { kind: "chain", spells: pick.spells } : null;
}

function delayedAction(ctx, rng) {
  const awd = spellByCombo("AWD");
  if (!isUnlocked(awd, ctx.elapsed)) return null;
  const options = DELAYED_FOLLOW_UPS
    .map(spellByCombo)
    .map((spell) => ({ spell, weight: botSpellWeight(spell, ctx) }))
    .filter((o) => o.weight > 0);
  const pick = weightedPick(options, rng);
  // AWD itself is 0 MP; the following spell pays its usual MP (fireBuffer).
  return pick ? { kind: "delayed", spells: [awd, pick.spell] } : null;
}

function powerShotAction(ctx, rng) {
  if (ctx.dist < 6 || ctx.dist > 24) return null;
  // Charge 35%-90%: MP cost is 10 + charge*30 (the player's 10%-40% scale).
  const charge = 0.35 + rng() * 0.55;
  const mpCost = 10 + charge * 30;
  if (mpCost > ctx.botMp - 15) return null; // keep a little mana in reserve
  return { kind: "powershot", spells: [], charge, mpCost };
}

/**
 * Choose the bot's next wand action, or null to hold off (regen / reposition).
 * ctx additionally carries: delayedReady, powerShotReady (cooldowns and
 * "no delayed spell already pending" are the caller's to compute).
 * Returns { kind: "spell"|"chain"|"delayed", spells } |
 *         { kind: "powershot", spells: [], charge, mpCost } | null.
 */
export function chooseBotAction(ctx, rng = Math.random) {
  // Occasional Delayed Casting first: it is the rarest, most telegraphed play.
  if (ctx.delayedReady && rng() < BOT_TUNING.delayedChance) {
    const action = delayedAction(ctx, rng);
    if (action) return action;
  }
  if (ctx.powerShotReady && rng() < BOT_TUNING.powerShotChance) {
    const action = powerShotAction(ctx, rng);
    if (action) return action;
  }
  if (rng() < BOT_TUNING.chainChance) {
    const action = chainAction(ctx, rng);
    if (action) return action;
  }
  return singleSpellAction(ctx, rng);
}

/** Buffer text the bot "types" for an action, e.g. "A QWE" or "AWD QWEAS". */
export function botActionBuffer(action) {
  return action.spells.map((s) => s.combo).join(" ");
}

/** Simulated typing time: same 0.45s/letter as before, plus a beat to fire. */
export function botTypingSeconds(action) {
  const letters = action.spells.reduce((n, s) => n + s.combo.length, 0);
  return letters * BOT_TUNING.letterSeconds + 0.3;
}

/**
 * Per-segment typo simulation: each segment independently has the bot's
 * usual ~10% chance to come out bent (reduced power, worse aim), exactly
 * the penalty a single bot spell had before. Returns an array parallel to
 * action.spells of null | { damageScale, aimErrorDeg }.
 */
export function botTypoOverrides(action, rng = Math.random) {
  return action.spells.map(() =>
    rng() < BOT_TUNING.typoChance ? { damageScale: 0.6, aimErrorDeg: 5 } : null);
}
