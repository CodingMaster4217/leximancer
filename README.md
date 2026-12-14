# Leximancer

First-person spell duels where your keyboard is the spellbook. Medieval arena,
low-poly greybox style, you vs a simple bot, best of three rounds.

Hold right mouse, type a spell from **Q/W/E/A/S/D**, left-click to fire it at
your crosshair. Typos bend the spell: one typo keeps power but ruins aim, two
typos weaken it, three or more can backfire. There is no backspace — release
right mouse and let the letters dissipate, or fire it anyway.

## Run it

No build step. Serve the folder statically and open it in a desktop browser:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

Three.js loads from a CDN import map, so the first load needs internet.
Opening `index.html` as a `file://` URL will not work (ES modules).

## Tests

```sh
node --test tests/*.test.mjs
```

`src/spells.js` is pure logic (spell data, edit-distance matching, chains,
unlocks, mana ladder) and `src/collision.js` holds the pure pillar-collision
helpers (push-out, segment blocking, dash/teleport clamping); both are
covered by the tests in `tests/`.

## Controls

- **WASD** move · **Mouse** look (pointer lock) · **Shift** sprint ·
  **Ctrl/C** crouch · **Space** jump
- **Hold Right Mouse** (wand stance): casting mode — type Q/W/E/A/S/D,
  **Space** chains a second spell, **Left Click** fires
- Release right mouse: buffer letters dissipate one by one over 2 seconds;
  re-hold to resume, typing resets the countdown
- **Hold Left Mouse** (not casting): charge power shot (10%→40% MP);
  **Right Click** cancels the charge, losing half the mana charged
- **1 / 2 / 3**: wand / weapon / shield stance (~0.7s swap)
- Weapon & shield stances: **Left** attack, **Right** block (hold)
- **R + letter**: chantless 1-letter magic while holding a weapon/shield.
  (W/A/S/D are movement keys, so chantless needs this two-key compromise;
  Q and E alone would only cover two of the six 1-letter spells.)
- **B**: toggle the right-side spell list (combination + name, shown by
  default; locked tiers are shaded) · **Esc**: pause
- A Q/W/E/A/S/D key already held for movement when casting starts does not
  enter the buffer; release it and press it again to type that letter

Loadout (sword or dagger; big or small shield) and practice mode
(bot passive) are chosen on the start screen.

## Implemented

- Medieval circular arena inside a full stadium: 10-tier stone seating bowl
  with ~2,000 instanced low-poly spectators (shader bobbing), outer wall with
  arched openings and rim columns, 8 towers with conical roofs and waving
  flags, hanging banners, royal box, fighter entrance gates with
  portcullises, moat ring, flickering braziers, gradient golden-hour sky,
  distant hills and castle silhouette
- Full casting loop: buffer with colour feedback, slow glide while casting,
  dissipation/resume, two-spell chains with a pause between casts
- Typo system: edit-distance matching, 1/2/3+ typo tiers, exact-only short
  spells, random tie-breaking, locked-tier backlash (85%)
- Time gating: medium 0:20, long 1:00, higher-letter 2:20; mana ladder
  100/130/170/250 at the same times, 6 MP/s regen after 1s
- All 14 prototype spells, including Delayed Casting (AWD: next spell fires
  5s later aiming at release, pays its usual MP, Disrupt only stops it while
  being cast, death does not cancel it)
- Ground circles: visible spells (Frostbite, Earthwall, Meteor) show their
  circle to the opponent; hidden spells only to the caster
- Power shot with charge/cancel, weapons and shields with block angles and
  chip damage, stamina (150, banded regen, exhaustion leaks), chantless magic
- Simple bot: minor strafing, ~0.45s/letter typing, ~10% typos, uses spells
  and all stances/weapons, blocks and melees up close
- Best of three, 3:00 rounds (higher HP wins on timeout, tie replays),
  rematch, practice mode, HUD (HP/MP/stamina/stance/buffer/timer/score),
  unlock announcements, right-side spell list shown by default (B toggles it)
- Spell animations (greybox particles/effects, capped and cleaned up each
  round): glowing typed letters orbit while casting (bot shows motes only),
  cast-release flash, Quickstep/Blink ghost trails, Haste aura and wind
  streaks, Barrier shell, Empower ring, Pulse shockwave, Disrupt shatter
  sparks, Fireball fire trail and explosion, Frostbite ice shards, Earthwall
  rising with dust, Delayed Casting floating rune marker, Meteor falling
  streak and impact shockwave, Void Lance glowing beam, Dragon's Wrath flame
  cone particles, power-shot charge glow and trail
- Arena pillars are solid: fighters slide around them, Blink/Quickstep stop
  at the pillar face instead of passing through, projectiles and Void Lance
  are blocked, and Pulse/Disrupt/Dragon's Wrath/area damage/melee do not hit
  through a pillar (area spells check centre-to-fighter line of sight, so a
  pillar at the edge of a blast may still shield someone behind it)
- Player hit feedback: red edge vignette plus a directional arc toward the
  damage source; backfire/backlash uses a violet self-hit cue, while a hit
  fully blocked or absorbed by Barrier gets only a subtle gold cue

## Not yet implemented / simplified

- Greybox art only: primitive viewmodels and bot, no downloaded assets,
  no character animation, no sound
- Bot aim is approximate (it aims at your position with a fixed error);
  bot does not chain spells, use Delayed Casting, or pre-empt unlocks
- Earthwall collision is a simple circle push-out, not true wall geometry;
  projectiles test walls by distance, not shape. Pillar collision is a
  vertical cylinder, so the square pillar caps/bases are approximated
- Dragon's Wrath cone damage ticks use the cast-time direction, not tracking
- No PvP/netcode, progression, extra arenas, or spectator reactions
- Pause restarts the match on resume (Esc exits pointer lock)
- All numbers are prototype test defaults, ready to tune after playtesting
