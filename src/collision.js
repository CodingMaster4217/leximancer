// Leximancer — pure 2D collision helpers (XZ plane). No DOM, no Three.js:
// importable from Node tests. Points are {x, z}; circles are {x, z, r}.

const EPS = 1e-6;

function dist2(ax, az, bx, bz) {
  const dx = ax - bx, dz = az - bz;
  return dx * dx + dz * dz;
}

/**
 * Push a point (a fighter centre with the given body radius) out of every
 * circle it overlaps. Returns a new {x, z}; sliding around a pillar falls out
 * naturally because only the radial overlap is removed.
 */
export function pushOutOfCircles(pos, radius, circles) {
  let { x, z } = pos;
  for (const c of circles) {
    const minDist = c.r + radius;
    const d2 = dist2(x, z, c.x, c.z);
    if (d2 >= minDist * minDist) continue;
    if (d2 < EPS) { // dead centre: eject along +x rather than dividing by 0
      x = c.x + minDist;
      z = c.z;
      continue;
    }
    const d = Math.sqrt(d2);
    x = c.x + ((x - c.x) / d) * minDist;
    z = c.z + ((z - c.z) / d) * minDist;
  }
  return { x, z };
}

/**
 * Earliest t in [0, 1] where segment a->b touches the circle (expanded by
 * `radius`), or null if it never does. Starting inside counts as t = 0.
 */
export function segmentCircleHit(a, b, circle, radius = 0) {
  const r = circle.r + radius;
  const dx = b.x - a.x, dz = b.z - a.z;
  const fx = a.x - circle.x, fz = a.z - circle.z;
  const A = dx * dx + dz * dz;
  const C = fx * fx + fz * fz - r * r;
  if (C <= 0) return 0; // starts inside (or on) the circle
  if (A < EPS) return null; // degenerate segment outside the circle
  const B = 2 * (fx * dx + fz * dz);
  const disc = B * B - 4 * A * C;
  if (disc < 0) return null;
  const t = (-B - Math.sqrt(disc)) / (2 * A);
  return t >= 0 && t <= 1 ? t : null;
}

/**
 * First circle blocking segment a->b (expanded by `radius`), as
 * { circle, t, point }, or null when the path is clear.
 */
export function segmentBlockedByCircles(a, b, circles, radius = 0) {
  let best = null;
  for (const circle of circles) {
    const t = segmentCircleHit(a, b, circle, radius);
    if (t === null) continue;
    if (!best || t < best.t) {
      best = {
        circle, t,
        point: { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t },
      };
    }
  }
  return best;
}

export function lineOfSightBlocked(a, b, circles, radius = 0) {
  return segmentBlockedByCircles(a, b, circles, radius) !== null;
}

/**
 * How far a dash/teleport from `pos` along unit `dir` may travel before a
 * circle (expanded by the traveller's body `radius`) stops it. Returns
 * { end, travelled, blockedBy } — the end is always outside every circle,
 * stopping a hair before the face so the traveller never lands inside stone.
 */
export function clampDash(pos, dir, distance, radius, circles) {
  const start = pushOutOfCircles(pos, radius, circles);
  const target = { x: start.x + dir.x * distance, z: start.z + dir.z * distance };
  const hit = segmentBlockedByCircles(start, target, circles, radius);
  if (!hit) return { end: target, travelled: distance, blockedBy: null };
  const travelled = Math.max(0, hit.t * distance - 0.02);
  return {
    end: { x: start.x + dir.x * travelled, z: start.z + dir.z * travelled },
    travelled,
    blockedBy: hit.circle,
  };
}
