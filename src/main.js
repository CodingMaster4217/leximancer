// Leximancer prototype — medieval first-person spell duels by typing.
// Greybox/low-poly, no external assets. Three.js from CDN import map.
import * as THREE from "three";
import {
  SPELLS, spellByCombo, matchSpell, evaluateBuffer, bufferQuality,
  manaCapAt, isUnlocked, unlockTimeForTier, createCastKeyGuard,
} from "./spells.js";
import {
  pushOutOfCircles, segmentBlockedByCircles, lineOfSightBlocked, clampDash,
} from "./collision.js";
import {
  BOT_TUNING, chooseBotAction, botActionBuffer, botTypingSeconds, botTypoOverrides,
} from "./bot.js";

const $ = (id) => document.getElementById(id);
const ARENA_R = 28;
const ROUND_SECONDS = 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);

// ---------------------------------------------------------------- renderer
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
} catch (e) {
  $("overlay-note").textContent =
    "WebGL could not start in this browser, so the arena cannot be drawn. Try a recent desktop browser with hardware acceleration enabled.";
  throw e;
}
renderer.setSize(innerWidth, innerHeight);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
$("game").appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xf6c98a);
scene.fog = new THREE.Fog(0xe8c493, 95, 300);
const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.1, 700);
camera.up.set(0, 1, 0);
camera.rotation.order = "YXZ";
scene.add(camera);

scene.add(new THREE.HemisphereLight(0xffe3b8, 0x5a4632, 1.0));
const sun = new THREE.DirectionalLight(0xffd9a0, 1.9);
sun.position.set(-55, 42, 28);
sun.castShadow = true;
sun.shadow.camera.left = -62; sun.shadow.camera.right = 62;
sun.shadow.camera.top = 62; sun.shadow.camera.bottom = -62;
sun.shadow.mapSize.set(2048, 2048);
scene.add(sun);

const MAT = {
  stone: new THREE.MeshStandardMaterial({ color: 0x9a8f7d, flatShading: true }),
  stoneDark: new THREE.MeshStandardMaterial({ color: 0x6f6455, flatShading: true }),
  wood: new THREE.MeshStandardMaterial({ color: 0x7a5230, flatShading: true }),
  sand: new THREE.MeshStandardMaterial({ color: 0xc2a878, flatShading: true }),
  grass: new THREE.MeshStandardMaterial({ color: 0x5d7a44, flatShading: true }),
  iron: new THREE.MeshStandardMaterial({ color: 0xb8bcc4, flatShading: true, metalness: 0.6, roughness: 0.4 }),
  gold: new THREE.MeshStandardMaterial({ color: 0xd9a83b, flatShading: true, metalness: 0.5, roughness: 0.35 }),
  robe: new THREE.MeshStandardMaterial({ color: 0x4a3a7a, flatShading: true }),
  robeBot: new THREE.MeshStandardMaterial({ color: 0x7a2e2e, flatShading: true }),
  skin: new THREE.MeshStandardMaterial({ color: 0xe0b08a, flatShading: true }),
  banner: new THREE.MeshStandardMaterial({ color: 0x8e2f3c, flatShading: true, side: THREE.DoubleSide }),
  banner2: new THREE.MeshStandardMaterial({ color: 0x2f4a8e, flatShading: true, side: THREE.DoubleSide }),
};

const pillars = []; // {x, z, r}

// Stadium animation registry (flames/lights flicker on CPU, crowd/banners
// animate in vertex shaders via the shared time uniform).
const stadiumAnim = { time: null, flames: [], lights: [], flags: [], crowdCount: 0 };
function waveify(material) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = stadiumAnim.time;
    shader.vertexShader = "uniform float uTime;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
       float waveAmt = smoothstep(-1.2, 1.2, position.x);
       transformed.z += sin(position.x * 2.6 + position.y * 1.4 + uTime * 4.2) * 0.16 * waveAmt;
       transformed.x += sin(uTime * 2.1 + position.y) * 0.03 * waveAmt;`);
  };
  return material;
}
function updateStadium(t) {
  if (stadiumAnim.time) stadiumAnim.time.value = t;
  stadiumAnim.flames.forEach((f, i) => {
    const flick = 0.85 + Math.sin(t * 11 + i * 2.7) * 0.14 + Math.sin(t * 23 + i) * 0.08;
    f.scale.set(flick, 0.9 + Math.sin(t * 13 + i * 1.9) * 0.22, flick);
    f.rotation.y = t * 2 + i;
  });
  stadiumAnim.lights.forEach((l, i) => {
    l.intensity = 24 + Math.sin(t * 10 + i * 3.1) * 5 + Math.sin(t * 27 + i) * 3;
  });
}

function buildArena() {
  const ground = new THREE.Mesh(new THREE.CircleGeometry(240, 48), MAT.grass);
  ground.rotation.x = -Math.PI / 2; ground.position.y = -0.02; ground.receiveShadow = true;
  scene.add(ground);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(ARENA_R, 48), MAT.sand);
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
  scene.add(floor);
  const ring = new THREE.Mesh(new THREE.RingGeometry(ARENA_R - 0.6, ARENA_R, 48),
    new THREE.MeshBasicMaterial({ color: 0x8a6d3b, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.01;
  scene.add(ring);

  // Pillars for cover.
  const pillarGeo = new THREE.CylinderGeometry(1.1, 1.3, 7, 8);
  const capGeo = new THREE.BoxGeometry(3, 0.7, 3);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const x = Math.cos(a) * 16, z = Math.sin(a) * 16;
    const p = new THREE.Mesh(pillarGeo, MAT.stone);
    p.position.set(x, 3.5, z); p.castShadow = true; p.receiveShadow = true;
    const cap = new THREE.Mesh(capGeo, MAT.stoneDark);
    cap.position.set(x, 7.2, z); cap.castShadow = true;
    const base = new THREE.Mesh(capGeo, MAT.stoneDark);
    base.position.set(x, 0.35, z);
    scene.add(p, cap, base);
    pillars.push({ x, z, r: 1.5 });
  }

  // Magic barrier.
  const barrier = new THREE.Mesh(
    new THREE.CylinderGeometry(ARENA_R, ARENA_R, 12, 48, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x7ab8ff, transparent: true, opacity: 0.14,
      side: THREE.DoubleSide, depthWrite: false }));
  barrier.position.y = 6;
  scene.add(barrier);
  const barrierTop = new THREE.Mesh(new THREE.TorusGeometry(ARENA_R, 0.12, 8, 64),
    new THREE.MeshBasicMaterial({ color: 0xaad4ff, transparent: true, opacity: 0.7 }));
  barrierTop.rotation.x = Math.PI / 2; barrierTop.position.y = 12;
  scene.add(barrierTop);

  // ------------------------------------------------------------ stadium
  // Full medieval stadium enclosing the arena, purely visual and outside
  // the magic barrier. Instanced crowd/columns/arches keep draw calls low;
  // crowd bobbing and banner waving run in vertex shaders (no CPU loop).
  const stadiumTime = { value: 0 };
  stadiumAnim.time = stadiumTime;

  // Gradient golden-hour sky dome.
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(280, 24, 14),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        top: { value: new THREE.Color(0x5f8fce) },
        horizon: { value: new THREE.Color(0xf6c98a) },
        bottom: { value: new THREE.Color(0x8a7a5f) },
      },
      vertexShader: `varying vec3 vP; void main(){ vP = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `varying vec3 vP; uniform vec3 top; uniform vec3 horizon;
        uniform vec3 bottom;
        void main(){ float h = normalize(vP).y;
          vec3 c = h > 0.12 ? mix(horizon, top, smoothstep(0.12, 0.65, h))
                            : mix(bottom, horizon, smoothstep(-0.25, 0.12, h));
          gl_FragColor = vec4(c, 1.0); }`,
    }));
  scene.add(sky);

  // Distant hills + castle silhouette beyond the stadium.
  const hillMat = new THREE.MeshStandardMaterial({ color: 0x4d6b52, flatShading: true });
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + 0.22;
    const hill = new THREE.Mesh(new THREE.ConeGeometry(rand(38, 62), rand(16, 30), 7), hillMat);
    hill.position.set(Math.cos(a) * rand(165, 205), 0, Math.sin(a) * rand(165, 205));
    scene.add(hill);
  }
  for (let i = 0; i < 5; i++) {
    const a = 0.7 + i * 0.16;
    const tower = new THREE.Mesh(new THREE.CylinderGeometry(5, 6.5, 34 + i * 4, 8), MAT.stoneDark);
    tower.position.set(Math.cos(a) * 150, 17 + i * 2, Math.sin(a) * 150);
    const roof = new THREE.Mesh(new THREE.ConeGeometry(6.8, 11, 8), MAT.banner);
    roof.position.set(tower.position.x, 39 + i * 4, tower.position.z);
    scene.add(tower, roof);
  }

  // Sand surround + water moat ring between barrier and stands.
  const surround = new THREE.Mesh(new THREE.RingGeometry(ARENA_R, ARENA_R + 5.5, 64), MAT.sand);
  surround.rotation.x = -Math.PI / 2; surround.position.y = -0.01;
  surround.receiveShadow = true;
  scene.add(surround);
  const moat = new THREE.Mesh(new THREE.RingGeometry(ARENA_R + 3.4, ARENA_R + 5.2, 64),
    new THREE.MeshStandardMaterial({ color: 0x2e6b8a, flatShading: true,
      metalness: 0.35, roughness: 0.25 }));
  moat.rotation.x = -Math.PI / 2; moat.position.y = 0.02;
  scene.add(moat);
  // Low arena wall inside the moat.
  const lowWall = new THREE.Mesh(
    new THREE.CylinderGeometry(ARENA_R + 3.2, ARENA_R + 3.2, 1.1, 64, 1, true), MAT.stoneDark);
  lowWall.position.y = 0.55;
  scene.add(lowWall);

  // Tiered seating bowl: 10 stone rows with risers and wooden benches.
  const ROWS = 10, ROW_R0 = ARENA_R + 7.5, ROW_DR = 1.95, ROW_Y0 = 1.6, ROW_DY = 1.08;
  const benchMats = [];
  const dummy = new THREE.Object3D();
  for (let row = 0; row < ROWS; row++) {
    const r = ROW_R0 + row * ROW_DR, y = ROW_Y0 + row * ROW_DY;
    const tread = new THREE.Mesh(new THREE.RingGeometry(r - 1.05, r + 1.05, 72),
      row % 2 ? MAT.stone : MAT.stoneDark);
    tread.rotation.x = -Math.PI / 2; tread.position.y = y;
    tread.receiveShadow = true;
    const riser = new THREE.Mesh(
      new THREE.CylinderGeometry(r - 1.05, r - 1.05, ROW_DY + 0.15, 72, 1, true), MAT.stoneDark);
    riser.position.y = y - ROW_DY / 2;
    scene.add(tread, riser);
    const benches = Math.floor((Math.PI * 2 * r) / 4.4);
    for (let i = 0; i < benches; i++) {
      const a = (i / benches) * Math.PI * 2;
      dummy.position.set(Math.cos(a) * r, y + 0.28, Math.sin(a) * r);
      dummy.rotation.set(0, -a - Math.PI / 2, 0);
      dummy.updateMatrix();
      benchMats.push(dummy.matrix.clone());
    }
  }
  const benchMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(4.1, 0.18, 0.85), MAT.wood, benchMats.length);
  benchMats.forEach((m, i) => benchMesh.setMatrixAt(i, m));
  scene.add(benchMesh);

  // Crowd: instanced low-poly bodies + heads, varied colours, shader bob.
  // Gaps left at the two fighter gates (north/south) and the royal box.
  const crowdSpots = [];
  for (let row = 0; row < ROWS; row++) {
    const r = ROW_R0 + row * ROW_DR, y = ROW_Y0 + row * ROW_DY;
    const count = Math.floor((Math.PI * 2 * r) / 1.18);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + row * 0.037;
      const deg = ((a * 180 / Math.PI) % 360 + 360) % 360;
      const nearGate = Math.min(Math.abs(deg - 90), Math.abs(deg - 270)) < 4.5;
      const nearRoyal = Math.abs(deg - 270) < 13 && row >= 3 && row <= 7;
      if (nearGate || nearRoyal || Math.random() < 0.14) continue;
      crowdSpots.push({ x: Math.cos(a) * r, y: y + 0.85, z: Math.sin(a) * r, a });
    }
  }
  const bobify = (material, amp) => {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = stadiumTime;
      shader.vertexShader = "uniform float uTime;\n" + shader.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
         #ifdef USE_INSTANCING
           float phase = instanceMatrix[3][0] * 1.7 + instanceMatrix[3][2] * 2.3;
           transformed.y += abs(sin(uTime * 2.6 + phase)) * ${amp.toFixed(3)};
         #endif`);
    };
    return material;
  };
  const crowdBodies = new THREE.InstancedMesh(
    new THREE.ConeGeometry(0.44, 1.2, 6),
    bobify(new THREE.MeshStandardMaterial({ flatShading: true }), 0.14),
    crowdSpots.length);
  const crowdHeads = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.27, 7, 6),
    bobify(new THREE.MeshStandardMaterial({ flatShading: true }), 0.14),
    crowdSpots.length);
  const palette = [0x8e2f3c, 0x2f4a8e, 0x3f6b3a, 0x8a6d3b, 0x5b3a7a, 0xa85b2a,
    0x707a84, 0xc2b280, 0x7a2e4d, 0x2e6b6b];
  const tmpColor = new THREE.Color();
  crowdSpots.forEach((s, i) => {
    dummy.position.set(s.x, s.y, s.z);
    dummy.rotation.set(0, -s.a - Math.PI / 2, 0);
    dummy.scale.setScalar(rand(0.88, 1.08));
    dummy.updateMatrix();
    crowdBodies.setMatrixAt(i, dummy.matrix);
    crowdBodies.setColorAt(i, tmpColor.setHex(palette[i % palette.length])
      .offsetHSL(rand(-0.03, 0.03), 0, rand(-0.07, 0.07)));
    dummy.position.y = s.y + 0.82 * dummy.scale.y;
    dummy.updateMatrix();
    crowdHeads.setMatrixAt(i, dummy.matrix);
    crowdHeads.setColorAt(i, tmpColor.setHSL(0.07, rand(0.3, 0.55), rand(0.45, 0.72)));
  });
  dummy.scale.setScalar(1);
  scene.add(crowdBodies, crowdHeads);
  stadiumAnim.crowdCount = crowdSpots.length;

  // Outer stone wall with arched openings, rim columns and arches.
  const WALL_R = ROW_R0 + ROWS * ROW_DR + 3.2; // ~58
  const wall = new THREE.Mesh(
    new THREE.CylinderGeometry(WALL_R, WALL_R, 19, 72, 1, true),
    new THREE.MeshStandardMaterial({ color: 0x8d8171, flatShading: true,
      side: THREE.DoubleSide }));
  wall.position.y = 9.5;
  scene.add(wall);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(WALL_R, 0.55, 6, 72), MAT.stoneDark);
  rim.rotation.x = Math.PI / 2; rim.position.y = 19;
  scene.add(rim);
  const BAYS = 36;
  const archDark = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(3.4, 7.5),
    new THREE.MeshBasicMaterial({ color: 0x241d16, side: THREE.DoubleSide }), BAYS);
  const archTop = new THREE.InstancedMesh(
    new THREE.TorusGeometry(1.85, 0.34, 6, 12, Math.PI), MAT.stoneDark, BAYS);
  const rimCols = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.42, 0.5, 4.6, 7), MAT.stone, BAYS);
  for (let i = 0; i < BAYS; i++) {
    const a = (i / BAYS) * Math.PI * 2;
    const x = Math.cos(a) * (WALL_R - 0.25), z = Math.sin(a) * (WALL_R - 0.25);
    dummy.position.set(x, 13.6, z);
    dummy.rotation.set(0, -a - Math.PI / 2, 0);
    dummy.updateMatrix();
    archDark.setMatrixAt(i, dummy.matrix);
    dummy.position.y = 17.35;
    dummy.updateMatrix();
    archTop.setMatrixAt(i, dummy.matrix);
    const ca = a + Math.PI / BAYS;
    dummy.position.set(Math.cos(ca) * (WALL_R - 0.4), 16.7, Math.sin(ca) * (WALL_R - 0.4));
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    rimCols.setMatrixAt(i, dummy.matrix);
  }
  scene.add(archDark, archTop, rimCols);

  // Towers at intervals around the rim, conical roofs, lit windows, flags.
  const flagMats = [MAT.banner, MAT.banner2];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const x = Math.cos(a) * WALL_R, z = Math.sin(a) * WALL_R;
    const tower = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 4.1, 27, 9), MAT.stone);
    tower.position.set(x, 13.5, z);
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(3.9, 3.9, 1.1, 9), MAT.stoneDark);
    collar.position.set(x, 26.4, z);
    const roof = new THREE.Mesh(new THREE.ConeGeometry(4.6, 7.5, 9), MAT.banner);
    roof.position.set(x, 30.6, z);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 3.4, 5), MAT.wood);
    pole.position.set(x, 35.6, z);
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 0.95, 8, 1),
      waveify(flagMats[i % 2].clone()));
    flag.position.set(x + Math.cos(a + Math.PI / 2) * 1.05, 36.6,
      z + Math.sin(a + Math.PI / 2) * 1.05);
    flag.rotation.y = -a;
    stadiumAnim.flags.push(flag);
    scene.add(tower, collar, roof, pole, flag);
    for (let w = 0; w < 3; w++) {
      const win = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 1.3),
        new THREE.MeshBasicMaterial({ color: 0xffc46b }));
      const wa = a + Math.PI; // face the arena
      win.position.set(x + Math.cos(wa) * 3.55, 15 + w * 4.2, z + Math.sin(wa) * 3.55);
      win.lookAt(0, 15 + w * 4.2, 0);
      scene.add(win);
    }
  }

  // Hanging banners between arches, waving in the vertex shader.
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2 + Math.PI / 18;
    const cloth = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 4.6, 6, 8),
      waveify(flagMats[i % 2].clone()));
    cloth.position.set(Math.cos(a) * (WALL_R - 1.1), 13.4, Math.sin(a) * (WALL_R - 1.1));
    cloth.lookAt(0, 13.4, 0);
    const crest = new THREE.Mesh(new THREE.CircleGeometry(0.62, 8), MAT.gold);
    crest.position.set(Math.cos(a) * (WALL_R - 1.45), 14.3, Math.sin(a) * (WALL_R - 1.45));
    crest.lookAt(0, 14.3, 0);
    stadiumAnim.flags.push(cloth);
    scene.add(cloth, crest);
  }

  // Royal box: canopied viewing platform behind the bot (north, -z).
  {
    const box = new THREE.Group();
    const platform = new THREE.Mesh(new THREE.BoxGeometry(13, 1, 6), MAT.stoneDark);
    platform.position.y = 6.2;
    const back = new THREE.Mesh(new THREE.BoxGeometry(13, 6.5, 0.7), MAT.wood);
    back.position.set(0, 9.6, -2.8);
    const canopy = new THREE.Mesh(new THREE.ConeGeometry(8.6, 3.2, 4), MAT.banner);
    canopy.position.y = 14.6; canopy.rotation.y = Math.PI / 4;
    canopy.scale.set(1, 1, 0.55);
    box.add(platform, back, canopy);
    for (const sx of [-6, 6]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.36, 6.8, 7), MAT.gold);
      post.position.set(sx, 9.8, 2.5);
      box.add(post);
    }
    const rail = new THREE.Mesh(new THREE.BoxGeometry(13, 0.85, 0.3), MAT.gold);
    rail.position.set(0, 7.1, 2.9);
    box.add(rail);
    for (let i = 0; i < 5; i++) {
      const noble = new THREE.Mesh(new THREE.ConeGeometry(0.52, 1.5, 7),
        i === 2 ? MAT.gold : (i % 2 ? MAT.banner : MAT.banner2));
      noble.position.set(-4.4 + i * 2.2, 7.5, 0.6);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 8, 7), MAT.skin);
      head.position.set(noble.position.x, 8.55, 0.6);
      box.add(noble, head);
    }
    box.position.set(0, 0, -(ROW_R0 + 4.5 * ROW_DR));
    scene.add(box);
  }

  // Fighter entrance gates (north/south, behind each spawn).
  for (const s of [1, -1]) {
    const gate = new THREE.Group();
    const dark = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 6.4),
      new THREE.MeshBasicMaterial({ color: 0x1c1610 }));
    dark.position.y = 3.2;
    const arch = new THREE.Mesh(new THREE.TorusGeometry(2.75, 0.5, 7, 14, Math.PI), MAT.stoneDark);
    arch.position.y = 6.4;
    gate.add(dark, arch);
    for (let b = 0; b < 7; b++) { // portcullis bars
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 6.2, 5), MAT.iron);
      bar.position.set(-2.1 + b * 0.7, 3.1, 0.18);
      gate.add(bar);
    }
    for (const sx of [-3.4, 3.4]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.68, 7.6, 8), MAT.stone);
      post.position.set(sx, 3.8, 0.2);
      gate.add(post);
    }
    gate.position.set(0, 0, s * (ARENA_R + 6.4));
    if (s < 0) gate.rotation.y = Math.PI;
    scene.add(gate);
  }

  // Braziers around the arena ring: flickering flames, few real lights.
  const BRAZIERS = 16;
  const bowlMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.85, 0.4, 0.7, 8), MAT.iron, BRAZIERS);
  const standMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.16, 0.3, 2.6, 6), MAT.stoneDark, BRAZIERS);
  const flameGeo = new THREE.ConeGeometry(0.55, 1.7, 8);
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xffa63b, transparent: true, opacity: 0.9 });
  for (let i = 0; i < BRAZIERS; i++) {
    const a = (i / BRAZIERS) * Math.PI * 2 + Math.PI / BRAZIERS;
    const x = Math.cos(a) * (ARENA_R + 2.1), z = Math.sin(a) * (ARENA_R + 2.1);
    dummy.position.set(x, 1.3, z); dummy.rotation.set(0, 0, 0); dummy.updateMatrix();
    standMesh.setMatrixAt(i, dummy.matrix);
    dummy.position.y = 2.85; dummy.updateMatrix();
    bowlMesh.setMatrixAt(i, dummy.matrix);
    const flame = new THREE.Mesh(flameGeo, flameMat);
    flame.position.set(x, 3.9, z);
    stadiumAnim.flames.push(flame);
    scene.add(flame);
    if (i % 4 === 0) {
      const light = new THREE.PointLight(0xff9a3b, 26, 30, 1.6);
      light.position.set(x, 4.4, z);
      stadiumAnim.lights.push(light);
      scene.add(light);
    }
  }
  scene.add(bowlMesh, standMesh);
}
buildArena();

// ---------------------------------------------------------------- entities
function makeFighter(isBot) {
  return {
    isBot, name: isBot ? "Bot" : "You",
    pos: new THREE.Vector3(), vel: new THREE.Vector3(),
    yaw: 0, pitch: 0, vy: 0, grounded: true, crouch: false,
    hp: 100, mp: 100, stamina: 150,
    stance: "wand", swapTimer: 0, weapon: "sword", shield: "small",
    blocking: false, attackCooldown: 0, swingTimer: 0,
    hasteUntil: 0, slowUntil: 0, barrierHp: 0, barrierUntil: 0, empowered: false,
    disruptedUntil: 0, delayedFlag: false, lastSpendAt: -10, lastStaminaSpendAt: -10,
    casting: false, buffer: "", dissipateAt: 0, glideDir: new THREE.Vector3(),
    charge: 0, charging: false,
    // bot brain
    thinkAt: 0, castEndsAt: 0, pendingCast: null, strafeDir: 1, strafeUntil: 0,
    delayedReadyAt: 0, powerReadyAt: 0, targetCharge: 0,
  };
}
const player = makeFighter(false);
const bot = makeFighter(true);

const game = {
  state: "menu", // menu | countdown | fighting | roundEnd | matchEnd | paused
  practice: false, round: 1, score: { player: 0, bot: 0 },
  roundTime: 0, stateTimer: 0, announced: new Set(), lastTime: performance.now(),
  pausedFrom: null, // state to return to on resume
};

// Virtual game clock: every gameplay timestamp (buffs, dissipation, delayed
// casts, bot think/cast times, effect lifetimes) reads now(), so freezing
// now() during pause freezes the whole round exactly where it left off.
const clock = { pausedTotal: 0, pausedAt: null }; // pausedAt: wall seconds
function now() {
  const wall = performance.now() / 1000;
  return (clock.pausedAt ?? wall) - clock.pausedTotal;
}
function freezeClock() {
  if (clock.pausedAt === null) clock.pausedAt = performance.now() / 1000;
}
function unfreezeClock() {
  if (clock.pausedAt !== null) {
    clock.pausedTotal += performance.now() / 1000 - clock.pausedAt;
    clock.pausedAt = null;
  }
}

// Bot low-poly model.
const botGroup = new THREE.Group();
{
  const robe = new THREE.Mesh(new THREE.ConeGeometry(0.62, 1.7, 8), MAT.robeBot);
  robe.position.y = 0.85; robe.castShadow = true;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.3, 9, 8), MAT.skin);
  head.position.y = 1.95;
  const hat = new THREE.Mesh(new THREE.ConeGeometry(0.46, 0.95, 8), MAT.robeBot);
  hat.position.y = 2.5; hat.rotation.z = 0.12;
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.07, 10), MAT.robeBot);
  brim.position.y = 2.12;
  botGroup.add(robe, head, hat, brim);
}
const botHeld = {};
function heldMesh(kind) {
  const g = new THREE.Group();
  if (kind === "wand") {
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.045, 0.85, 6), MAT.wood);
    stick.rotation.x = Math.PI / 2.4;
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.09),
      new THREE.MeshBasicMaterial({ color: 0x7ab8ff }));
    gem.position.set(0, 0.32, -0.32);
    g.add(stick, gem);
  } else if (kind === "sword" || kind === "dagger") {
    const len = kind === "sword" ? 0.95 : 0.55;
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.035, len, 0.11), MAT.iron);
    blade.position.y = len / 2 + 0.12;
    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.3), MAT.gold);
    guard.position.y = 0.12;
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.24, 6), MAT.wood);
    g.add(blade, guard, grip);
  } else { // shield
    const big = kind === "bigshield";
    const board = new THREE.Mesh(
      new THREE.CylinderGeometry(big ? 0.85 : 0.55, big ? 0.85 : 0.55, 0.08, 18), MAT.wood);
    board.rotation.x = Math.PI / 2;
    const boss = new THREE.Mesh(new THREE.SphereGeometry(big ? 0.24 : 0.17, 9, 7), MAT.iron);
    boss.position.z = -0.07;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(big ? 0.85 : 0.55, 0.045, 7, 22), MAT.iron);
    g.add(board, boss, rim);
  }
  return g;
}
for (const kind of ["wand", "sword", "dagger", "smallshield", "bigshield"]) {
  botHeld[kind] = heldMesh(kind);
  botHeld[kind].position.set(0.55, 1.35, -0.25);
  botHeld[kind].visible = false;
  botGroup.add(botHeld[kind]);
}
scene.add(botGroup);

// Player viewmodels attached to camera.
const viewHeld = {};
for (const kind of ["wand", "sword", "dagger", "smallshield", "bigshield"]) {
  viewHeld[kind] = heldMesh(kind);
  viewHeld[kind].position.set(0.42, -0.42, -0.75);
  viewHeld[kind].rotation.set(0.25, -0.15, 0);
  viewHeld[kind].visible = false;
  camera.add(viewHeld[kind]);
}
viewHeld.bigshield.position.set(0, -0.25, -0.8);
viewHeld.smallshield.position.set(-0.48, -0.4, -0.7);

// Ground-circle indicators.
function makeCircle(color) {
  const m = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 36),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85,
      side: THREE.DoubleSide, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.y = 0.05; m.visible = false;
  scene.add(m);
  return m;
}
const playerCircle = makeCircle(0xffd97a);
const botCircle = makeCircle(0xff5a4d);

// Transient effects: projectiles, areas, walls, beams, particles.
// Particle counts are capped and geometries/materials disposed on removal so
// spell animation stays cheap and never leaks across rounds.
const projectiles = []; // {mesh, vel, owner, dmg, splash, kind}
const areas = [];       // {at, pos, radius, dmg, owner, kind, scale}
const walls = [];       // {mesh, hp, until, pos, r, bornAt}
const effects = [];     // {mesh, until, grow, vels, fade, spin, vel, update}
const delayedCasts = []; // {at, owner, spell, damageScale, aimErrorDeg}
const pendingChainCasts = []; // {at, doCast} second chain segment, game-clock timed
const MAX_PARTICLES = 2600;

const SPELL_COLORS = {
  dash: 0xaad4ff, haste: 0x7dff8a, barrier: 0x7ab8ff, empower: 0xffd97a,
  pulse: 0xc9a0ff, blink: 0xc9a0ff, disrupt: 0xffd97a, delayed: 0x9a8fb0,
  fireball: 0xff7a2e, frostbite: 0xaad4ff, earthwall: 0xc9a878,
  meteor: 0xff7a2e, voidlance: 0xb46bff, dragon: 0xff6a2e,
};

function activeParticleCount() {
  let n = 0;
  for (const e of effects) if (e.vels) n += e.vels.length;
  return n;
}
function spawnParticles(pos, color, count = 26, speed = 5, life = 0.7, size = 0.09, opts = {}) {
  count = Math.min(count, MAX_PARTICLES - activeParticleCount());
  if (count <= 0) return;
  const geo = new THREE.BufferGeometry();
  const positions = new Float32Array(count * 3);
  const vels = [];
  for (let i = 0; i < count; i++) {
    positions.set([pos.x + rand(-1, 1) * (opts.spread || 0),
      pos.y + rand(-1, 1) * (opts.spread || 0),
      pos.z + rand(-1, 1) * (opts.spread || 0)], i * 3);
    const v = opts.dir
      ? opts.dir.clone().add(new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1))
          .multiplyScalar(opts.cone ?? 0.45)).normalize()
      : new THREE.Vector3(rand(-1, 1), rand(opts.minY ?? -0.4, opts.maxY ?? 1.2), rand(-1, 1)).normalize();
    vels.push(v.multiplyScalar(rand(speed * 0.4, speed)));
  }
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const points = new THREE.Points(geo, new THREE.PointsMaterial({
    color, size, transparent: true, opacity: 0.95, depthWrite: false }));
  points.userData.baseOpacity = 0.95;
  scene.add(points);
  effects.push({ mesh: points, start: now(), until: now() + life, vels,
    gravity: opts.gravity ?? -6, fade: true });
}
function flashMesh(mesh, seconds, grow = 0, opts = {}) {
  scene.add(mesh);
  if (opts.fade !== false) {
    mesh.traverse((o) => {
      if (o.material) {
        o.material = o.material.clone();
        o.material.transparent = true;
        o.userData.baseOpacity = o.material.opacity ?? 1;
      }
    });
  }
  effects.push({ mesh, start: now(), until: now() + seconds, grow,
    fade: opts.fade !== false, spin: opts.spin || null, vel: opts.vel || null,
    scaleTo: opts.scaleTo ?? null, update: opts.update || null });
  return mesh;
}
function disposeEffect(e) {
  scene.remove(e.mesh);
  e.mesh.traverse?.((o) => {
    o.geometry?.dispose?.();
    if (o.material && !o.userData.sharedMaterial) o.material.dispose?.();
  });
}
// Expanding flat ring (shockwaves, cast flashes, impacts).
function spawnRing(pos, color, maxRadius = 3, seconds = 0.45, y = null) {
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.05, 8, 40),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false }));
  ring.rotation.x = Math.PI / 2;
  ring.position.copy(pos);
  if (y !== null) ring.position.y = y;
  ring.scale.setScalar(0.2);
  return flashMesh(ring, seconds, 0, { scaleTo: maxRadius });
}
function spawnBurst(pos, color, count = 24, speed = 5, life = 0.6, size = 0.11) {
  spawnParticles(pos, color, count, speed, life, size);
  spawnRing(pos, color, 1.6, Math.min(0.4, life));
}

// --- persistent fighter FX: casting runes, auras, delayed marker ---
const letterTextures = {};
for (const ch of "QWEASD") {
  const c = document.createElement("canvas");
  c.width = c.height = 96;
  const g = c.getContext("2d");
  g.font = "bold 64px Georgia, serif";
  g.textAlign = "center"; g.textBaseline = "middle";
  g.shadowColor = "#ffd97a"; g.shadowBlur = 14;
  g.fillStyle = "#ffe9b0";
  g.fillText(ch, 48, 52);
  letterTextures[ch] = new THREE.CanvasTexture(c);
}
const moteGeo = new THREE.OctahedronGeometry(0.055);
function makeFighterFx(isBot) {
  const color = isBot ? 0xff9a7a : 0xffd97a;
  const cast = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.02, 8, 36),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthWrite: false }));
  ring.rotation.x = Math.PI / 2.6;
  cast.add(ring);
  const motes = [];
  for (let i = 0; i < 10; i++) {
    const m = new THREE.Mesh(moteGeo,
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 }));
    m.userData.sharedMaterial = false;
    cast.add(m); motes.push(m);
  }
  const letters = [];
  if (!isBot) {
    for (let i = 0; i < 10; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({
        map: letterTextures.Q, transparent: true, depthWrite: false }));
      sp.scale.setScalar(0.24);
      cast.add(sp); letters.push(sp);
    }
  }
  cast.visible = false;
  scene.add(cast);

  const hasteRing = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.045, 8, 32),
    new THREE.MeshBasicMaterial({ color: 0x7dff8a, transparent: true, opacity: 0.75, depthWrite: false }));
  hasteRing.rotation.x = Math.PI / 2; hasteRing.visible = false;
  scene.add(hasteRing);

  const barrierShell = new THREE.Mesh(new THREE.SphereGeometry(1.15, 18, 12),
    new THREE.MeshBasicMaterial({ color: 0x7ab8ff, transparent: true, opacity: 0.16,
      side: isBot ? THREE.FrontSide : THREE.BackSide, depthWrite: false }));
  barrierShell.visible = false;
  scene.add(barrierShell);

  const empowerRing = new THREE.Mesh(new THREE.TorusGeometry(0.7, 0.04, 8, 32),
    new THREE.MeshBasicMaterial({ color: 0xffd97a, transparent: true, opacity: 0.9, depthWrite: false }));
  empowerRing.rotation.x = Math.PI / 2; empowerRing.visible = false;
  scene.add(empowerRing);

  const delayedMarker = new THREE.Group();
  const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.22),
    new THREE.MeshBasicMaterial({ color: 0xb46bff, transparent: true, opacity: 0.95 }));
  const orbit = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.025, 8, 28),
    new THREE.MeshBasicMaterial({ color: 0x9a8fb0, transparent: true, opacity: 0.9, depthWrite: false }));
  orbit.rotation.x = Math.PI / 2.4;
  delayedMarker.add(gem, orbit);
  delayedMarker.visible = false;
  scene.add(delayedMarker);

  return { cast, ring, motes, letters, hasteRing, barrierShell, empowerRing,
    delayedMarker, gem, orbit, trailAt: 0 };
}
const playerFx = makeFighterFx(false);
const botFx = makeFighterFx(true);
const fxOf = (f) => (f === player ? playerFx : botFx);

// Power-shot charge glow in camera space, at the wand tip.
const chargeGlow = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 10),
  new THREE.MeshBasicMaterial({ color: 0xaad4ff, transparent: true, opacity: 0.9, depthWrite: false }));
chargeGlow.position.set(0.42, -0.18, -0.95);
chargeGlow.visible = false;
camera.add(chargeGlow);

// Same telegraph for the bot, in world space at its wand, so a charging
// power shot can be read and dodged/blocked like the player's.
const botChargeGlow = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10),
  new THREE.MeshBasicMaterial({ color: 0xaad4ff, transparent: true, opacity: 0.9, depthWrite: false }));
botChargeGlow.visible = false;
scene.add(botChargeGlow);

function roundElapsed() { return game.state === "fighting" ? game.roundTime : 0; }

// ---------------------------------------------------------------- combat
function opponentOf(f) { return f === player ? bot : player; }
function eyePos(f) { return f.pos.clone().add(new THREE.Vector3(0, f.crouch ? 1.15 : 1.62, 0)); }
function facingDir(f) {
  return new THREE.Vector3(
    -Math.sin(f.yaw) * Math.cos(f.pitch), Math.sin(f.pitch),
    -Math.cos(f.yaw) * Math.cos(f.pitch)).normalize();
}
function spendMp(f, amount) {
  f.mp = Math.max(0, f.mp - amount);
  f.lastSpendAt = roundElapsed();
}
function spendStamina(f, amount) {
  f.stamina = Math.max(0, f.stamina - amount);
  f.lastStaminaSpendAt = roundElapsed();
}

function announce(text, seconds = 2.2) {
  const el = $("announce");
  el.textContent = text;
  el.style.opacity = 1;
  clearTimeout(announce._t);
  announce._t = setTimeout(() => { el.style.opacity = 0; }, seconds * 1000);
}
function message(text, seconds = 2.6) {
  const el = $("message");
  el.textContent = text;
  clearTimeout(message._t);
  message._t = setTimeout(() => { el.textContent = ""; }, seconds * 1000);
}

function restartHitAnimation(el) {
  el.classList.remove("flash");
  // Restart the CSS animation even when hits land in quick succession.
  void el.offsetWidth;
  el.classList.add("flash");
}
function clearHitIndicator() {
  for (const id of ["hit-vignette", "hit-direction"]) {
    $(id).classList.remove("flash", "self", "blocked");
  }
}
function showPlayerHit(sourcePos, { self = false, blocked = false } = {}) {
  const vignette = $("hit-vignette");
  const direction = $("hit-direction");
  vignette.classList.toggle("self", self && !blocked);
  vignette.classList.toggle("blocked", blocked);
  restartHitAnimation(vignette);

  if (blocked || !sourcePos) {
    direction.classList.remove("flash", "self");
    return;
  }
  const dx = sourcePos.x - player.pos.x;
  const dz = sourcePos.z - player.pos.z;
  if (Math.hypot(dx, dz) < 0.05) {
    direction.classList.remove("flash", "self");
    return;
  }
  const forwardX = -Math.sin(player.yaw), forwardZ = -Math.cos(player.yaw);
  const rightX = Math.cos(player.yaw), rightZ = -Math.sin(player.yaw);
  const localForward = dx * forwardX + dz * forwardZ;
  const localRight = dx * rightX + dz * rightZ;
  const degrees = THREE.MathUtils.radToDeg(Math.atan2(localRight, localForward));
  direction.style.transform =
    `translate(-50%, -50%) rotate(${degrees}deg)`;
  direction.classList.toggle("self", self);
  restartHitAnimation(direction);
}

// Returns true if the hit was blocked (fully or chipped).
function applyDamage(target, rawDamage, sourcePos, attacker) {
  if (game.state !== "fighting" || target.hp <= 0) return false;
  let dmg = rawDamage;
  if (target.blocking && target.swapTimer <= 0) {
    const toSource = sourcePos.clone().sub(target.pos); toSource.y = 0;
    const facing = facingDir(target); facing.y = 0;
    const angle = THREE.MathUtils.radToDeg(
      Math.acos(clamp(facing.normalize().dot(toSource.normalize()), -1, 1)));
    let blockAngle = 0, chip = 0, cost = 0;
    if (target.stance === "weapon" && target.weapon === "sword") {
      blockAngle = 50; chip = 0.5; cost = 15;
    } else if (target.stance === "shield" || (target.stance === "weapon" && target.shield === "small")) {
      const big = target.shield === "big";
      blockAngle = big ? 120 : 70;
      cost = clamp(rawDamage * (big ? 0.3 : 0.5), big ? 5 : 8, big ? 10 : 15);
      if (target.stamina <= 0) chip = 0.5; // exhausted shield leaks
    }
    if (blockAngle && angle <= blockAngle / 2 + 25) {
      spendStamina(target, cost);
      dmg = rawDamage * chip;
      spawnParticles(eyePos(target).add(facingDir(target).multiplyScalar(0.8)), 0xffe9b0, 12, 3, 0.35);
      if (dmg <= 0) {
        if (target === player) showPlayerHit(sourcePos, { blocked: true });
        return true;
      }
    }
  }
  if (target.barrierHp > 0 && now() < target.barrierUntil) {
    const absorbed = Math.min(target.barrierHp, dmg);
    target.barrierHp -= absorbed;
    dmg -= absorbed;
    spawnParticles(eyePos(target), 0x7ab8ff, 14, 3, 0.4);
  }
  if (dmg > 0) {
    target.hp = Math.max(0, target.hp - dmg);
    spawnParticles(eyePos(target), 0xff5a4d, 16, 4, 0.5);
    if (target === player) {
      showPlayerHit(sourcePos, { self: attacker === player });
      message(`Hit for ${Math.round(dmg)}!`, 1.2);
    }
    if (target.hp <= 0) endRound(opponentOf(target), "knockout");
  } else if (target === player && rawDamage > 0) {
    // Barrier absorbed the whole hit: subtle cue, not a red HP-loss flash.
    showPlayerHit(sourcePos, { blocked: true });
  }
  return dmg < rawDamage;
}

function aimPoint(f, maxDist = 42) {
  // Where the crosshair points on the ground, clamped to range and arena.
  const eye = eyePos(f), dir = facingDir(f);
  let t = maxDist;
  if (dir.y < -0.02) t = Math.min(maxDist, eye.y / -dir.y);
  const p = eye.clone().add(dir.multiplyScalar(t));
  p.y = 0;
  const d = Math.hypot(p.x, p.z);
  if (d > ARENA_R - 1) { p.x *= (ARENA_R - 1) / d; p.z *= (ARENA_R - 1) / d; }
  return p;
}
function applyAimError(dir, deg) {
  if (!deg) return dir;
  const axis = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
  return dir.clone().applyAxisAngle(axis, THREE.MathUtils.degToRad(deg * rand(0.5, 1)));
}

const BODY_R = 0.45;
function losBlocked(a, b) { return lineOfSightBlocked(a, b, pillars, 0); }
function pillarHitPoint(a, b, radius = 0) {
  return segmentBlockedByCircles(a, b, pillars, radius);
}

function castSpell(f, spell, damageScale = 1, aimErrorDeg = 0) {
  const t = now();
  const eye = eyePos(f);
  const dir = applyAimError(facingDir(f), aimErrorDeg);
  const foe = opponentOf(f);
  const empowerMult = f.empowered && spell.effect !== "empower" ? 1.5 : 1;
  if (empowerMult > 1) f.empowered = false;
  const dmg = (base) => base * damageScale * empowerMult;
  const color = SPELL_COLORS[spell.effect] ?? 0xffd97a;
  // Cast-release flash at the caster's hand/eye, readable for bot casts too.
  spawnBurst(eye.clone().add(dir.clone().multiplyScalar(0.7)), color, 14, 3, 0.35, 0.09);

  switch (spell.effect) {
    case "dash": case "blink": {
      const isBlink = spell.effect === "blink";
      const flat = facingDir(f); flat.y = 0; flat.normalize();
      const from = f.pos.clone();
      const { end } = clampDash(f.pos, flat, isBlink ? 7 : 4.5, BODY_R, pillars);
      f.pos.x = end.x; f.pos.z = end.z;
      // Ghost trail along the travelled path + bursts at both ends.
      const steps = Math.max(2, Math.round(from.distanceTo(f.pos) / 0.8));
      for (let i = 0; i <= steps; i++) {
        const pos = from.clone().lerp(f.pos, i / steps).setY(1);
        const ghost = new THREE.Mesh(new THREE.ConeGeometry(0.5, 1.7, 8),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.32, depthWrite: false }));
        ghost.position.copy(pos);
        flashMesh(ghost, 0.4 + i * 0.03);
        spawnParticles(pos, color, 3, 1.6, 0.45, 0.08, { gravity: 0 });
      }
      spawnBurst(from.clone().setY(1.2), color, 18, 3.5, 0.45);
      spawnBurst(f.pos.clone().setY(1.2), color, 22, 4, 0.5);
      if (!isBlink) { // Quickstep speed lines behind the dash
        spawnParticles(f.pos.clone().setY(1.2), color, 16, 6, 0.35, 0.07,
          { dir: flat.clone().negate(), cone: 0.25, gravity: 0 });
      }
      break;
    }
    case "haste":
      f.hasteUntil = t + 4;
      spawnRing(f.pos, color, 1.8, 0.5, 0.25);
      spawnParticles(eye, color, 20, 3, 0.6, 0.09, { gravity: 2 });
      break;
    case "barrier":
      f.barrierHp = 25; f.barrierUntil = t + 4;
      spawnRing(f.pos, color, 1.6, 0.5, 0.9);
      spawnParticles(eye, color, 22, 3, 0.6, 0.09, { gravity: 0 });
      break;
    case "empower":
      f.empowered = true;
      spawnRing(f.pos, color, 1.4, 0.5, 1.1);
      spawnParticles(eye, color, 20, 2.5, 0.7, 0.1, { gravity: 3 });
      break;
    case "pulse": {
      const ringMesh = new THREE.Mesh(new THREE.TorusGeometry(1, 0.13, 8, 36),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false }));
      ringMesh.rotation.x = Math.PI / 2;
      ringMesh.position.copy(f.pos).y = 1;
      ringMesh.scale.setScalar(0.4);
      flashMesh(ringMesh, 0.4, 0, { scaleTo: 3.6 });
      spawnParticles(f.pos.clone().setY(1), color, 30, 7, 0.45, 0.1, { gravity: 0, minY: -0.2, maxY: 0.2 });
      if (foe.pos.distanceTo(f.pos) < 3.4 && !losBlocked(f.pos, foe.pos)) {
        applyDamage(foe, dmg(8), f.pos, f);
        const pushDir = foe.pos.clone().sub(f.pos).setY(0).normalize();
        const { end } = clampDash(foe.pos, pushDir, 1.8, BODY_R, pillars);
        foe.pos.x = end.x; foe.pos.z = end.z;
      }
      break;
    }
    case "disrupt": {
      const hit = pillarHitPoint(f.pos, foe.pos);
      if (hit) { // pillar eats the interrupt
        spawnBurst(new THREE.Vector3(hit.point.x, 1.5, hit.point.z), color, 18, 4, 0.45);
        if (f === player) message("Disrupt blocked by a pillar.", 1.4);
        break;
      }
      const wasCasting = foe.casting || (foe.isBot && foe.pendingCast);
      foe.disruptedUntil = t + 1.5;
      foe.buffer = ""; foe.casting = false;
      foe.charging = false; foe.charge = 0; // a charged power shot is lost too
      if (foe.isBot) foe.pendingCast = null;
      if (wasCasting) foe.delayedFlag = false;
      // Shatter sparks around the target's head/hands.
      for (let i = 0; i < 8; i++) {
        const shard = new THREE.Mesh(new THREE.TetrahedronGeometry(0.11),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 }));
        shard.position.copy(eyePos(foe));
        flashMesh(shard, 0.55, 0, {
          vel: new THREE.Vector3(rand(-2.4, 2.4), rand(0.5, 3), rand(-2.4, 2.4)),
          spin: new THREE.Vector3(rand(-9, 9), rand(-9, 9), rand(-9, 9)) });
      }
      spawnBurst(eyePos(foe), color, 22, 4.5, 0.5);
      if (f === player) message(wasCasting ? "Disrupted their casting!" : "Disrupt cast.", 1.6);
      break;
    }
    case "delayed":
      f.delayedFlag = true;
      spawnRing(f.pos, color, 1.3, 0.6, 2.2);
      spawnParticles(eye.clone().setY(2.3), color, 18, 2, 0.8, 0.09, { gravity: 0 });
      if (f === player) message("Delayed Casting armed — next spell fires in 5s.", 2);
      break;
    case "fireball": {
      const mesh = new THREE.Group();
      const core = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 10),
        new THREE.MeshBasicMaterial({ color: 0xffa63b }));
      const shell = new THREE.Mesh(new THREE.SphereGeometry(0.46, 12, 10),
        new THREE.MeshBasicMaterial({ color: 0xff5a1e, transparent: true, opacity: 0.4, depthWrite: false }));
      mesh.add(core, shell);
      mesh.position.copy(eye).add(dir.clone().multiplyScalar(0.8));
      scene.add(mesh);
      projectiles.push({ mesh, vel: dir.multiplyScalar(26), owner: f,
        dmg: dmg(18), splash: dmg(10), kind: "fireball", spin: 9 });
      break;
    }
    case "frostbite": case "meteor": {
      const isMeteor = spell.effect === "meteor";
      const pos = aimPoint(f);
      if (aimErrorDeg) {
        pos.x += rand(-1, 1) * aimErrorDeg * 0.55;
        pos.z += rand(-1, 1) * aimErrorDeg * 0.55;
      }
      const delay = isMeteor ? 0.9 : 0.35;
      areas.push({ at: t + delay, pos, radius: isMeteor ? 5 : 3.6,
        dmg: dmg(isMeteor ? 35 : 12), owner: f, kind: spell.effect });
      if (isMeteor) {
        // Falling fiery streak over the (visible) target circle.
        const rock = new THREE.Group();
        rock.add(new THREE.Mesh(new THREE.IcosahedronGeometry(0.55, 0),
          new THREE.MeshBasicMaterial({ color: 0xff7a2e })));
        const glow = new THREE.Mesh(new THREE.SphereGeometry(0.9, 12, 10),
          new THREE.MeshBasicMaterial({ color: 0xff5a1e, transparent: true, opacity: 0.35, depthWrite: false }));
        rock.add(glow);
        const from = pos.clone().add(new THREE.Vector3(-7, 20, -4));
        rock.position.copy(from);
        flashMesh(rock, delay, 0, { fade: false, update: (e, dt, k) => {
          e.mesh.position.lerpVectors(from, pos.clone().setY(0.6), k * k);
          e.mesh.rotation.y += dt * 7; e.mesh.rotation.x += dt * 5;
          spawnParticles(e.mesh.position, 0xff7a2e, 3, 1.5, 0.4, 0.13, { gravity: 0 });
        }});
      } else {
        // Frost gathers over the visible circle before shards erupt.
        spawnParticles(pos.clone().setY(0.4), color, 22, 2.5, delay, 0.1,
          { gravity: 3, spread: 2.4 });
      }
      break;
    }
    case "earthwall": {
      let pos = aimPoint(f, 14);
      const pushed = pushOutOfCircles(pos, 1.2, pillars);
      pos = new THREE.Vector3(pushed.x, 0, pushed.z);
      const wall = new THREE.Mesh(new THREE.BoxGeometry(5, 3.2, 0.8), MAT.stone.clone());
      wall.position.set(pos.x, -1.4, pos.z); // rises out of the ground
      wall.lookAt(f.pos.x, -1.4, f.pos.z);
      wall.castShadow = true;
      scene.add(wall);
      walls.push({ mesh: wall, hp: 40, until: t + 6, pos: pos.clone(), r: 2.6, bornAt: t });
      spawnParticles(pos.clone().setY(0.4), 0xc9a878, 34, 4.5, 0.8, 0.12, { spread: 1.8 });
      spawnRing(pos, 0xc9a878, 3, 0.5, 0.15);
      break;
    }
    case "voidlance": {
      // Beam stops at the first pillar face.
      const endFlat = { x: eye.x + dir.x * 45, z: eye.z + dir.z * 45 };
      let hit = pillarHitPoint(eye, endFlat);
      if (hit && eye.y + dir.y * hit.t * 45 > 7.6) hit = null; // aimed over the pillar
      const length = hit ? Math.max(0.5, hit.t * 45) : 45;
      const end = eye.clone().add(dir.clone().multiplyScalar(length));
      const beamMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, length, 7),
        new THREE.MeshBasicMaterial({ color: 0x8a3ffc, transparent: true, opacity: 0.9, depthWrite: false }));
      beamMesh.position.copy(eye).add(dir.clone().multiplyScalar(length / 2));
      beamMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      flashMesh(beamMesh, 0.3);
      const glowMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, length, 7),
        new THREE.MeshBasicMaterial({ color: 0xb46bff, transparent: true, opacity: 0.3, depthWrite: false }));
      glowMesh.position.copy(beamMesh.position);
      glowMesh.quaternion.copy(beamMesh.quaternion);
      flashMesh(glowMesh, 0.3);
      for (let i = 0; i < 14; i++) {
        spawnParticles(eye.clone().add(dir.clone().multiplyScalar(rand(1, length))),
          color, 2, 1.6, 0.45, 0.09, { gravity: 0 });
      }
      if (hit) spawnBurst(end, color, 22, 5, 0.5);
      const toFoe = eyePos(foe).sub(eye);
      const along = toFoe.dot(dir);
      if (along > 0 && along < length && !losBlocked(eye, foe.pos)) {
        const closest = eye.clone().add(dir.clone().multiplyScalar(along));
        if (closest.distanceTo(eyePos(foe)) < 1.1) applyDamage(foe, dmg(25), eye, f);
      }
      break;
    }
    case "dragon": {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(3.4, 13, 14, 1, true),
        new THREE.MeshBasicMaterial({ color: 0xff6a2e, transparent: true, opacity: 0.32,
          side: THREE.DoubleSide, depthWrite: false }));
      cone.position.copy(eye).add(dir.clone().multiplyScalar(6.5));
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir.clone().normalize());
      flashMesh(cone, 1.4, 0, { update: (e, dt) => {
        // Continuous flame particles down the cone.
        spawnParticles(eye.clone().add(dir.clone().multiplyScalar(1.2)),
          Math.random() < 0.5 ? 0xff7a2e : 0xffa63b, 5, 11, 0.55, 0.14,
          { dir: dir.clone(), cone: 0.34, gravity: 2 });
      }});
      for (let i = 1; i <= 4; i++) {
        areas.push({ at: t + i * 0.35, pos: null, radius: 0, dmg: dmg(30) / 4,
          owner: f, kind: "dragonTick", dir: dir.clone(), eye: eye.clone() });
      }
      break;
    }
  }
  clampToArena(f);
}

// typoOverrides (bot only): per-segment {damageScale, aimErrorDeg} | null,
// simulating the bot's typing mistakes without changing its spell choice.
function fireBuffer(f, typoOverrides = null) {
  const buffer = f.buffer;
  f.buffer = "";
  f.casting = false;
  if (!buffer.trim()) return;
  const { results, totalMp } = evaluateBuffer(buffer, roundElapsed());
  if (totalMp > f.mp) {
    if (f === player) message(`Not enough mana (${totalMp} MP needed).`, 1.8);
    return;
  }
  spendMp(f, totalMp);
  let delay = 0;
  results.forEach((r, segmentIndex) => {
    if (r.status === "locked") {
      if (Math.random() < 0.85) {
        f.hp = Math.max(0, f.hp - 10);
        if (f === player) showPlayerHit(null, { self: true });
        spawnParticles(eyePos(f), 0x9a8fb0, 26, 5, 0.6);
        if (f === player) message(`${r.spell.name} is still locked — backlash!`, 2);
        if (f.hp <= 0) endRound(opponentOf(f), "backlash");
      } else if (f === player) message(`${r.spell.name} is still locked.`, 1.6);
      return;
    }
    if (r.status === "fizzle") {
      if (f === player) message("The spell fizzles (short spells must be exact).", 1.6);
      return;
    }
    if (r.status === "backfire") {
      if (Math.random() < 0.8) {
        f.hp = Math.max(0, f.hp - 10);
        if (f === player) showPlayerHit(null, { self: true });
        spawnParticles(eyePos(f), 0xff4d4d, 30, 6, 0.7);
        if (f === player) message("Backfire! The mangled spell hurts you.", 2);
        if (f.hp <= 0) endRound(opponentOf(f), "backfire");
      } else if (f === player) message("The mangled spell collapses harmlessly.", 1.6);
      return;
    }
    const spell = r.spell;
    const typo = typoOverrides?.[segmentIndex];
    const damageScale = typo ? typo.damageScale : r.damageScale;
    const aimErrorDeg = typo ? typo.aimErrorDeg : r.aimErrorDeg;
    const doCast = () => {
      if (game.state !== "fighting") return;
      if (spell.effect !== "delayed" && f.delayedFlag) {
        f.delayedFlag = false;
        delayedCasts.push({ at: now() + 5, owner: f, spell,
          damageScale, aimErrorDeg });
        if (f === player) message(`${spell.name} will release in 5 seconds…`, 2);
      } else {
        castSpell(f, spell, damageScale, aimErrorDeg);
      }
    };
    // Game-clock queue, not setTimeout, so pausing mid-chain freezes the
    // second segment instead of dropping or firing it during the pause.
    if (delay > 0) pendingChainCasts.push({ at: now() + delay, doCast });
    else doCast();
    delay += 0.55; // pause between chained casts to adjust aim
  });
}

// Shared by player and bot: charge 0..1 costs 10..40 MP (10%-40% of the
// 100 base pool) and scales damage 10..30.
function firePowerShot(f) {
  const mpCost = 10 + f.charge * 30;
  if (f.mp < mpCost) {
    if (f === player) message("Not enough mana for that charge.", 1.4);
    f.charge = 0;
    return;
  }
  spendMp(f, mpCost);
  const mesh = new THREE.Group();
  mesh.add(new THREE.Mesh(new THREE.SphereGeometry(0.2 + f.charge * 0.22, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0xd6ecff })));
  mesh.add(new THREE.Mesh(new THREE.SphereGeometry(0.34 + f.charge * 0.3, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0x7ab8ff, transparent: true, opacity: 0.35, depthWrite: false })));
  const eye = eyePos(f), dir = facingDir(f);
  spawnBurst(eye.clone().add(dir.clone().multiplyScalar(0.8)), 0xaad4ff, 12, 3, 0.35);
  mesh.position.copy(eye).add(dir.clone().multiplyScalar(0.8));
  scene.add(mesh);
  projectiles.push({ mesh, vel: dir.multiplyScalar(30), owner: f,
    dmg: 10 + f.charge * 20, splash: 0, kind: "powershot" });
  f.charge = 0;
}

function meleeAttack(f) {
  const t = now();
  if (t < f.attackCooldown || f.swapTimer > 0 || game.state !== "fighting") return;
  const foe = opponentOf(f);
  let dmg = 0, range = 0, cost = 0, cooldown = 0, knock = 0;
  if (f.stance === "weapon") {
    if (f.weapon === "sword") { dmg = 14; range = 2.2; cost = 20; cooldown = 0.7; }
    else { dmg = 8; range = 1.7; cost = 12; cooldown = 0.4; }
  } else if (f.stance === "shield") {
    dmg = 10; range = 2.0; cost = 25; cooldown = 0.9; knock = 4;
  } else return;
  if (f.stamina < cost) {
    if (f === player) message("Too exhausted!", 1);
    return;
  }
  spendStamina(f, cost);
  f.attackCooldown = t + cooldown;
  f.swingTimer = 0.28;
  const dist = foe.pos.distanceTo(f.pos);
  const toFoe = foe.pos.clone().sub(f.pos).setY(0).normalize();
  const facing = facingDir(f).setY(0).normalize();
  if (dist <= range + 0.6 && facing.dot(toFoe) > 0.35 && !losBlocked(f.pos, foe.pos)) {
    applyDamage(foe, dmg, f.pos, f);
    if (knock) {
      const { end } = clampDash(foe.pos, toFoe, knock * 0.55, BODY_R, pillars);
      foe.pos.x = end.x; foe.pos.z = end.z;
    }
  }
  // Walls can be hacked down.
  for (const w of walls) {
    if (w.pos.distanceTo(f.pos) < range + w.r) w.hp -= dmg;
  }
}

function clampToArena(f) {
  const d = Math.hypot(f.pos.x, f.pos.z);
  if (d > ARENA_R - 0.8) {
    f.pos.x *= (ARENA_R - 0.8) / d;
    f.pos.z *= (ARENA_R - 0.8) / d;
  }
  // Solid pillars: radial push-out, so movement slides around them.
  const out = pushOutOfCircles(f.pos, BODY_R, pillars);
  f.pos.x = out.x; f.pos.z = out.z;
  for (const w of walls) {
    const wOut = pushOutOfCircles(f.pos, 0.45, [{ x: w.pos.x, z: w.pos.z, r: 0.65 }]);
    f.pos.x = wOut.x; f.pos.z = wOut.z;
  }
}

// ---------------------------------------------------------------- input
const keys = {};
const castKeyGuard = createCastKeyGuard();
let rightHeld = false, leftHeld = false, chantlessArmed = false;

addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  if ([" ", "control"].includes(k) || e.key === " ") e.preventDefault();
  keys[k] = true;
  const freshCastKey = castKeyGuard.keyDown(k, { repeat: e.repeat });
  if ((e.key === "Escape" || e.key === "Enter") && game.state === "paused" && !e.repeat) {
    tryResume();
    return;
  }
  if (e.key === "Escape" && (game.state === "fighting" || game.state === "countdown")) {
    pauseGame();
    document.exitPointerLock?.();
    return;
  }
  if (game.state !== "fighting") return;

  if (k === "b" && !e.repeat) { $("spellbook").classList.toggle("hidden"); return; }
  if (["1", "2", "3"].includes(k)) {
    swapStance(player, { 1: "wand", 2: "weapon", 3: "shield" }[k]);
    return;
  }
  // Chantless magic in weapon/shield stance: R arms it, next letter casts.
  if (k === "r" && player.stance !== "wand") {
    chantlessArmed = true;
    message("Chantless: press Q/W/E/A/S/D…", 1.4);
    return;
  }
  if (chantlessArmed && "qweasd".includes(k) && freshCastKey && player.stance !== "wand") {
    chantlessArmed = false;
    const spell = spellByCombo(k.toUpperCase());
    if (spell && player.mp >= spell.mp && now() >= player.disruptedUntil) {
      spendMp(player, spell.mp);
      castSpell(player, spell);
    } else if (spell) message("Not enough mana.", 1.2);
    return;
  }
  if (player.casting) {
    if ("qweasd".includes(k) && freshCastKey) {
      const segments = player.buffer.split(" ");
      if (segments[segments.length - 1].length < 10) {
        player.buffer += k.toUpperCase();
        player.dissipateAt = 0; // typing resets dissipation countdown
      }
    } else if (e.key === " " && !e.repeat) {
      const segments = player.buffer.trim().split(" ").filter(Boolean);
      if (segments.length === 1 && player.buffer.trim()) player.buffer = segments[0] + " ";
    }
  }
});
addEventListener("keyup", (e) => {
  const k = e.key.toLowerCase();
  keys[k] = false;
  castKeyGuard.keyUp(k);
});

function swapStance(f, stance) {
  if (f.stance === stance || f.swapTimer > 0) return;
  f.stance = stance;
  f.swapTimer = 0.7;
  f.blocking = false;
  f.charging = false; f.charge = 0;
  if (stance !== "wand") { f.casting = false; }
}

renderer.domElement.addEventListener("contextmenu", (e) => e.preventDefault());
addEventListener("mousedown", (e) => {
  if (game.state !== "fighting" || document.pointerLockElement !== renderer.domElement) return;
  if (e.button === 2) {
    rightHeld = true;
    if (player.charging) { // right-click cancels the power-shot charge
      const chargedMp = 10 + player.charge * 30;
      spendMp(player, chargedMp * 0.5);
      player.charging = false; player.charge = 0;
      message("Charge cancelled — half the mana lost.", 1.4);
      return;
    }
    if (player.stance === "wand") {
      if (now() < player.disruptedUntil) { message("Disrupted!", 1); return; }
      player.casting = true;
      // Movement keys already held must be released and pressed again before
      // they can enter the buffer. This also covers resuming after dissipation.
      castKeyGuard.beginCasting(
        Object.entries(keys).filter(([, held]) => held).map(([key]) => key));
      const flat = facingDir(player); flat.y = 0;
      const move = moveInputDir();
      player.glideDir.copy(move.lengthSq() > 0 ? move : flat.normalize());
      player.dissipateAt = 0;
    } else {
      player.blocking = true;
    }
  }
  if (e.button === 0) {
    leftHeld = true;
    if (player.casting) {
      fireBuffer(player);
    } else if (player.stance === "wand") {
      if (player.buffer.trim()) { /* leftover buffer: fire it */ fireBuffer(player); }
      else if (!player.charging) { player.charging = true; player.charge = 0; }
    } else {
      meleeAttack(player);
    }
  }
});
addEventListener("mouseup", (e) => {
  if (e.button === 2) rightHeld = false;
  if (e.button === 0) leftHeld = false;
  // While paused (or in menus) releases must not fire anything: casting,
  // buffer and charge stay frozen exactly as they were.
  if (game.state !== "fighting") return;
  if (e.button === 2) {
    player.blocking = false;
    if (player.casting) {
      player.casting = false;
      if (player.buffer.trim()) player.dissipateAt = now() + 2;
    }
  }
  if (e.button === 0 && player.charging) {
    player.charging = false;
    firePowerShot(player);
  }
});
addEventListener("mousemove", (e) => {
  if (document.pointerLockElement !== renderer.domElement) return;
  if (game.state !== "fighting" && game.state !== "countdown") return;
  player.yaw -= e.movementX * 0.0022;
  player.pitch = clamp(player.pitch - e.movementY * 0.0022, -1.35, 1.35);
});

function moveInputDir() {
  const fwd = new THREE.Vector3(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  const dir = new THREE.Vector3();
  if (keys.w) dir.add(fwd);
  if (keys.s) dir.sub(fwd);
  if (keys.d) dir.add(right);
  if (keys.a) dir.sub(right);
  return dir.lengthSq() > 0 ? dir.normalize() : dir;
}

// ---------------------------------------------------------------- bot
function updateBot(dt) {
  const t = now();
  // Face the player.
  const toPlayer = player.pos.clone().sub(bot.pos);
  bot.yaw = Math.atan2(-toPlayer.x, -toPlayer.z);
  bot.pitch = clamp(Math.atan2(0.2, Math.max(1, toPlayer.length())), -0.4, 0.4);
  if (game.practice) { bot.blocking = false; return; }

  const dist = toPlayer.length();
  // Movement: keep a duelling distance, minor strafing.
  if (t > bot.strafeUntil) {
    bot.strafeDir = Math.random() < 0.5 ? -1 : 1;
    bot.strafeUntil = t + rand(1.2, 2.6);
  }
  const fwd = toPlayer.clone().setY(0).normalize();
  const side = new THREE.Vector3(-fwd.z, 0, fwd.x).multiplyScalar(bot.strafeDir);
  let move = side.multiplyScalar(0.55);
  const wantDist = bot.stance === "weapon" ? 1.8 : 13;
  if (dist > wantDist + 2) move.add(fwd);
  else if (dist < wantDist - 2) move.sub(fwd);
  // Steer around pillars instead of grinding into them.
  for (const p of pillars) {
    const dx = bot.pos.x - p.x, dz = bot.pos.z - p.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.01 && d < p.r + 2.2) {
      const away = new THREE.Vector3(dx / d, 0, dz / d);
      const tangent = new THREE.Vector3(-away.z, 0, away.x).multiplyScalar(bot.strafeDir);
      move.add(away.multiplyScalar(1.1)).add(tangent.multiplyScalar(0.9));
    }
  }
  const speed = 4.6 * (t < bot.hasteUntil ? 1.35 : 1) * (t < bot.slowUntil ? 0.7 : 1)
    * (bot.charging ? 0.45 : 1); // charging slows the bot, same as the player
  if (!bot.pendingCast) bot.pos.add(move.normalize().multiplyScalar(speed * dt));
  clampToArena(bot);

  // Finish a simulated cast: typed at ~0.45s per letter, ~10% typo chance
  // per segment. The buffer goes through fireBuffer, so chains, summed MP
  // and Delayed Casting (AWD arms, next spell queues for +5s) are the real
  // mechanics, not a bot-only shortcut.
  if (bot.pendingCast && t >= bot.castEndsAt) {
    const action = bot.pendingCast;
    bot.pendingCast = null;
    bot.casting = false;
    botCircle.visible = false;
    if (t >= bot.disruptedUntil) {
      bot.buffer = botActionBuffer(action);
      fireBuffer(bot, botTypoOverrides(action));
    }
  }

  // Power shot: charge grows at the player's rate, then fires.
  if (bot.charging) {
    bot.charge = clamp(bot.charge + dt / 1.4, 0, 1);
    if (bot.charge >= bot.targetCharge) {
      bot.charging = false;
      if (t >= bot.disruptedUntil) firePowerShot(bot);
      else bot.charge = 0;
    }
  }

  if (t < bot.thinkAt || bot.pendingCast || bot.charging || bot.swapTimer > 0) return;
  bot.thinkAt = t + rand(0.7, 1.5);
  bot.blocking = false;

  const roll = Math.random();
  if (dist < 3.2 && roll < 0.55) {
    if (bot.stance !== "weapon") { swapStance(bot, "weapon"); return; }
    meleeAttack(bot);
  } else if (roll < 0.68 && dist < 16) {
    // Sometimes raise a shield, especially when hurt.
    if (bot.stance !== "shield") swapStance(bot, "shield");
    else bot.blocking = true;
    bot.thinkAt = t + rand(0.8, 1.6);
  } else {
    if (bot.stance !== "wand") { swapStance(bot, "wand"); return; }
    if (t < bot.disruptedUntil) return;
    const action = chooseBotAction({
      elapsed: roundElapsed(), dist,
      botHp: bot.hp, botMp: bot.mp, playerHp: player.hp,
      playerCasting: player.casting || !!player.buffer.trim(),
      botEmpowered: bot.empowered,
      botBarrierUp: bot.barrierHp > 0 && t < bot.barrierUntil,
      botHasted: t < bot.hasteUntil,
      delayedReady: t >= bot.delayedReadyAt && !bot.delayedFlag &&
        !delayedCasts.some((d) => d.owner === bot),
      powerShotReady: t >= bot.powerReadyAt,
    });
    if (!action) return; // nothing sensible: regen and reposition
    if (action.kind === "powershot") {
      bot.charging = true;
      bot.charge = 0;
      bot.targetCharge = action.charge;
      bot.powerReadyAt = t + BOT_TUNING.powerShotCooldownSeconds;
      return;
    }
    if (action.kind === "delayed") {
      bot.delayedReadyAt = t + BOT_TUNING.delayedCooldownSeconds;
    }
    bot.pendingCast = action;
    bot.casting = true;
    bot.castEndsAt = t + botTypingSeconds(action);
    // Visible ground circle for telegraphed spells while the bot types
    // (the payload segment, for chains). Motes never reveal the combo.
    const telegraphed = [...action.spells].reverse()
      .find((spell) => spell.circle === "visible");
    if (telegraphed) {
      const pos = aimPoint(bot);
      botCircle.position.set(pos.x, 0.05, pos.z);
      botCircle.scale.setScalar(telegraphed.effect === "meteor" ? 5 : 3.6);
      botCircle.visible = true;
    }
  }
}

// ---------------------------------------------------------------- rounds
function resetFighter(f, x, z, yaw) {
  Object.assign(f, {
    hp: 100, mp: 100, stamina: 150, stance: "wand", swapTimer: 0,
    blocking: false, attackCooldown: 0, hasteUntil: 0, slowUntil: 0,
    barrierHp: 0, empowered: false, disruptedUntil: 0, delayedFlag: false,
    casting: false, buffer: "", charge: 0, charging: false, vy: 0, pitch: 0,
    pendingCast: null, delayedReadyAt: 0, powerReadyAt: 0, targetCharge: 0,
  });
  f.pos.set(x, 0, z);
  f.yaw = yaw;
}
function clearTransient() {
  for (const p of projectiles) { scene.remove(p.mesh); }
  for (const w of walls) scene.remove(w.mesh);
  for (const e of effects) disposeEffect(e);
  for (const fx of [playerFx, botFx]) {
    fx.cast.visible = fx.hasteRing.visible = fx.barrierShell.visible = false;
    fx.empowerRing.visible = fx.delayedMarker.visible = false;
  }
  chargeGlow.visible = false;
  botChargeGlow.visible = false;
  projectiles.length = areas.length = walls.length = effects.length = delayedCasts.length = 0;
  pendingChainCasts.length = 0;
  playerCircle.visible = botCircle.visible = false;
}
function startRound() {
  clearTransient();
  clearHitIndicator();
  resetFighter(player, 0, 17, 0);
  resetFighter(bot, 0, -17, Math.PI);
  bot.weapon = Math.random() < 0.5 ? "sword" : "dagger";
  bot.shield = Math.random() < 0.5 ? "small" : "big";
  game.roundTime = 0;
  game.announced.clear();
  game.state = "countdown";
  game.stateTimer = 1.6;
  announce(`Round ${game.round}`, 1.5);
}
function endRound(winner, reason) {
  if (game.state !== "fighting") return;
  if (reason === "tie") {
    announce("Draw — round replayed", 2.4);
    game.state = "roundEnd";
    game.stateTimer = 2.6;
    game.replayRound = true;
    return;
  }
  game.replayRound = false;
  if (winner === player) game.score.player++; else game.score.bot++;
  const matchOver = game.score.player >= 2 || game.score.bot >= 2;
  announce(matchOver
    ? (winner === player ? "Victory! You win the duel." : "Defeat. The bot wins the duel.")
    : `${winner.name} takes the round`, 2.6);
  game.state = matchOver ? "matchEnd" : "roundEnd";
  game.stateTimer = 3;
  if (matchOver) {
    setTimeout(() => {
      document.exitPointerLock?.();
      $("overlay").classList.remove("hidden");
      $("overlay-note").textContent =
        `Final score: You ${game.score.player} — ${game.score.bot} Bot. Choose a loadout and enter again for a rematch.`;
      $("start-btn").textContent = "Rematch";
    }, 2600);
  }
}

$("start-btn").addEventListener("click", () => {
  player.weapon = $("weapon-choice").value;
  player.shield = $("shield-choice").value;
  game.practice = $("practice-choice").checked;
  game.score = { player: 0, bot: 0 };
  game.round = 1;
  $("overlay").classList.add("hidden");
  $("hud").classList.remove("hidden");
  buildSpellbook();
  startRound();
  const lock = renderer.domElement.requestPointerLock?.();
  if (lock && lock.catch) lock.catch(() => {
    message("Pointer lock was refused — click the arena to capture the mouse.", 3);
  });
});
renderer.domElement.addEventListener("click", () => {
  if ((game.state === "fighting" || game.state === "countdown") &&
      document.pointerLockElement !== renderer.domElement) {
    renderer.domElement.requestPointerLock?.();
  }
});
document.addEventListener("pointerlockchange", () => {
  if (document.pointerLockElement === renderer.domElement) {
    if (game.state === "paused" && resumePending) resumeGame();
  } else if (game.state === "fighting" || game.state === "countdown") {
    pauseGame(); // Esc, Alt-Tab, or any other pointer-lock loss mid-round
  }
});
// ---------------------------------------------------------------- pause
// Esc exits pointer lock (browser behaviour) and any pointer-lock loss
// mid-round pauses: the game clock freezes, so round timer, bot, projectiles,
// delayed/chain casts, dissipation and regen all hold exactly. Resume only
// unfreezes once pointer lock is actually re-acquired; browsers refuse
// re-lock for ~1.25s after an Esc exit, so a refused Resume just asks for
// another click instead of running the round without mouse control.
let resumePending = false;

function requestPointerLock(onRefused) {
  try {
    const lock = renderer.domElement.requestPointerLock?.();
    if (lock && lock.catch) lock.catch(onRefused);
  } catch { onRefused(); }
}

function pauseGame() {
  if (game.state !== "fighting" && game.state !== "countdown") return;
  game.pausedFrom = game.state;
  game.state = "paused";
  freezeClock();
  player.blocking = false;
  resumePending = false;
  $("pause-note").textContent = "";
  $("pause-overlay").classList.remove("hidden");
  updateHud();
}

function resumeGame() {
  if (game.state !== "paused") return;
  resumePending = false;
  $("pause-overlay").classList.add("hidden");
  unfreezeClock();
  game.state = game.pausedFrom || "fighting";
  game.pausedFrom = null;
  game.lastTime = performance.now(); // no dt jump on the first resumed frame
}

function tryResume() {
  if (game.state !== "paused") return;
  if (document.pointerLockElement === renderer.domElement) { resumeGame(); return; }
  resumePending = true;
  $("pause-note").textContent = "Capturing the mouse…";
  requestPointerLock(() => {
    resumePending = false;
    $("pause-note").textContent =
      "The browser needs a moment after Esc — click Resume again.";
  });
}

$("resume-btn").addEventListener("click", tryResume);
$("restart-btn").addEventListener("click", () => {
  if (game.state !== "paused") return;
  resumePending = false;
  $("pause-overlay").classList.add("hidden");
  unfreezeClock();
  game.pausedFrom = null;
  game.score = { player: 0, bot: 0 };
  game.round = 1;
  buildSpellbook();
  startRound();
  requestPointerLock(() => pauseGame());
});
$("quit-btn").addEventListener("click", () => {
  if (game.state !== "paused") return;
  resumePending = false;
  $("pause-overlay").classList.add("hidden");
  unfreezeClock();
  game.pausedFrom = null;
  clearTransient();
  clearHitIndicator();
  game.state = "menu";
  game.score = { player: 0, bot: 0 };
  game.round = 1;
  $("hud").classList.add("hidden");
  $("overlay").classList.remove("hidden");
  $("overlay-note").textContent = "";
  $("start-btn").textContent = "Enter the arena";
  document.exitPointerLock?.();
});


function buildSpellbook() {
  const el = $("spellbook");
  const tiers = [["short", "Short — from the start"], ["medium", "Medium — unlocks 0:20"],
    ["long", "Long — unlocks 1:00"], ["higher", "Higher-letter — unlocks 2:20"]];
  el.innerHTML = "<h2>Spells (B to hide)</h2>" + tiers.map(([tier, label]) =>
    `<h3>${label}</h3>` + SPELLS.filter((s) => s.tier === tier).map((s) =>
      `<div class="spell" data-combo="${s.combo}">
         <span class="combo">${s.combo}</span><span>${s.name}</span>
         <span class="mp">${s.mp} MP</span>
       </div>`).join("")
  ).join("");
}

// ---------------------------------------------------------------- per-frame
function updatePlayer(dt) {
  const t = now();
  player.crouch = !!(keys.control || keys.c);
  const speedBase = 6.2 * (t < player.hasteUntil ? 1.35 : 1) * (t < player.slowUntil ? 0.7 : 1);
  if (player.casting) {
    // Slow glide in the previous direction; mouse look stays full speed.
    player.pos.add(player.glideDir.clone().multiplyScalar(speedBase * 0.35 * dt));
  } else {
    let speed = speedBase * (player.crouch ? 0.5 : 1);
    const sprinting = keys.shift && player.stamina > 0 && !player.charging;
    if (sprinting) {
      speed *= 1.55;
      spendStamina(player, 15 * dt);
    }
    if (player.charging) speed *= 0.45;
    if (player.stance === "shield" && player.shield === "big") speed *= 0.78;
    const dir = moveInputDir();
    player.pos.add(dir.multiplyScalar(speed * dt));
    if (keys[" "] && player.grounded && player.stamina >= 10) {
      player.vy = 6.4;
      player.grounded = false;
      spendStamina(player, 10);
      keys[" "] = false;
    }
  }
  // Gravity / jump.
  if (!player.grounded || player.pos.y > 0) {
    player.vy -= 17 * dt;
    player.pos.y += player.vy * dt;
    if (player.pos.y <= 0) { player.pos.y = 0; player.vy = 0; player.grounded = true; }
  }
  clampToArena(player);

  // Power-shot charging.
  if (player.charging) player.charge = clamp(player.charge + dt / 1.4, 0, 1);

  // Buffer dissipation: letters drop one by one over 2s total.
  if (!player.casting && player.buffer && player.dissipateAt) {
    const total = player.buffer.replace(/ /g, "").length;
    const dropEvery = 2 / Math.max(1, total + 1);
    if (!player._nextDrop) player._nextDrop = player.dissipateAt - 2 + dropEvery;
    if (t >= player._nextDrop) {
      player.buffer = player.buffer.slice(0, -1).replace(/ $/, "");
      player._nextDrop = t + dropEvery;
      if (!player.buffer) { player.dissipateAt = 0; player._nextDrop = 0; }
    }
  } else {
    player._nextDrop = 0;
  }

  // Camera + viewmodel.
  camera.position.copy(eyePos(player));
  camera.up.set(0, 1, 0);
  // Set all three Euler angles: the menu orbit uses lookAt(), which can leave
  // a residual z/roll value that would otherwise slant the gameplay horizon.
  camera.rotation.set(player.pitch, player.yaw, 0, "YXZ");
  const heldKind = player.stance === "wand" ? "wand"
    : player.stance === "weapon" ? player.weapon : `${player.shield}shield`;
  for (const [kind, mesh] of Object.entries(viewHeld)) mesh.visible = kind === heldKind;
  const vm = viewHeld[heldKind];
  const swapDip = player.swapTimer > 0 ? Math.sin((0.7 - player.swapTimer) / 0.7 * Math.PI) * 0.35 : 0;
  const swing = player.swingTimer > 0 ? Math.sin((0.28 - player.swingTimer) / 0.28 * Math.PI) : 0;
  vm.position.y = (heldKind === "bigshield" ? -0.25 : -0.42) - swapDip + (player.charging ? player.charge * 0.06 : 0);
  vm.rotation.x = 0.25 - swing * 1.5 + (player.blocking ? -0.35 : 0);
  if (heldKind === "smallshield" && player.stance === "weapon") {
    viewHeld.smallshield.visible = true; // small shield pairs with the weapon
  }
}

function updateFighterCommon(f, dt) {
  const t = now();
  const elapsed = roundElapsed();
  f.swapTimer = Math.max(0, f.swapTimer - dt);
  f.swingTimer = Math.max(0, f.swingTimer - dt);
  // Mana regen after 1s without spending, up to the ladder cap.
  if (elapsed - f.lastSpendAt > 1) {
    f.mp = Math.min(manaCapAt(elapsed), f.mp + 6 * dt);
  }
  // Stamina regen bands after 1s.
  if (elapsed - f.lastStaminaSpendAt > 1 && f.stamina < 150) {
    const rate = f.stamina > 100 ? 30 : f.stamina >= 50 ? 20 : 12;
    f.stamina = Math.min(150, f.stamina + rate * dt);
  }
  if (f.barrierUntil && t > f.barrierUntil) f.barrierHp = 0;
}

function updateProjectiles(dt) {
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i];
    const prev = p.mesh.position.clone();
    p.mesh.position.add(p.vel.clone().multiplyScalar(dt));
    if (p.spin) { p.mesh.rotation.y += dt * p.spin; p.mesh.rotation.x += dt * p.spin * 0.6; }
    // Fire trail / energy trail.
    spawnParticles(p.mesh.position,
      p.kind === "fireball" ? (Math.random() < 0.5 ? 0xff7a2e : 0xffa63b) : 0xaad4ff,
      p.kind === "fireball" ? 3 : 2, 1.2, 0.4, 0.1, { gravity: 1 });
    const foe = opponentOf(p.owner);
    let dead = p.mesh.position.y < 0.1 || p.mesh.position.length() > ARENA_R + 4;
    // Solid pillars stop projectiles at their face.
    if (!dead && p.mesh.position.y < 7.6) {
      const hit = pillarHitPoint(prev, p.mesh.position, 0.25);
      if (hit) {
        p.mesh.position.set(hit.point.x, p.mesh.position.y, hit.point.z);
        spawnBurst(p.mesh.position.clone(), 0xc9bda6, 16, 4, 0.45, 0.1);
        dead = true;
      }
    }
    if (!dead && p.mesh.position.distanceTo(eyePos(foe)) < 0.95) {
      applyDamage(foe, p.dmg, p.owner.pos, p.owner);
      dead = true;
    }
    if (!dead) {
      for (const w of walls) {
        if (p.mesh.position.distanceTo(w.pos.clone().setY(1.6)) < 2.2) {
          w.hp -= p.dmg; dead = true; break;
        }
      }
    }
    if (dead) {
      if (p.kind === "fireball") {
        spawnParticles(p.mesh.position, 0xff7a2e, 40, 8, 0.75, 0.14);
        spawnRing(p.mesh.position, 0xffa63b, 3.2, 0.45, Math.max(0.15, p.mesh.position.y - 0.6));
      }
      if (p.splash &&
          p.mesh.position.distanceTo(eyePos(foe)) < 3.6 &&
          !losBlocked(p.mesh.position, foe.pos)) {
        applyDamage(foe, p.splash, p.mesh.position, p.owner);
      }
      scene.remove(p.mesh);
      projectiles.splice(i, 1);
    }
  }
}

function updateAreasAndEffects() {
  const t = now();
  for (let i = areas.length - 1; i >= 0; i--) {
    const a = areas[i];
    if (t < a.at) continue;
    areas.splice(i, 1);
    const foe = opponentOf(a.owner);
    if (a.kind === "dragonTick") {
      const toFoe = eyePos(foe).sub(a.eye);
      const along = toFoe.dot(a.dir);
      if (along > 0 && along < 13) {
        const closest = a.eye.clone().add(a.dir.clone().multiplyScalar(along));
        if (closest.distanceTo(eyePos(foe)) < 2.6 && !losBlocked(a.eye, foe.pos)) {
          applyDamage(foe, a.dmg, a.eye, a.owner);
        }
      }
      continue;
    }
    const isMeteor = a.kind === "meteor";
    if (isMeteor) {
      spawnParticles(a.pos.clone().setY(0.7), 0xff7a2e, 70, 11, 1, 0.15);
      spawnParticles(a.pos.clone().setY(0.7), 0xffa63b, 30, 7, 0.8, 0.13, { gravity: -2 });
      spawnRing(a.pos, 0xff7a2e, a.radius + 1.2, 0.6, 0.2);
      spawnRing(a.pos, 0xffd97a, a.radius * 0.6, 0.45, 0.35);
    } else {
      // Ice shards erupt from the ground, then shatter into frost.
      for (let j = 0; j < 12; j++) {
        const ang = (j / 12) * Math.PI * 2 + rand(-0.2, 0.2);
        const rr = rand(0.4, a.radius * 0.85);
        const shard = new THREE.Mesh(new THREE.ConeGeometry(0.28, rand(1.2, 2.4), 6),
          new THREE.MeshBasicMaterial({ color: 0xcfe9ff, transparent: true, opacity: 0.9 }));
        shard.position.set(a.pos.x + Math.cos(ang) * rr, 0.1, a.pos.z + Math.sin(ang) * rr);
        shard.rotation.z = rand(-0.35, 0.35);
        const targetY = shard.geometry.parameters.height / 2;
        flashMesh(shard, 0.85, 0, { update: (e, dt, k) => {
          e.mesh.position.y = 0.1 + targetY * Math.min(1, k * 3.2);
        }});
      }
      spawnParticles(a.pos.clone().setY(0.6), 0xaad4ff, 44, 6, 0.9, 0.12, { gravity: -3 });
      spawnRing(a.pos, 0x7ab8ff, a.radius + 0.6, 0.5, 0.15);
    }
    const disc = new THREE.Mesh(new THREE.CircleGeometry(a.radius, 32),
      new THREE.MeshBasicMaterial({ color: isMeteor ? 0xff7a2e : 0x7ab8ff,
        transparent: true, opacity: 0.45, depthWrite: false }));
    disc.rotation.x = -Math.PI / 2;
    disc.position.set(a.pos.x, 0.06, a.pos.z);
    flashMesh(disc, 0.45);
    // A pillar fully between the blast centre and a fighter shields them.
    if (foe.pos.distanceTo(a.pos) < a.radius && !losBlocked(a.pos, foe.pos)) {
      applyDamage(foe, a.dmg, a.pos, a.owner);
      if (a.kind === "frostbite") foe.slowUntil = t + 3;
    }
    if (a.owner.pos.distanceTo(a.pos) < a.radius * 0.7 && isMeteor &&
        !losBlocked(a.pos, a.owner.pos)) {
      applyDamage(a.owner, a.dmg * 0.4, a.pos, a.owner);
    }
  }
  for (let i = walls.length - 1; i >= 0; i--) {
    const w = walls[i];
    const rise = clamp((t - (w.bornAt || t)) / 0.45, 0, 1);
    w.mesh.position.y = -1.4 + 3.0 * (1 - Math.pow(1 - rise, 3));
    if (rise < 1 && Math.random() < 0.7) {
      spawnParticles(w.pos.clone().setY(0.3), 0xc9a878, 2, 2.5, 0.5, 0.1, { spread: 1.6 });
    }
    if (t > walls[i].until || walls[i].hp <= 0) {
      spawnParticles(walls[i].pos.clone().setY(1.4), 0x9a8f7d, 26, 5, 0.7);
      scene.remove(walls[i].mesh);
      walls.splice(i, 1);
    }
  }
  for (let i = delayedCasts.length - 1; i >= 0; i--) {
    if (t >= delayedCasts[i].at) {
      const d = delayedCasts.splice(i, 1)[0];
      spawnBurst(eyePos(d.owner).setY(2.3), 0xb46bff, 26, 5, 0.55);
      // Aims where the caster aims at release; death does not cancel it.
      castSpell(d.owner, d.spell, d.damageScale, d.aimErrorDeg);
    }
  }
  const dt = clamp(now() - (updateAreasAndEffects._last || now()), 0, 0.05);
  updateAreasAndEffects._last = now();
  for (let i = effects.length - 1; i >= 0; i--) {
    const e = effects[i];
    if (t > e.until) {
      disposeEffect(e);
      effects.splice(i, 1);
      continue;
    }
    const life = Math.max(0.001, e.until - (e.start || t));
    const k = clamp((t - (e.start || t)) / life, 0, 1);
    if (e.update) e.update(e, dt, k);
    if (e.vel) e.mesh.position.add(e.vel.clone().multiplyScalar(dt));
    if (e.spin) {
      e.mesh.rotation.x += e.spin.x * dt;
      e.mesh.rotation.y += e.spin.y * dt;
      e.mesh.rotation.z += e.spin.z * dt;
    }
    if (e.scaleTo !== null && e.scaleTo !== undefined) {
      const from = e._scaleFrom ?? (e._scaleFrom = e.mesh.scale.x);
      e.mesh.scale.setScalar(from + (e.scaleTo - from) * (1 - Math.pow(1 - k, 2)));
    }
    if (e.grow) e.mesh.scale.multiplyScalar(1 + e.grow * dt);
    if (e.fade) {
      e.mesh.traverse((o) => {
        if (o.material && o.userData.baseOpacity !== undefined) {
          o.material.opacity = o.userData.baseOpacity * (1 - k);
        }
      });
    }
    if (e.vels) {
      const pos = e.mesh.geometry.attributes.position;
      for (let j = 0; j < e.vels.length; j++) {
        e.vels[j].y += (e.gravity || 0) * dt;
        pos.setXYZ(j,
          pos.getX(j) + e.vels[j].x * dt,
          Math.max(0.05, pos.getY(j) + e.vels[j].y * dt),
          pos.getZ(j) + e.vels[j].z * dt);
      }
      pos.needsUpdate = true;
    }
  }
}


// Casting runes/motes, buff auras, delayed marker, charge glow.
function updatePersistentFx(dt) {
  const t = now();
  for (const f of [player, bot]) {
    const fx = fxOf(f);
    const eye = eyePos(f);
    const dir = facingDir(f);

    // Casting: orbiting motes (and, for the player, the typed letters as
    // glowing runes) grow with the buffer. The bot shows motes only, so its
    // exact combination is not given away.
    let castCount = 0;
    if (f === player && player.casting) {
      castCount = player.buffer.replace(/ /g, "").length;
    } else if (f === bot && bot.pendingCast) {
      // Motes only: the count grows as it types, the letters never show.
      const letters = bot.pendingCast.spells.reduce((n, sp) => n + sp.combo.length, 0);
      const total = botTypingSeconds(bot.pendingCast);
      castCount = clamp(Math.floor((total - (bot.castEndsAt - t)) / BOT_TUNING.letterSeconds) + 1,
        1, letters);
    }
    const showCast = f === player ? player.casting : !!bot.pendingCast;
    fx.cast.visible = showCast && game.state === "fighting";
    if (fx.cast.visible) {
      fx.cast.position.copy(eye).add(dir.clone().multiplyScalar(f === player ? 1.15 : 0.85));
      fx.cast.position.y -= 0.12;
      fx.ring.rotation.z = t * 2.4;
      const radius = 0.42 + castCount * 0.045;
      fx.ring.scale.setScalar(0.8 + castCount * 0.09);
      fx.motes.forEach((m, i) => {
        const a = t * 3.2 + (i / Math.max(1, castCount + 2)) * Math.PI * 2;
        m.visible = i < castCount + 2;
        m.position.set(Math.cos(a) * radius, Math.sin(t * 4 + i) * 0.14, Math.sin(a) * radius);
        m.rotation.y = t * 5 + i;
      });
      const letters = player.buffer.replace(/ /g, "");
      fx.letters.forEach((sp, i) => {
        sp.visible = f === player && i < letters.length;
        if (!sp.visible) return;
        sp.material.map = letterTextures[letters[i]];
        const a = -t * 1.6 + (i / Math.max(1, letters.length)) * Math.PI * 2;
        sp.position.set(Math.cos(a) * (radius + 0.22),
          0.3 + Math.sin(t * 3 + i * 1.3) * 0.07, Math.sin(a) * (radius + 0.22));
      });
    }

    // Haste aura + wind streaks while moving.
    const hasted = t < f.hasteUntil && game.state === "fighting";
    fx.hasteRing.visible = hasted;
    if (hasted) {
      fx.hasteRing.position.set(f.pos.x, 0.22, f.pos.z);
      fx.hasteRing.rotation.z = t * 3;
      fx.hasteRing.scale.setScalar(1 + Math.sin(t * 7) * 0.12);
      if (t > fx.trailAt) {
        fx.trailAt = t + 0.06;
        spawnParticles(f.pos.clone().setY(1), 0x7dff8a, 2, 1.6, 0.4, 0.08, { gravity: 0 });
      }
    }

    // Barrier shell, opacity tracks remaining absorb.
    const barrierUp = f.barrierHp > 0 && t < f.barrierUntil && game.state === "fighting";
    fx.barrierShell.visible = barrierUp;
    if (barrierUp) {
      fx.barrierShell.position.set(f.pos.x, 1.25, f.pos.z);
      fx.barrierShell.scale.setScalar(1 + Math.sin(t * 5) * 0.045);
      fx.barrierShell.material.opacity = 0.08 + 0.14 * (f.barrierHp / 25);
      fx.barrierShell.rotation.y = t * 0.8;
    }

    // Empower glow ring until the next spell consumes it.
    fx.empowerRing.visible = f.empowered && game.state === "fighting";
    if (fx.empowerRing.visible) {
      fx.empowerRing.position.set(f.pos.x, 1.05 + Math.sin(t * 4) * 0.12, f.pos.z);
      fx.empowerRing.rotation.z = -t * 2.6;
      if (Math.random() < 0.35) {
        spawnParticles(eye, 0xffd97a, 1, 1.4, 0.5, 0.08, { gravity: 2.5 });
      }
    }

    // Delayed Casting marker: floating rune above the caster, pulsing
    // faster as the queued spell's release approaches.
    const queued = delayedCasts.find((d) => d.owner === f);
    fx.delayedMarker.visible = (f.delayedFlag || !!queued) && game.state === "fighting";
    if (fx.delayedMarker.visible) {
      fx.delayedMarker.position.set(f.pos.x, 2.75 + Math.sin(t * 3) * 0.12, f.pos.z);
      const urgency = queued ? clamp(1 - (queued.at - t) / 5, 0, 1) : 0.25;
      fx.gem.rotation.y = t * (2 + urgency * 7);
      fx.gem.scale.setScalar(1 + Math.sin(t * (4 + urgency * 10)) * 0.22);
      fx.orbit.rotation.z = t * (1.5 + urgency * 4);
      if (Math.random() < 0.25 + urgency * 0.4) {
        spawnParticles(fx.delayedMarker.position.clone(), 0xb46bff, 1, 1.2, 0.5, 0.08, { gravity: 0 });
      }
    }
  }

  // Bot power-shot telegraph at its wand tip.
  botChargeGlow.visible = bot.charging && game.state === "fighting";
  if (botChargeGlow.visible) {
    botChargeGlow.position.copy(eyePos(bot))
      .add(facingDir(bot).multiplyScalar(0.85));
    botChargeGlow.position.y -= 0.15;
    botChargeGlow.scale.setScalar(0.6 + bot.charge * 2.1);
    botChargeGlow.material.opacity = 0.55 + bot.charge * 0.45;
    botChargeGlow.rotation.y = t * 6;
    if (Math.random() < 0.6) {
      spawnParticles(botChargeGlow.position, 0xaad4ff, 2, 1.4, 0.35, 0.07, { gravity: 0 });
    }
  }

  // Power-shot charge glow grows with the charge.
  chargeGlow.visible = player.charging && game.state === "fighting";
  if (chargeGlow.visible) {
    chargeGlow.scale.setScalar(0.6 + player.charge * 2.1);
    chargeGlow.material.opacity = 0.55 + player.charge * 0.45;
    chargeGlow.rotation.y = t * 6;
    if (Math.random() < 0.6) {
      spawnParticles(eyePos(player).add(facingDir(player).multiplyScalar(0.9)),
        0xaad4ff, 2, 1.4, 0.35, 0.07, { gravity: 0 });
    }
  }
}

function updateBotModel() {
  botGroup.position.copy(bot.pos);
  botGroup.rotation.y = bot.yaw;
  const heldKind = bot.stance === "wand" ? "wand"
    : bot.stance === "weapon" ? bot.weapon : `${bot.shield}shield`;
  for (const [kind, mesh] of Object.entries(botHeld)) mesh.visible = kind === heldKind;
  if (bot.stance === "weapon" && bot.shield === "small") botHeld.smallshield.visible = true;
  const swing = bot.swingTimer > 0 ? Math.sin((0.28 - bot.swingTimer) / 0.28 * Math.PI) : 0;
  botHeld[heldKind].rotation.x = -swing * 1.6 + (bot.blocking ? -0.5 : 0);
  if (!bot.pendingCast) botCircle.visible = false;
}

function updateGroundCircle() {
  // Show the player's circle while an area spell is the current match.
  let show = false;
  if (player.casting && player.buffer) {
    const segments = player.buffer.split(" ").filter(Boolean);
    const current = segments[segments.length - 1];
    const r = current ? matchSpell(current, roundElapsed(), () => 0) : null;
    if (r && r.spell && ["frostbite", "meteor", "earthwall"].includes(r.spell.effect)) {
      const pos = aimPoint(player, r.spell.effect === "earthwall" ? 14 : 42);
      playerCircle.position.set(pos.x, 0.05, pos.z);
      playerCircle.scale.setScalar(
        r.spell.effect === "meteor" ? 5 : r.spell.effect === "frostbite" ? 3.6 : 2.6);
      show = true;
    }
  }
  playerCircle.visible = show;
}

function updateHud() {
  const elapsed = roundElapsed();
  const remaining = Math.max(0, ROUND_SECONDS - elapsed);
  $("timer").textContent =
    `${Math.floor(remaining / 60)}:${String(Math.floor(remaining % 60)).padStart(2, "0")}`;
  $("score").textContent = `You ${game.score.player} — ${game.score.bot} Bot`;
  $("roundlabel").textContent = game.practice ? "Practice" : `Round ${game.round}`;
  $("hp-fill").style.width = `${player.hp}%`;
  $("hp-num").textContent = `${Math.ceil(player.hp)} / 100`;
  $("mp-fill").style.width = `${(player.mp / manaCapAt(elapsed)) * 100}%`;
  $("mp-num").textContent = `${Math.floor(player.mp)} / ${manaCapAt(elapsed)}`;
  $("st-fill").style.width = `${(player.stamina / 150) * 100}%`;
  $("st-num").textContent = `${Math.floor(player.stamina)} / 150`;
  const stanceName = { wand: "Wand [1]", weapon: `${player.weapon} [2]`,
    shield: `${player.shield} shield [3]` }[player.stance];
  $("stance").textContent =
    `Stance: ${stanceName}${player.swapTimer > 0 ? " (swapping…)" : ""}` +
    `${player.empowered ? " · Empowered" : ""}${player.barrierHp > 0 ? ` · Barrier ${Math.ceil(player.barrierHp)}` : ""}` +
    `${player.charging ? ` · Charging ${Math.round(player.charge * 100)}%` : ""}` +
    `${delayedCasts.some((d) => d.owner === player) ? " · Delayed spell pending" : ""}`;
  $("bot-hp").textContent = `Bot HP: ${Math.ceil(bot.hp)}` +
    `${bot.casting ? " · casting…" : ""}${bot.charging ? " · charging a power shot…" : ""}`;

  // Buffer with per-segment quality colours.
  const bufferEl = $("buffer");
  if (player.buffer) {
    bufferEl.innerHTML = player.buffer.split("").map((ch, i, arr) => {
      if (ch === " ") return `<span class="q-space">␣</span>`;
      const segStart = arr.lastIndexOf(" ", i) + 1;
      const segEnd = arr.indexOf(" ", i) === -1 ? arr.length : arr.indexOf(" ", i);
      const seg = arr.slice(segStart, segEnd).join("");
      return `<span class="q-${bufferQuality(seg, elapsed)}">${ch}</span>`;
    }).join("");
    const { results, totalMp } = evaluateBuffer(player.buffer, elapsed, () => 0);
    $("buffer-hint").textContent = results.map((r) =>
      r.spell ? `${r.spell.name}${r.status === "locked" ? " (locked)" : ""}` : r.status
    ).join(" → ") + ` · ${totalMp} MP`;
  } else {
    bufferEl.innerHTML = "";
    $("buffer-hint").textContent = player.casting ? "type a spell…" : "";
  }

  // Spellbook locked shading.
  document.querySelectorAll("#spellbook .spell").forEach((el) => {
    const spell = spellByCombo(el.dataset.combo);
    el.classList.toggle("locked", !isUnlocked(spell, elapsed));
  });
}

function checkUnlockAnnouncements() {
  const elapsed = roundElapsed();
  for (const [tier, label] of [["medium", "Medium spells unlocked!"],
      ["long", "Long spells unlocked!"], ["higher", "Higher-letter spells unlocked!"]]) {
    if (elapsed >= unlockTimeForTier(tier) && !game.announced.has(tier)) {
      game.announced.add(tier);
      announce(label, 2.2);
    }
  }
}

function frame() {
  requestAnimationFrame(frame);
  const t = now();
  const dt = clamp((performance.now() - game.lastTime) / 1000, 0, 0.05);
  game.lastTime = performance.now();

  if (game.state === "countdown") {
    game.stateTimer -= dt;
    updatePlayer(dt);
    if (game.stateTimer <= 0) {
      game.state = "fighting";
      announce("Fight!", 1.1);
    }
  } else if (game.state === "fighting") {
    game.roundTime += dt;
    updatePlayer(dt);
    updateBot(dt);
    updateFighterCommon(player, dt);
    updateFighterCommon(bot, dt);
    updateProjectiles(dt);
    for (let i = pendingChainCasts.length - 1; i >= 0; i--) {
      if (t >= pendingChainCasts[i].at) pendingChainCasts.splice(i, 1)[0].doCast();
    }
    updateAreasAndEffects();
    checkUnlockAnnouncements();
    if (game.roundTime >= ROUND_SECONDS) {
      if (player.hp === bot.hp) endRound(null, "tie");
      else endRound(player.hp > bot.hp ? player : bot, "timeout");
    }
  } else if (game.state === "roundEnd") {
    game.stateTimer -= dt;
    updateAreasAndEffects();
    if (game.stateTimer <= 0) {
      if (!game.replayRound) game.round++;
      startRound();
    }
  } else if (game.state === "menu" || game.state === "matchEnd") {
    for (const mesh of Object.values(viewHeld)) mesh.visible = false;
    chargeGlow.visible = false;
    botChargeGlow.visible = false;
    for (const fx of [playerFx, botFx]) {
      fx.cast.visible = fx.hasteRing.visible = fx.barrierShell.visible = false;
      fx.empowerRing.visible = fx.delayedMarker.visible = false;
    }
    // Slow orbit of the arena behind the menu.
    const a = t * 0.07;
    camera.position.set(Math.cos(a) * 47, 25, Math.sin(a) * 47);
    camera.lookAt(0, 3, 0);
    botGroup.position.set(0, 0, -17);
    botGroup.rotation.y = Math.PI;
  }
  if (game.state !== "menu" && game.state !== "paused") {
    updatePersistentFx(dt);
    updateBotModel();
    updateGroundCircle();
    updateHud();
  }
  updateStadium(t);
  renderer.render(scene, camera);
}

addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

buildSpellbook();
frame();
