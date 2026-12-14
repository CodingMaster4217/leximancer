import { test } from "node:test";
import assert from "node:assert/strict";
import {
  pushOutOfCircles, segmentCircleHit, segmentBlockedByCircles,
  lineOfSightBlocked, clampDash,
} from "../src/collision.js";

const pillar = { x: 0, z: 0, r: 1.5 };
const BODY = 0.45; // fighter body radius used by the game

test("walk push-out: overlapping a pillar slides the fighter to its face", () => {
  const out = pushOutOfCircles({ x: 1.2, z: 0.6 }, BODY, [pillar]);
  const d = Math.hypot(out.x, out.z);
  assert.ok(Math.abs(d - (pillar.r + BODY)) < 1e-9);
  // Direction preserved (radial push), so tangential movement still slides.
  assert.ok(out.x > 0 && out.z > 0);
});

test("walk push-out: clear positions and dead-centre are handled", () => {
  assert.deepEqual(pushOutOfCircles({ x: 5, z: 5 }, BODY, [pillar]), { x: 5, z: 5 });
  const centre = pushOutOfCircles({ x: 0, z: 0 }, BODY, [pillar]);
  assert.ok(Math.hypot(centre.x, centre.z) >= pillar.r + BODY - 1e-9);
});

test("blink clamp: teleport stops before the pillar, never inside it", () => {
  // Blinking 7 units from x=-4 toward +x would land at x=3, through the pillar.
  const r = clampDash({ x: -4, z: 0 }, { x: 1, z: 0 }, 7, BODY, [pillar]);
  assert.equal(r.blockedBy, pillar);
  assert.ok(r.end.x < -(pillar.r + BODY) + 0.001, `end x=${r.end.x}`);
  assert.ok(Math.hypot(r.end.x, r.end.z) >= pillar.r + BODY - 0.03);
  assert.ok(r.travelled < 7);
});

test("blink clamp: a clear teleport travels the full distance", () => {
  const r = clampDash({ x: -4, z: 6 }, { x: 1, z: 0 }, 7, BODY, [pillar]);
  assert.equal(r.blockedBy, null);
  assert.equal(r.travelled, 7);
  assert.deepEqual(r.end, { x: 3, z: 6 });
});

test("projectile segment: a shot through a pillar is blocked at its face", () => {
  const hit = segmentBlockedByCircles(
    { x: -10, z: 0 }, { x: 10, z: 0 }, [pillar], 0.25);
  assert.ok(hit);
  assert.equal(hit.circle, pillar);
  assert.ok(Math.abs(hit.point.x - (-(pillar.r + 0.25))) < 1e-9);
  assert.ok(hit.t > 0 && hit.t < 0.5);
});

test("beam blocked: line of sight through a pillar is blocked, beside it is clear", () => {
  assert.equal(lineOfSightBlocked({ x: -10, z: 0 }, { x: 10, z: 0 }, [pillar]), true);
  assert.equal(lineOfSightBlocked({ x: -10, z: 3 }, { x: 10, z: 3 }, [pillar]), false);
  assert.equal(segmentCircleHit({ x: -10, z: 0 }, { x: -5, z: 0 }, pillar), null);
});

test("segment starting inside a circle reports an immediate hit", () => {
  assert.equal(segmentCircleHit({ x: 0.5, z: 0 }, { x: 10, z: 0 }, pillar), 0);
});
