import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SPELLS, editDistance, matchSpell, parseChain, evaluateBuffer,
  manaCapAt, isUnlocked, spellByCombo, bufferQuality, createCastKeyGuard,
} from "../src/spells.js";

test("spellbook has the 14 prototype spells", () => {
  assert.equal(SPELLS.length, 14);
  assert.equal(spellByCombo("AWD").mp, 0);
  assert.equal(spellByCombo("QWEASDQ").tier, "higher");
});

test("edit distance: substitution, insertion, deletion, transposition = 1", () => {
  assert.equal(editDistance("QWE", "QWE"), 0);
  assert.equal(editDistance("QWS", "QWE"), 1); // substitution
  assert.equal(editDistance("QWEE", "QWE"), 1); // insertion
  assert.equal(editDistance("QW", "QWE"), 1); // deletion
  assert.equal(editDistance("QEW", "QWE"), 1); // transposition
  assert.equal(editDistance("QQQ", "QWE"), 2);
});

test("exact match fires at full power", () => {
  const r = matchSpell("QWE", 30);
  assert.equal(r.status, "exact");
  assert.equal(r.spell.name, "Fireball");
  assert.equal(r.damageScale, 1);
});

test("locked tier exact match is locked before unlock, exact after", () => {
  assert.equal(matchSpell("QWE", 0).status, "locked");
  assert.equal(matchSpell("QWE", 19.9).status, "locked");
  assert.equal(matchSpell("QWE", 20).status, "exact");
  assert.equal(matchSpell("QWEAS", 59).status, "locked");
  assert.equal(matchSpell("QWEAS", 60).status, "exact");
  assert.equal(matchSpell("QWEASDQ", 139).status, "locked");
  assert.equal(matchSpell("QWEASDQ", 140).status, "exact");
});

test("short spells are exact-only and fizzle on a near miss", () => {
  assert.equal(matchSpell("Q", 0).status, "exact");
  assert.equal(matchSpell("QQ", 0).status, "fizzle");
  assert.equal(matchSpell("SW", 0).status, "fizzle"); // transposed SD is not exact
});

test("one typo keeps power, adds aim error", () => {
  const r = matchSpell("QWS", 30, () => 0);
  assert.equal(r.status, "typo1");
  assert.equal(r.damageScale, 1);
  assert.equal(r.aimErrorDeg, 2);
});

test("two typos lose power and accuracy", () => {
  const r = matchSpell("QQQ", 30, () => 0);
  assert.equal(r.status, "typo2");
  assert.equal(r.damageScale, 0.6);
  assert.equal(r.aimErrorDeg, 5);
});

test("three or more typos backfire", () => {
  const r = matchSpell("QQQQQQ", 200, () => 0);
  assert.equal(r.status, "backfire");
  assert.equal(r.spell, null);
});

test("mana ladder caps step at unlock times", () => {
  assert.equal(manaCapAt(0), 100);
  assert.equal(manaCapAt(19), 100);
  assert.equal(manaCapAt(20), 130);
  assert.equal(manaCapAt(60), 170);
  assert.equal(manaCapAt(140), 250);
  assert.equal(manaCapAt(999), 250);
});

test("chains parse to at most two segments and sum MP", () => {
  assert.deepEqual(parseChain("E QWE"), ["E", "QWE"]);
  assert.deepEqual(parseChain("E QWE ASD"), ["E", "QWE"]);
  const ev = evaluateBuffer("AWD QWEAS", 90);
  assert.equal(ev.results[0].spell.name, "Delayed Casting");
  assert.equal(ev.results[1].spell.name, "Meteor Strike");
  assert.equal(ev.totalMp, 55); // AWD is free, Meteor pays its usual MP
});

test("buffer quality feedback states", () => {
  assert.equal(bufferQuality("", 0), "empty");
  assert.equal(bufferQuality("Q", 0), "exact");
  assert.equal(bufferQuality("QWE", 0), "locked");
  assert.equal(bufferQuality("QWE", 30), "exact");
  assert.equal(bufferQuality("QW", 30), "prefix");
});

test("isUnlocked follows tier times", () => {
  assert.equal(isUnlocked(spellByCombo("SD"), 0), true);
  assert.equal(isUnlocked(spellByCombo("AWD"), 10), false);
  assert.equal(isUnlocked(spellByCombo("AWD"), 20), true);
});

test("cast key guard ignores movement keys already held when casting starts", () => {
  const guard = createCastKeyGuard();
  assert.equal(guard.keyDown("w"), true); // movement press before casting
  guard.beginCasting(["w"]);
  assert.equal(guard.isSuppressed("W"), true);
  assert.equal(guard.keyDown("w", { repeat: true }), false);
  assert.equal(guard.keyDown("w"), false); // still the same physical hold
  guard.keyUp("w");
  assert.equal(guard.keyDown("w"), true); // released, then freshly pressed
});

test("cast key guard allows fresh fast typing and ignores auto-repeat", () => {
  const guard = createCastKeyGuard();
  guard.beginCasting([]);
  assert.equal(guard.keyDown("q"), true);
  assert.equal(guard.keyDown("q", { repeat: true }), false);
  assert.equal(guard.keyDown("w"), true);
  assert.equal(guard.keyDown("e"), true);
  guard.keyUp("q");
  assert.equal(guard.keyDown("q"), true);
});

test("cast key guard re-suppresses held keys when casting resumes", () => {
  const guard = createCastKeyGuard();
  guard.keyDown("a");
  guard.beginCasting(["a"]);
  guard.keyUp("a");
  assert.equal(guard.keyDown("a"), true);
  guard.beginCasting(["a"]); // resumed while A is still held from typing/movement
  assert.equal(guard.keyDown("a", { repeat: true }), false);
  guard.keyUp("a");
  assert.equal(guard.keyDown("a"), true);
});
