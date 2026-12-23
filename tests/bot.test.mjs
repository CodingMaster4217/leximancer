import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOT_TUNING, botSpellWeight, chooseBotAction, botActionBuffer,
  botTypingSeconds, botTypoOverrides,
} from "../src/bot.js";
import { spellByCombo, evaluateBuffer } from "../src/spells.js";

// Deterministic rng cycling through fixed values.
function seqRng(values) {
  let i = 0;
  return () => values[i++ % values.length];
}

const baseCtx = {
  elapsed: 90, dist: 14, botHp: 100, botMp: 150, playerHp: 100,
  playerCasting: false, botEmpowered: false, botBarrierUp: false,
  botHasted: false, delayedReady: true, powerShotReady: true,
};

test("weights forbid locked, unaffordable and wrong-range spells", () => {
  const early = { ...baseCtx, elapsed: 0, botMp: 100 };
  assert.equal(botSpellWeight(spellByCombo("QWE"), early), 0); // locked till 0:20
  assert.equal(botSpellWeight(spellByCombo("QWEAS"), { ...baseCtx, elapsed: 30 }), 0);
  assert.equal(botSpellWeight(spellByCombo("QWEASDQ"), { ...baseCtx, elapsed: 139 }), 0);
  assert.ok(botSpellWeight(spellByCombo("QWEASDQ"), { ...baseCtx, elapsed: 140, dist: 10 }) > 0);
  assert.equal(botSpellWeight(spellByCombo("QWE"), { ...baseCtx, botMp: 20 }), 0);
  assert.equal(botSpellWeight(spellByCombo("S"), baseCtx), 0); // Pulse at range
  assert.ok(botSpellWeight(spellByCombo("S"), { ...baseCtx, dist: 3 }) > 0);
  assert.equal(botSpellWeight(spellByCombo("QWEAS"), { ...baseCtx, dist: 5 }), 0); // no point-blank Meteor
  assert.equal(botSpellWeight(spellByCombo("QWEASDQ"), { ...baseCtx, dist: 20 }), 0); // cone can't reach
  assert.equal(botSpellWeight(spellByCombo("AWD"), baseCtx), 0); // never a plain single
});

test("weights react to the situation", () => {
  const barrier = spellByCombo("E");
  assert.ok(botSpellWeight(barrier, { ...baseCtx, botHp: 25 }) >
    botSpellWeight(barrier, baseCtx));
  assert.equal(botSpellWeight(barrier, { ...baseCtx, botHp: 25, botBarrierUp: true }), 0);
  const disrupt = spellByCombo("SD");
  assert.equal(botSpellWeight(disrupt, baseCtx), 0);
  assert.ok(botSpellWeight(disrupt, { ...baseCtx, playerCasting: true }) > 0);
  const fireball = spellByCombo("QWE");
  assert.ok(botSpellWeight(fireball, { ...baseCtx, dist: 3 }) <
    botSpellWeight(fireball, baseCtx)); // not wasted point blank
  assert.ok(botSpellWeight(fireball, { ...baseCtx, playerHp: 15 }) >
    botSpellWeight(fireball, baseCtx)); // finisher
  const meteor = spellByCombo("QWEAS");
  assert.ok(botSpellWeight(meteor, { ...baseCtx, playerHp: 10 }) <
    botSpellWeight(meteor, baseCtx)); // overkill trimmed
});

test("delayed action is AWD plus an affordable unlocked follow-up", () => {
  // rng: 0 passes the delayedChance gate, then picks a follow-up.
  const action = chooseBotAction(baseCtx, seqRng([0, 0.5]));
  assert.equal(action.kind, "delayed");
  assert.equal(action.spells[0].combo, "AWD");
  assert.equal(action.spells.length, 2);
  const ev = evaluateBuffer(botActionBuffer(action), baseCtx.elapsed);
  assert.equal(ev.totalMp, action.spells[1].mp); // AWD free, follow-up pays
  // Before medium unlocks there is no Delayed Casting at all.
  const early = chooseBotAction(
    { ...baseCtx, elapsed: 10, powerShotReady: false }, seqRng([0, 0, 0.5]));
  assert.notEqual(early?.kind, "delayed");
  // Cooldown / already-pending is the caller's gate.
  const cooling = chooseBotAction(
    { ...baseCtx, delayedReady: false, powerShotReady: false }, seqRng([0.9, 0.5]));
  assert.notEqual(cooling?.kind, "delayed");
});

test("chain action respects unlocks and summed MP", () => {
  // rng: skip delayed, skip power shot, pass chain gate, pick a pair.
  const action = chooseBotAction(baseCtx, seqRng([0.9, 0.9, 0, 0.5]));
  assert.equal(action.kind, "chain");
  assert.equal(action.spells.length, 2);
  const ev = evaluateBuffer(botActionBuffer(action), baseCtx.elapsed);
  assert.equal(ev.totalMp, action.spells[0].mp + action.spells[1].mp);
  assert.ok(ev.totalMp <= baseCtx.botMp);
  // With only 40 MP no medium payload chain fits (cheapest is A+QWE = 42).
  const poor = chooseBotAction(
    { ...baseCtx, botMp: 40, delayedReady: false, powerShotReady: false },
    seqRng([0, 0.5]));
  assert.notEqual(poor?.kind, "chain");
});

test("power shot respects range, MP reserve and charge scale", () => {
  // rng: skip delayed, pass power-shot gate, charge roll 0.5.
  const action = chooseBotAction(baseCtx, seqRng([0.9, 0, 0.5]));
  assert.equal(action.kind, "powershot");
  assert.ok(action.charge >= 0.35 && action.charge <= 0.9);
  assert.equal(action.mpCost, 10 + action.charge * 30);
  assert.ok(action.mpCost <= baseCtx.botMp - 15);
  for (const dist of [3, 30]) {
    const a = chooseBotAction({ ...baseCtx, dist, delayedReady: false },
      seqRng([0, 0.5, 0.9, 0.5]));
    assert.notEqual(a?.kind, "powershot");
  }
});

test("single spell fallback is always unlocked and affordable", () => {
  for (const elapsed of [0, 25, 70, 150]) {
    for (let i = 0; i < 20; i++) {
      const ctx = { ...baseCtx, elapsed, botMp: 60,
        delayedReady: false, powerShotReady: false };
      const action = chooseBotAction(ctx, seqRng([0.99, i / 20]));
      assert.equal(action.kind, "spell");
      assert.ok(action.spells[0].mp <= 60);
      assert.notEqual(action.spells[0].effect, "delayed");
    }
  }
});

test("typing time and typo simulation keep the old difficulty", () => {
  assert.equal(BOT_TUNING.letterSeconds, 0.45);
  assert.equal(BOT_TUNING.typoChance, 0.1);
  const chain = { kind: "chain", spells: [spellByCombo("A"), spellByCombo("QWE")] };
  assert.equal(botTypingSeconds(chain), 4 * 0.45 + 0.3);
  assert.deepEqual(botTypoOverrides(chain, seqRng([0.5, 0.5])), [null, null]);
  const bent = botTypoOverrides(chain, seqRng([0.05, 0.5]));
  assert.deepEqual(bent[0], { damageScale: 0.6, aimErrorDeg: 5 });
  assert.equal(bent[1], null); // per segment, not per cast
});
