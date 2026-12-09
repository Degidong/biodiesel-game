/* ===== Lab Biodiesel 3D - bagian 1: konfigurasi, state, utilitas ===== */
"use strict";
const $ = id => document.getElementById(id);

if (!window.THREE || !THREE.OrbitControls) {
  $('loading').innerHTML = '<div class="load-box"><h2>Three.js belum termuat</h2><p style="margin-top:8px">Game 3D membutuhkan internet (CDN Three.js). Untuk offline, taruh three.min.js dan OrbitControls.js (r128) di folder <b>lib/</b>.</p></div>';
  throw new Error('THREE tidak tersedia');
}
const T = THREE;

/* Semua angka bisa diubah di sini */
const CFG = {
  oilMin: 100, oilMax: 280, oilDefault: 200,
  methRatio: 0.20,          // total metoksida = 20% dari volume minyak
  firstPortion: 0.8,        // tahap 1 memakai 80% metoksida
  secondPortion: 0.2,       // tahap 2 memakai 20% metoksida
  methTol: 1.5,             // toleransi takaran (mL)
  glyc1: 0.10, glyc2: 0.035, // volume gliserol (x V minyak) tahap 1 dan 2
  washRatio: 0.30, washCount: 3, washPH: [9.8, 8.4, 7.0],
  reactTemp: 60, reactTol: 2, reactMinutes: 60, reactRealSec: 20,
  methanolBoil: 64.7,
  settleSec: 4, drainRate: 7,
  washTemp: 50, washTol: 2,
  vacTemp: 100, vacTol: 2, vacMinutes: 30, vacRealSec: 12,
  heatGain: 1.15, ambient: 27
};

const COL = {
  oil: 0xe6c040, mix: 0xdc9a2e, cloud: 0xe0a93c, gly: 0x5a3418, bio: 0xf2cf5a,
  meth: 0xb5542a, wash: [0xcdb77a, 0xdcd0a4, 0xe2eef1], water: 0xcfe6ef
};

const S = {
  i: -1, started: false, ended: false, busy: false, speed: 1,
  V: 200, methTotal: 40, methAdded: 0,
  oilV: 360, cylV: 0, methV: 60,
  temps: [CFG.ambient, CFG.ambient, CFG.ambient], power: 0, stir: false, lastHk: 0,
  hold: 0, okT: 0, sliderVal: 0,
  score: 1000, loss: 0,
  R: { v: 0, color: COL.oil, op: .92 },
  F: { top: 0, bottom: 0, mix: 0, topColor: COL.cloud, botColor: COL.gly, topOp: .9 },
  waste: { v: 0, color: COL.gly },
  washV: 0,
  flask: { v: 0, color: COL.cloud, op: .8 },
  cond: false, pump: false, washCycle: 0, finalVol: 0
};
let ST = {}; // state lokal langkah aktif

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = t => t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
const lerpCol = (a, b, t) => new T.Color(a).lerp(new T.Color(b), clamp(t, 0, 1));
const V3 = (x, y, z) => new T.Vector3(x, y, z);

/* ---- tween sederhana ---- */
const tweens = [];
function tween(dur, onUpdate, onDone) {
  const tw = { t: 0, dur, onUpdate, onDone };
  tweens.push(tw);
  return tw;
}
function updateTweens(dt) {
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i];
    tw.t += dt;
    const k = Math.min(1, tw.t / tw.dur);
    tw.onUpdate(ease(k), k);
    if (k >= 1) { tweens.splice(i, 1); if (tw.onDone) tw.onDone(); }
  }
}

/* ---- suara ---- */
let audioCtx = null, soundOn = true;
function beep(kind) {
  if (!soundOn) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    const f = { ok: [660, 880], err: [260, 170], click: [520, 520], done: [523, 784] }[kind] || [440, 440];
    const t0 = audioCtx.currentTime;
    o.type = 'sine';
    o.frequency.setValueAtTime(f[0], t0);
    o.frequency.linearRampToValueAtTime(f[1], t0 + .15);
    g.gain.setValueAtTime(.07, t0);
    g.gain.exponentialRampToValueAtTime(.0001, t0 + .25);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(); o.stop(t0 + .26);
  } catch (e) { /* abaikan */ }
}

/* ---- toast & status ---- */
let toastTimer = null;
function toast(msg, type, ms) {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'show ' + (type || '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, ms || 3000);
  if (type === 'bad' || type === 'warn') beep('err');
}
let lastStatus = '';
function setStatus(text, kind) {
  const key = text + '|' + kind;
  if (key === lastStatus) return;
  lastStatus = key;
  const el = $('status');
  el.textContent = text;
  el.className = 'status ' + (kind || '');
}
function penalty(points, lossPct) {
  S.score = Math.max(0, S.score - points);
  S.loss += lossPct || 0;
}

/* ---- cairan di dalam wadah (lathe dari profil [radius, y]) ---- */
class Liquid {
  constructor(parent, pts, cap, inset) {
    this.pts = pts; this.cap = cap; this.inset = inset || .92;
    this.group = new T.Group(); parent.add(this.group);
    this.meshes = [];
    this.yMin = pts[0][1]; this.yMax = pts[pts.length - 1][1];
    const N = 80; this.tab = [[this.yMin, 0]];
    let cum = 0; const h = (this.yMax - this.yMin) / N;
    for (let i = 1; i <= N; i++) {
      const y = this.yMin + h * i, r = this.r(y - h / 2);
      cum += Math.PI * r * r * h; this.tab.push([y, cum]);
    }
    this.total = cum;
  }
  r(y) {
    const p = this.pts;
    if (y <= p[0][1]) return p[0][0] * this.inset;
    for (let i = 1; i < p.length; i++) {
      if (y <= p[i][1]) {
        const a = p[i - 1], b = p[i];
        const t = b[1] === a[1] ? 0 : (y - a[1]) / (b[1] - a[1]);
        return (a[0] + (b[0] - a[0]) * t) * this.inset;
      }
    }
    return p[p.length - 1][0] * this.inset;
  }
  yAt(f) {
    const target = f * this.total, tab = this.tab;
    for (let i = 1; i < tab.length; i++) {
      if (tab[i][1] >= target) {
        const a = tab[i - 1], b = tab[i];
        const t = b[1] === a[1] ? 0 : (target - a[1]) / (b[1] - a[1]);
        return a[0] + (b[0] - a[0]) * t;
      }
    }
    return this.yMax;
  }
  surface(v) { return this.yAt(Math.min(1, v / this.cap)); }
  seg(y0, y1) {
    const pts = [new T.Vector2(0.001, y0), new T.Vector2(this.r(y0), y0)];
    const n = Math.max(1, Math.ceil((y1 - y0) / 0.12));
    for (let i = 1; i <= n; i++) { const y = y0 + (y1 - y0) * i / n; pts.push(new T.Vector2(this.r(y), y)); }
    pts.push(new T.Vector2(0.001, y1));
    return new T.LatheGeometry(pts, 32);
  }
  /* layers: [{v (mL), color, op}] dari bawah ke atas */
  set(layers) {
    let acc = 0, mi = 0;
    for (const l of layers) {
      if (!(l.v > 0.05)) continue;
      const f0 = Math.min(1, acc / this.cap); acc += l.v;
      const f1 = Math.min(1, acc / this.cap);
      const y0 = this.yAt(f0), y1 = this.yAt(f1);
      if (y1 - y0 < 0.005) continue;
      let m = this.meshes[mi];
      if (!m) {
        m = new T.Mesh(new T.BufferGeometry(), new T.MeshStandardMaterial({ transparent: true, roughness: .25, side: T.DoubleSide }));
        m.raycast = () => {};
        this.group.add(m); this.meshes.push(m);
      }
      m.geometry.dispose();
      m.geometry = this.seg(y0, y1);
      m.material.color.set(l.color);
      m.material.opacity = l.op == null ? .92 : l.op;
      m.visible = true; mi++;
    }
    for (; mi < this.meshes.length; mi++) this.meshes[mi].visible = false;
  }
}

/* ===== bagian 2: scene 3D, objek lab, animasi tuang, kamera, klik ===== */
"use strict";
const renderer = new T.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFSoftShadowMap;
$('scene').appendChild(renderer.domElement);
const scene = new T.Scene();
scene.background = new T.Color(0xf1e6d3);
scene.fog = new T.Fog(0xf1e6d3, 45, 100);
const camera = new T.PerspectiveCamera(45, 1, 0.1, 200);
const controls = new T.OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = .08;
controls.maxPolarAngle = Math.PI * .49; controls.minDistance = 4; controls.maxDistance = 34;
controls.autoRotate = true; controls.autoRotateSpeed = .8;

scene.add(new T.HemisphereLight(0xfff4e0, 0xb59870, .95));
const sun = new T.DirectionalLight(0xffffff, .85);
sun.position.set(10, 18, 12); sun.target.position.set(5, 0, 0);
sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -22, right: 22, top: 14, bottom: -14, near: 1, far: 60 });
sun.shadow.camera.updateProjectionMatrix();
scene.add(sun, sun.target);

/* ---- material & helper ---- */
const std = (c, r, m) => new T.MeshStandardMaterial({ color: c, roughness: r == null ? .6 : r, metalness: m || 0 });
const M = {
  wood: std(0xb98b5c, .7), cab: std(0x8d6b47, .8), wall: std(0xf7f0e3, .95), floor: std(0xe4d3b6, .9),
  dark: std(0x34343a, .5, .4), steel: std(0xb9bcc2, .35, .8), rubber: std(0x2b2b2b, .9),
  red: std(0xc4492f, .6), blue: std(0x3d6fa0, .5, .2), brown: std(0x7a4a1f, .5)
};
const glass = new T.MeshStandardMaterial({ color: 0xdff1f7, transparent: true, opacity: .22, roughness: .05, metalness: .1, side: T.DoubleSide, depthWrite: false });
function mk(geo, mat, x, y, z, cast) {
  const m = new T.Mesh(geo, mat);
  m.position.set(x || 0, y || 0, z || 0);
  m.castShadow = cast !== false; m.receiveShadow = true;
  return m;
}
const cylM = (rt, rb, h, mat, x, y, z) => mk(new T.CylinderGeometry(rt, rb, h, 24), mat, x, y, z);
const boxM = (w, h, d, mat, x, y, z) => mk(new T.BoxGeometry(w, h, d), mat, x, y, z);
function glassOf(pts) {
  const g = new T.Mesh(new T.LatheGeometry(pts.map(p => new T.Vector2(p[0], p[1])), 48), glass);
  g.castShadow = false; return g;
}
function hit(r, x, y, z) {
  const m = new T.Mesh(new T.SphereGeometry(r, 10, 8), new T.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
  m.position.set(x, y, z); return m;
}
function labelTex(lines, w, h, bg, fg, fs) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d');
  x.fillStyle = bg; x.fillRect(0, 0, w, h);
  x.strokeStyle = fg; x.lineWidth = 5; x.strokeRect(5, 5, w - 10, h - 10);
  x.fillStyle = fg; x.font = 'bold ' + fs + 'px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  lines.forEach((t, i) => x.fillText(t, w / 2, h * (i + 1) / (lines.length + 1)));
  return new T.CanvasTexture(c);
}
function labelPlane(lines, w, h, bg, fg, fs, pw, ph) {
  return new T.Mesh(new T.PlaneGeometry(pw, ph), new T.MeshBasicMaterial({ map: labelTex(lines, w, h, bg, fg, fs) }));
}

/* ---- registri objek yang bisa diklik ---- */
const OBJ = {
  oilBottle: ['Botol minyak', 'Bahan baku biodiesel (trigliserida).'],
  cylinder: ['Gelas ukur', 'Dipakai untuk mengukur volume minyak (V minyak).'],
  methoxide: ['Larutan metoksida', 'Campuran metanol + katalis KOH, katalis reaksi transesterifikasi.'],
  reactor: ['Reaktor biodiesel', 'Tempat minyak bereaksi dengan metoksida sambil dipanaskan dan diaduk.'],
  condenser: ['Kondensor', 'Mendinginkan uap metanol supaya kembali menjadi cair.'],
  hotplate1: ['Pemanas + pengaduk reaktor', 'Klik untuk menyalakan/mematikan. Atur daya di panel kanan.'],
  funnel: ['Corong pisah', 'Memisahkan biodiesel (fasa atas) dari gliserol atau air (fasa bawah).'],
  stopcock: ['Keran corong pisah', 'Buka untuk mengeluarkan fasa bawah, tutup sebelum fasa atas ikut keluar.'],
  washBeaker: ['Air cuci hangat', 'Air 50°C untuk mencuci sisa metanol, KOH, sabun, dan gliserol.'],
  hotplate2: ['Pemanas air cuci', 'Klik untuk menyalakan pemanas, target 50°C.'],
  vacFlask: ['Labu pengering vakum', 'Tempat biodiesel dikeringkan dari sisa air.'],
  pump: ['Pompa vakum', 'Menurunkan tekanan agar air dan sisa metanol cepat menguap.'],
  hotplate3: ['Pemanas labu vakum', 'Klik untuk menyalakan pemanas, target 100°C.']
};
const clickables = {};
function reg(g, id) {
  g.userData = { id, name: OBJ[id][0], info: OBJ[id][1] };
  clickables[id] = g;
}
const G = {}, LQ = {}, HP = [];

/* ---- ruangan & meja ---- */
(function buildRoom() {
  scene.add(mk(new T.PlaneGeometry(160, 70), M.floor, 0, -3.3, 0, false));
  scene.children[scene.children.length - 1].rotation.x = -Math.PI / 2;
  scene.add(boxM(31, .5, 7.6, M.wood, 4.75, -.25, 0));
  scene.add(boxM(30.4, 2.8, 7.1, M.cab, 4.75, -1.9, 0));
  scene.add(boxM(80, 24, .5, M.wall, 4.75, 8, -4.7));
  scene.add(boxM(31, 5, .15, std(0xe8d9bf, .9), 4.75, 2.6, -4.35));
  scene.add(boxM(16, .2, 1.2, M.wood, 4, 8.6, -4));
  const cols = [0x8fc1d4, 0xe0a030, 0xb5542a, 0x7fb28a, 0xd9c0a3];
  for (let i = 0; i < 12; i++) {
    const h = 1 + (i % 4) * .35;
    scene.add(cylM(.35, .35, h, std(cols[i % 5], .4), -3 + i * 1.15, 8.7 + h / 2, -4));
  }
  const poster = labelPlane(['LAB BIODIESEL', 'Transesterifikasi 2 Tahap'], 512, 256, '#d9c0a3', '#4a2e14', 44, 6, 3);
  poster.position.set(-6, 6.6, -4.4); scene.add(poster);
  const names = [['1. PERSIAPAN', -5.3], ['2. REAKSI (TRANS 1 & 2)', 0], ['3. CORONG PISAH + CUCI', 7.3], ['4. PENGERINGAN VAKUM', 14.9]];
  names.forEach(n => {
    const p = labelPlane([n[0]], 512, 96, '#fffaf1', '#7a5230', 40, 5, .94);
    p.rotation.x = -Math.PI / 2; p.position.set(n[1], .02, 3.1); scene.add(p);
  });
})();

/* ---- pemanas ---- */
function buildHotplate(x, idx) {
  const g = new T.Group(); g.position.set(x, 0, 0);
  g.add(boxM(3.4, .5, 3.4, M.dark, 0, .25, 0));
  const discMat = new T.MeshStandardMaterial({ color: 0x777777, roughness: .4, metalness: .6, emissive: 0x000000 });
  g.add(mk(new T.CylinderGeometry(1.45, 1.45, .07, 40), discMat, 0, .535, 0));
  const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 96;
  const tex = new T.CanvasTexture(canvas);
  const scr = new T.Mesh(new T.PlaneGeometry(1.5, .56), new T.MeshBasicMaterial({ map: tex }));
  scr.position.set(-.5, .25, 1.71); g.add(scr);
  const knobG = new T.Group(); knobG.position.set(.95, .25, 1.72);
  const kn = cylM(.22, .22, .14, M.steel, 0, 0, 0); kn.rotation.x = Math.PI / 2; knobG.add(kn);
  knobG.add(boxM(.05, .2, .06, M.red, 0, .12, .08));
  g.add(knobG);
  reg(g, 'hotplate' + (idx + 1));
  scene.add(g);
  HP[idx] = { g, discMat, ctx: canvas.getContext('2d'), tex, knobG, idx };
}
function drawDisp(h, temp, power) {
  const c = h.ctx;
  c.fillStyle = '#14210f'; c.fillRect(0, 0, 256, 96);
  c.fillStyle = (h.idx === 0 && temp > CFG.methanolBoil && S.methAdded > 0) ? '#ff6b4a' : '#9dff7a';
  c.font = 'bold 54px monospace'; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillText(temp.toFixed(1) + '°', 128, 42);
  c.font = 'bold 16px monospace'; c.fillStyle = '#7bd35a';
  c.fillText('PWR ' + Math.round(power) + '%', 128, 80);
  h.tex.needsUpdate = true;
}
buildHotplate(0, 0); buildHotplate(9.4, 1); buildHotplate(13.2, 2);

/* ---- persiapan: botol minyak, gelas ukur, botol metoksida ---- */
(function buildPrep() {
  // botol minyak
  const bp = [[.9, 0], [.95, .1], [.95, 2.2], [.5, 2.9], [.35, 3.4], [.4, 3.5]];
  const g = new T.Group(); g.position.set(-7.6, 0, .6);
  g.add(glassOf(bp)); LQ.oil = new Liquid(g, bp, 400);
  g.add(cylM(.42, .42, .3, M.dark, 0, 3.65, 0));
  const lb = labelPlane(['MINYAK'], 256, 128, '#fffaf1', '#4a2e14', 46, 1.3, .65); lb.position.set(0, 1.2, .97); g.add(lb);
  reg(g, 'oilBottle'); scene.add(g); G.oil = g;
  // gelas ukur
  const cp = [[.5, 0], [.5, 3.4]];
  const c = new T.Group(); c.position.set(-5.5, 0, .8);
  c.add(glassOf(cp)); LQ.cyl = new Liquid(c, cp, 300);
  c.add(cylM(.7, .7, .1, M.steel, 0, .05, 0));
  for (let i = 1; i <= 5; i++) {
    const ring = mk(new T.TorusGeometry(.51, .015, 6, 24), M.dark, 0, 3.4 * i / 6 * 1, 0, false);
    ring.rotation.x = Math.PI / 2; c.add(ring);
  }
  reg(c, 'cylinder'); scene.add(c); G.cyl = c;
  // botol metoksida
  const mp = [[.6, 0], [.6, 1.8], [.3, 2.3], [.3, 2.6]];
  const m = new T.Group(); m.position.set(-3.1, 0, 1.4);
  m.add(glassOf(mp)); LQ.meth = new Liquid(m, mp, 100);
  m.add(cylM(.34, .34, .25, M.red, 0, 2.72, 0));
  const ml = labelPlane(['METOKSIDA', '(MeOH+KOH)'], 256, 128, '#fffaf1', '#b5542a', 34, 1, .5); ml.position.set(0, 1, .61); m.add(ml);
  reg(m, 'methoxide'); scene.add(m); G.meth = m;
})();

/* ---- reaktor, kondensor, penyangga ---- */
const POS = { reactor: V3(0, .56, 0) };
(function buildReactor() {
  const rp = [[.6, 0], [.95, .12], [1, .3], [1, 2.8], [1.08, 2.86]];
  const g = new T.Group(); g.position.copy(POS.reactor);
  g.add(glassOf(rp)); LQ.reactor = new Liquid(g, rp, 450);
  G.stir = boxM(.7, .12, .16, M.dark, 0, .16, 0); g.add(G.stir);
  g.add(cylM(.07, .07, 3, glass, .55, 1.6, .5));
  G.thermo = mk(new T.CylinderGeometry(.03, .03, 1, 8).translate(0, .5, 0), std(0xd23a2a, .4), .55, .3, .5, false);
  g.add(G.thermo);
  g.add(hit(.9, 0, 1.4, 0));
  reg(g, 'reactor'); scene.add(g); G.reactor = g;
  // penyangga kondensor
  scene.add(cylM(.08, .08, 8.4, M.steel, 0, 4.2, -1.7));
  scene.add(boxM(2.2, .15, 1.4, M.dark, 0, .08, -1.7));
  const arm = cylM(.06, .06, 1.5, M.steel, 0, 4.8, -.95); arm.rotation.x = Math.PI / 2; scene.add(arm);
  const ring = mk(new T.TorusGeometry(.5, .07, 8, 24), M.steel, 0, 4.8, 0); ring.rotation.x = Math.PI / 2; scene.add(ring);
  // kondensor
  const c = new T.Group();
  c.add(cylM(.2, .2, 3.6, glass, 0, 1.8, 0));
  G.jacket = mk(new T.CylinderGeometry(.42, .42, 2.4, 20), new T.MeshStandardMaterial({ color: 0x5aa7d8, transparent: true, opacity: .25, depthWrite: false }), 0, 2.1, 0, false);
  c.add(G.jacket);
  const n1 = cylM(.08, .08, .6, M.blue, .5, 3.1, 0); n1.rotation.z = Math.PI / 2; c.add(n1);
  const n2 = cylM(.08, .08, .6, M.blue, .5, .9, 0); n2.rotation.z = Math.PI / 2; c.add(n2);
  c.add(hit(.9, 0, 1.8, 0));
  c.position.set(1.6, .42, -2.4); c.rotation.z = Math.PI / 2;
  reg(c, 'condenser'); scene.add(c); G.cond = c;
})();

/* ---- corong pisah + gelas limbah ---- */
const FUN = V3(5.2, 2.4, 0);
(function buildFunnel() {
  const full = [[.07, 0], [.07, .3]];
  for (let i = 1; i <= 8; i++) full.push([.07 + 1.02 * i / 8, .3 + 1.6 * i / 8]);
  const cy = 2.15, R = 1.15;
  for (let y = 2.1; y <= 3.25; y += .15) full.push([Math.sqrt(Math.max(.01, R * R - (y - cy) * (y - cy))), y]);
  full.push([.3, 3.3], [.3, 3.75], [.38, 3.78]);
  const lp = full.filter(p => p[1] <= 2.9);
  const g = new T.Group(); g.position.copy(FUN);
  g.add(glassOf(full)); LQ.funnel = new Liquid(g, lp, 480);
  g.add(cylM(.34, .28, .35, M.dark, 0, 3.95, 0));
  // keran
  const sc = new T.Group(); sc.position.set(0, .15, 0);
  const body = cylM(.13, .13, .5, M.steel, 0, 0, 0); body.rotation.x = Math.PI / 2; sc.add(body);
  G.sc = new T.Group(); G.sc.position.set(0, 0, .3);
  G.sc.add(cylM(.05, .05, .7, M.red, 0, 0, 0).rotateZ(Math.PI / 2));
  G.sc.rotation.z = Math.PI / 2; sc.add(G.sc);
  sc.add(hit(.55, 0, .05, .1));
  reg(sc, 'stopcock'); g.add(sc);
  g.add(hit(1.1, 0, 1.8, 0));
  reg(g, 'funnel'); scene.add(g); G.funnel = g;
  // penyangga
  scene.add(cylM(.08, .08, 8.4, M.steel, 5.2, 4.2, -1.6));
  scene.add(boxM(3, .2, 2, M.dark, 5.2, .1, -1.1));
  const arm = cylM(.06, .06, 1.2, M.steel, 5.2, 3.4, -1.05); arm.rotation.x = Math.PI / 2; scene.add(arm);
  const ring = mk(new T.TorusGeometry(.55, .07, 8, 24), M.steel, 5.2, 3.4, 0); ring.rotation.x = Math.PI / 2; scene.add(ring);
  // gelas limbah
  const wp = [[.8, 0], [.8, 1.7]];
  const w = new T.Group(); w.position.set(5.2, 0, .1);
  w.add(glassOf(wp)); LQ.waste = new Liquid(w, wp, 500);
  scene.add(w);
  const ds = new T.Mesh(new T.CylinderGeometry(.05, .05, 1, 8).translate(0, -.5, 0), new T.MeshStandardMaterial({ color: COL.gly }));
  ds.position.set(5.2, 2.4, 0); ds.visible = false; ds.raycast = () => {};
  scene.add(ds); G.drain = ds;
})();

/* ---- air cuci ---- */
(function buildWash() {
  const wp = [[.95, 0], [.95, 2.1], [1, 2.15]];
  const g = new T.Group(); g.position.set(9.4, .56, 0);
  g.add(glassOf(wp)); LQ.wash = new Liquid(g, wp, 260);
  const lb = labelPlane(['AIR CUCI 50°C'], 256, 96, '#fffaf1', '#2c6d8a', 34, 1.4, .5); lb.position.set(0, 1, 1); g.add(lb);
  g.add(hit(.9, 0, 1, 0));
  reg(g, 'washBeaker'); scene.add(g); G.wash = g;
})();

/* ---- pengeringan vakum ---- */
const FLASK_NUB = V3(14.15, 3.56, 0), PUMP_NOZ = V3(15.0, 1.4, 0), HOSE_FREE = V3(15.4, .15, 1.8);
(function buildVac() {
  const fp = [[1.3, 0], [1.35, .08], [.45, 2.4], [.45, 3.3], [.55, 3.35]];
  const g = new T.Group(); g.position.set(13.2, .56, 0);
  g.add(glassOf(fp)); LQ.flask = new Liquid(g, fp, 450);
  const nub = cylM(.1, .1, .6, glass, .75, 3, 0); nub.rotation.z = Math.PI / 2; g.add(nub);
  g.add(cylM(.5, .42, .35, M.rubber, 0, 3.5, 0));
  g.add(hit(1, 0, 1.4, 0));
  reg(g, 'vacFlask'); scene.add(g); G.flask = g;
  // pompa
  const p = new T.Group(); p.position.set(16.8, 0, 0);
  p.add(boxM(2.6, 1.8, 2, M.blue, 0, .9, 0));
  p.add(boxM(1.4, .25, 1.2, M.dark, 0, 1.9, 0));
  const nz = cylM(.12, .12, .6, M.steel, -1.5, 1.4, 0); nz.rotation.z = Math.PI / 2; p.add(nz);
  const gc = document.createElement('canvas'); gc.width = 256; gc.height = 256;
  G.gaugeCtx = gc.getContext('2d'); G.gaugeTex = new T.CanvasTexture(gc);
  const gp = new T.Mesh(new T.PlaneGeometry(1.2, 1.2), new T.MeshBasicMaterial({ map: G.gaugeTex }));
  gp.position.set(0, 1, 1.02); p.add(gp);
  p.add(hit(1.5, 0, 1, 0));
  reg(p, 'pump'); scene.add(p); G.pump = p;
  drawGauge(0);
  // selang
  G.hose = new T.Mesh(new T.BufferGeometry(), std(0x2f4f6f, .6));
  G.hose.raycast = () => {}; scene.add(G.hose);
  G.hoseEnd = HOSE_FREE.clone(); setHose(0);
})();
function drawGauge(v) {
  const c = G.gaugeCtx;
  c.fillStyle = '#fffaf1'; c.fillRect(0, 0, 256, 256);
  c.strokeStyle = '#4a2e14'; c.lineWidth = 8; c.beginPath(); c.arc(128, 140, 100, Math.PI * .8, Math.PI * 2.2); c.stroke();
  c.save(); c.translate(128, 140); c.rotate(Math.PI * .8 + (v / 76) * Math.PI * 1.4);
  c.strokeStyle = '#c4492f'; c.lineWidth = 8; c.beginPath(); c.moveTo(0, 0); c.lineTo(85, 0); c.stroke(); c.restore();
  c.fillStyle = '#4a2e14'; c.font = 'bold 30px sans-serif'; c.textAlign = 'center';
  c.fillText('-' + Math.round(v) + ' cmHg', 128, 225);
  G.gaugeTex.needsUpdate = true;
}
function setHose(e) {
  G.hoseEnd = HOSE_FREE.clone().lerp(FLASK_NUB, e);
  const D = G.hoseEnd, C = D.clone().add(V3(.8, .5 + e * .2, .4 * (1 - e)));
  const B = PUMP_NOZ.clone().add(V3(.7, -.7 + e * .3, .3 * (1 - e)));
  G.hose.geometry.dispose();
  G.hose.geometry = new T.TubeGeometry(new T.CatmullRomCurve3([PUMP_NOZ.clone(), B, C, D]), 40, .09, 8, false);
}

/* ---- render isi cairan ---- */
function renderOil() { LQ.oil.set([{ v: S.oilV, color: COL.oil }]); }
function renderCyl() { LQ.cyl.set([{ v: S.cylV, color: COL.oil }]); }
function renderMeth() { LQ.meth.set([{ v: S.methV, color: COL.meth, op: .85 }]); }
function renderReactor() { LQ.reactor.set([{ v: S.R.v, color: S.R.color, op: S.R.op }]); }
function renderFunnel() {
  const F = S.F, mid = F.mix * (F.top + F.bottom);
  LQ.funnel.set([
    { v: (1 - F.mix) * F.bottom, color: F.botColor, op: .9 },
    { v: mid, color: lerpCol(F.topColor, F.botColor, .35), op: .92 },
    { v: (1 - F.mix) * F.top, color: F.topColor, op: F.topOp }
  ]);
}
function renderWaste() { LQ.waste.set([{ v: S.waste.v, color: S.waste.color, op: .9 }]); }
function renderWash() { LQ.wash.set([{ v: S.washV, color: COL.water, op: .6 }]); }
function renderFlask() { LQ.flask.set([{ v: S.flask.v, color: S.flask.color, op: S.flask.op }]); }
function addWaste(v, color) {
  const t = v / (S.waste.v + v + 1e-6);
  S.waste.color = lerpCol(S.waste.color, color, t).getHex();
  S.waste.v += v; renderWaste();
}

/* ---- aliran cairan berbentuk busur ---- */
function makeStream(p0, p1, arc, color) {
  const N = 30, pts = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    pts.push(V3(lerp(p0.x, p1.x, t), lerp(p0.y, p1.y, t) + 4 * arc * t * (1 - t), lerp(p0.z, p1.z, t)));
  }
  const mesh = new T.Mesh(new T.BufferGeometry(), new T.MeshStandardMaterial({ color, transparent: true, opacity: .9, roughness: .2 }));
  mesh.raycast = () => {};
  return {
    mesh,
    set(head, tail) {
      const i0 = Math.floor(tail * N), i1 = Math.min(N, Math.max(i0 + 2, Math.ceil(head * N)));
      mesh.geometry.dispose();
      mesh.visible = head > tail;
      if (!mesh.visible) return;
      const sub = pts.slice(i0, i1 + 1);
      mesh.geometry = new T.TubeGeometry(new T.CatmullRomCurve3(sub), Math.max(4, sub.length * 2), .07, 6, false);
    }
  };
}
function setBusy(b) {
  S.busy = b;
  const btn = $('btnAct'); if (btn) btn.disabled = b;
}
function pourArc(o) {
  const s = makeStream(o.from, o.to, o.arc, o.color);
  scene.add(s.mesh); setBusy(true);
  tween(o.dur, (e, k) => {
    s.set(Math.min(1, k / .22), Math.max(0, (k - .8) / .2));
    if (o.flow) o.flow(clamp((k - .18) / .62, 0, 1));
    if (o.tilt) o.tilt.g.rotation.z = o.tilt.ang * Math.sin(Math.PI * Math.min(1, k * 1.1));
  }, () => {
    scene.remove(s.mesh); s.mesh.geometry.dispose();
    if (o.tilt) o.tilt.g.rotation.z = 0;
    if (o.flow) o.flow(1);
    setBusy(false);
    if (o.done) o.done();
  });
}

/* ---- gelembung ---- */
class Bubbles {
  constructor(parent, n, rad) {
    this.rad = rad; this.items = [];
    const geo = new T.SphereGeometry(1, 8, 6), mat = new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: .55 });
    for (let i = 0; i < n; i++) {
      const m = new T.Mesh(geo, mat); m.visible = false; m.raycast = () => {}; parent.add(m);
      this.items.push({ m, t: Math.random(), x: 0, z: 0, s: .04 + Math.random() * .05, sp: .4 + Math.random() * .6 });
    }
  }
  update(dt, on, y0, y1, rate) {
    for (const it of this.items) {
      if (!on) { it.m.visible = false; continue; }
      it.t += dt * it.sp * (rate || 1);
      if (it.t > 1 || !it.m.visible) {
        it.t = it.m.visible ? 0 : it.t % 1;
        const a = Math.random() * 6.28, r = Math.random() * this.rad;
        it.x = Math.cos(a) * r; it.z = Math.sin(a) * r;
      }
      it.m.visible = true;
      it.m.position.set(it.x, y0 + (y1 - y0) * it.t, it.z);
      it.m.scale.setScalar(it.s);
    }
  }
}
const BUB = { reactor: new Bubbles(G.reactor, 16, .75), flask: new Bubbles(G.flask, 16, .6), wash: new Bubbles(G.wash, 10, .6) };

/* ---- penanda panah ---- */
const ANCH = {
  oilBottle: [-7.6, 4.5, .6], cylinder: [-5.5, 4.4, .8], methoxide: [-3.1, 3.7, 1.4], reactor: [0, 4.1, 0],
  hotplate1: [0, 1.9, 2.1], funnel: [5.2, 7.1, 0], stopcock: [5.2, 3.4, .5], washBeaker: [9.4, 3.8, 0],
  hotplate2: [9.4, 1.9, 2.1], vacFlask: [13.2, 4.7, 0], pump: [16.8, 3.1, 0], hotplate3: [13.2, 1.9, 2.1], condenser: [-.2, 1.9, -2.4]
};
const marker = new T.Group();
(function () {
  const mat = new T.MeshBasicMaterial({ color: 0xffc400, depthTest: false, transparent: true });
  const cone = new T.Mesh(new T.ConeGeometry(.4, .9, 16), mat); cone.rotation.x = Math.PI; cone.position.y = .45;
  const stem = new T.Mesh(new T.CylinderGeometry(.14, .14, .6, 12), mat); stem.position.y = 1.1;
  marker.add(cone, stem);
  marker.children.forEach(c => { c.renderOrder = 999; c.raycast = () => {}; });
  marker.visible = false; scene.add(marker);
})();
let markerId = null;
function setMarker(id) { markerId = id; marker.visible = !!id; }
function updateMarker(time) {
  if (!markerId) return;
  const a = ANCH[markerId];
  marker.position.set(a[0], a[1] + Math.sin(time * 4) * .25, a[2]);
}

/* ---- kamera ---- */
const AREAS = {
  prep: { t: [-5, 2, .5], p: [-5, 5.5, 11.5] }, react: { t: [0, 3, 0], p: [.5, 5.6, 12] },
  funnel: { t: [5.2, 3.6, 0], p: [5.5, 5.8, 12.5] }, wash: { t: [7.3, 3.4, 0], p: [7.3, 5.8, 13] },
  vac: { t: [14.6, 2.4, 0], p: [14.6, 5.2, 12.5] }, over: { t: [4.5, 2, 0], p: [5, 12, 27] }
};
const camGoal = { t: V3(0, 0, 0), p: V3(0, 0, 0), on: false };
function goArea(name) {
  const a = AREAS[name], k = Math.max(1, 1.75 / camera.aspect);
  const t = V3(a.t[0], a.t[1], a.t[2]);
  camGoal.t.copy(t); camGoal.p.copy(t).add(V3(a.p[0] - a.t[0], a.p[1] - a.t[1], a.p[2] - a.t[2]).multiplyScalar(k));
  camGoal.on = true;
}
controls.addEventListener('start', () => { camGoal.on = false; controls.autoRotate = false; });
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize); resize();
camera.position.set(5, 12, 27); controls.target.set(4.5, 2, 0);

/* ---- picking ---- */
const raycaster = new T.Raycaster(), ptr = new T.Vector2();
function pick(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  ptr.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ptr, camera);
  const hits = raycaster.intersectObjects(Object.values(clickables), true);
  for (const h of hits) {
    let o = h.object;
    while (o && !(o.userData && o.userData.id)) o = o.parent;
    if (o) return o.userData;
  }
  return null;
}

/* ===== bagian 3: definisi langkah-langkah praktikum (mengikuti slide) ===== */
"use strict";
const PHN = ['Persiapan', 'Transesterifikasi tahap 1', 'Transesterifikasi tahap 2', 'Pencucian', 'Pengeringan vakum'];
const STEPS = [];
const add = s => { STEPS.push(s); return s; };

function complete(msg) {
  if (ST.done) return;
  ST.done = true;
  toast('✅ ' + msg, 'ok'); beep('ok');
  setBusy(true);
  G.drain.visible = false;
  setTimeout(() => goStep(S.i + 1), 1000);
}
function heatState(h, lo, hi, needStir) {
  const t = S.temps[h];
  if (S.power <= 0) return ['Pemanas mati. Klik pemanas untuk menyalakan.', 'warn', false];
  if (needStir && !S.stir) return ['Nyalakan pengaduk agar panas merata!', 'warn', false];
  if (t < lo) return ['Memanaskan... suhu belum cukup', 'warn', false];
  if (t > hi) return ['Terlalu panas! Turunkan daya pemanas', 'bad', false];
  return ['Suhu pas ✔ pertahankan', 'ok', true];
}
function heatStep(o) {
  return Object.assign({
    ui: { type: 'none' }, targets: [], timer: null,
    update(dt) {
      const r = heatState(this.heater, this.band[0], this.band[1], this.heater === 0);
      setStatus(r[0], r[1]);
      ST.okT = r[2] ? (ST.okT || 0) + dt : Math.max(0, (ST.okT || 0) - dt * 2);
      if (ST.okT >= 1.5) complete(o.doneMsg);
    }
  }, o);
}
function holdStep(o) {
  return Object.assign({
    ui: { type: 'none' }, targets: [],
    enter() { S.hold = 0; },
    update(dt) {
      const r = heatState(this.heater, this.band[0], this.band[1], this.heater === 0);
      if (r[2]) { S.hold += dt * S.speed * this.timer.total / this.timer.real; setStatus('Reaksi berjalan ✔ waktu bertambah', 'ok'); }
      else setStatus(r[0] + ' (waktu berhenti)', r[1]);
      if (o.onTick) o.onTick(S.hold / this.timer.total);
      if (S.hold >= this.timer.total) { S.hold = this.timer.total; complete(o.doneMsg); }
    }
  }, o);
}
function methStep(o) {
  return Object.assign({
    area: 'prep', targets: ['methoxide'], marker: 'methoxide', heater: 0, band: [CFG.reactTemp - CFG.reactTol, CFG.reactTemp + CFG.reactTol],
    target() { return S.methTotal * o.portion; },
    ui: {
      type: 'slider', label: 'Metoksida', unit: 'mL', min: 0, step: .5, button: '🧪 Tuang metoksida',
      max: () => Math.ceil(S.methTotal * .9), value: () => Math.round(S.methTotal * o.portion / 2)
    },
    enter() { ST.poured = 0; },
    act(v) {
      if (S.busy || ST.done) return;
      v = Math.min(v, S.methV); if (v <= 0) return;
      ST.m0 = S.methV; ST.r0 = S.R.v; ST.a0 = S.methAdded;
      pourArc({
        from: V3(-2.8, 2.75, 1.4), to: V3(-.4, 3.5, .2), arc: 1.2, color: COL.meth, dur: 1.8, tilt: { g: G.meth, ang: -.6 },
        flow: f => {
          S.methV = ST.m0 - v * f; S.R.v = ST.r0 + v * f;
          S.R.color = lerpCol(COL.oil, COL.mix, (ST.a0 + v * f) / S.methTotal).getHex();
          renderMeth(); renderReactor();
        },
        done: () => {
          S.methAdded += v; ST.poured += v;
          const tg = this.target(), tol = CFG.methTol;
          if (ST.poured < tg - tol) toast('Baru ' + ST.poured.toFixed(1) + ' mL. Masih kurang ' + (tg - ST.poured).toFixed(1) + ' mL, tuang lagi.', 'warn', 3500);
          else if (ST.poured > tg + tol) { penalty(80, 2); toast('Kelebihan metoksida ' + (ST.poured - tg).toFixed(1) + ' mL (skor berkurang).', 'bad', 3500); complete('Metoksida dituang, lanjut'); }
          else complete('Takaran metoksida tepat: ' + ST.poured.toFixed(1) + ' mL');
        }
      });
    },
    update() {
      const r = heatState(0, this.band[0], this.band[1], true);
      setStatus('Dituang ' + (ST.poured || 0).toFixed(1) + ' / ' + this.target().toFixed(1) + ' mL | ' + r[0], r[1]);
    }
  }, o);
}
function transferStep(o) {
  return Object.assign({
    area: 'react', targets: ['reactor'], marker: 'reactor', heater: null,
    ui: { type: 'button', label: '➡️ Pindahkan ke corong pisah' },
    act() {
      if (S.busy || ST.done) return;
      const tot = S.R.v, g = Math.min(tot * .5, o.glyc * S.V);
      S.F.top = 0; S.F.bottom = 0; S.F.mix = 1; S.F.topColor = COL.cloud; S.F.botColor = COL.gly; S.F.topOp = .9;
      pourArc({
        from: V3(1.1, 3.5, 0), to: V3(5.2, 6.2, 0), arc: 2.2, color: S.R.color, dur: 2.6,
        flow: f => { S.R.v = tot * (1 - f); S.F.top = (tot - g) * f; S.F.bottom = g * f; renderReactor(); renderFunnel(); },
        done: () => complete('Campuran sudah ada di corong pisah')
      });
    }
  }, o);
}
function settleStep(o) {
  return Object.assign({
    ui: { type: 'button', label: '⏳ Diamkan' }, targets: ['funnel'], marker: 'funnel', area: 'funnel', heater: null,
    act() { if (ST.run || ST.done) return; ST.run = true; beep('click'); toast('Larutan didiamkan, fasa mulai terpisah...'); },
    update(dt) {
      if (!ST.run || ST.done) return;
      S.F.mix = Math.max(0, S.F.mix - dt * S.speed / (o.sec || CFG.settleSec));
      renderFunnel();
      setStatus('Mengendap... ' + Math.round((1 - S.F.mix) * 100) + '%', 'warn');
      if (S.F.mix <= 0) complete('Terbentuk 2 fasa: atas biodiesel, bawah ' + o.bottomName);
    }
  }, o);
}
function drainStep(o) {
  return Object.assign({
    targets: ['stopcock', 'funnel'], marker: 'stopcock', area: 'funnel', heater: null,
    ui: { type: 'button', label: '🚰 Buka keran' },
    enter() { ST.open = false; ST.lost = 0; ST.warn = false; G.sc.rotation.z = Math.PI / 2; },
    act() {
      if (S.busy || ST.done) return;
      ST.open = !ST.open; beep('click');
      const open = ST.open;
      tween(.25, e => { G.sc.rotation.z = open ? lerp(Math.PI / 2, 0, e) : lerp(0, Math.PI / 2, e); });
      setActLabel(open ? '🚰 Tutup keran' : '🚰 Buka keran');
      if (!open) {
        if (S.F.bottom > .6) toast('Fasa bawah masih ' + S.F.bottom.toFixed(0) + ' mL. Buka keran lagi!', 'warn');
        else complete(o.doneMsg() + (ST.lost > 1 ? ' (biodiesel terbuang ' + ST.lost.toFixed(0) + ' mL)' : ''));
      }
    },
    update(dt) {
      if (!ST.open || ST.done) { G.drain.visible = false; return; }
      let amt = CFG.drainRate * dt, col = S.F.botColor;
      if (S.F.bottom > .001) { const d = Math.min(S.F.bottom, amt); S.F.bottom -= d; amt -= d; addWaste(d, S.F.botColor); }
      if (amt > 0 && S.F.bottom <= .001 && S.F.top > 0) {
        const d = Math.min(S.F.top, amt); S.F.top -= d; ST.lost += d; addWaste(d, S.F.topColor);
        penalty(d * 3, d / S.V * 100 * .6); col = S.F.topColor;
        if (!ST.warn) { ST.warn = true; toast('Biodiesel ikut keluar! Tutup keran sekarang!', 'bad'); }
      }
      renderFunnel();
      G.drain.visible = true; G.drain.material.color.set(col);
      G.drain.scale.y = Math.max(.2, 2.4 - Math.max(.2, LQ.waste.surface(S.waste.v)));
      setStatus('Fasa bawah tersisa: ' + S.F.bottom.toFixed(1) + ' mL', S.F.bottom > .6 ? 'warn' : 'ok');
    }
  }, o);
}

/* ===== FASE 0: PERSIAPAN ===== */
add({
  id: 'measure', phase: 0, title: 'Ukur volume minyak',
  text: () => 'Tentukan volume minyak (V minyak), lalu tuang dari botol ke gelas ukur.',
  hint: '👉 Geser slider (disarankan 200 mL), lalu klik botol minyak atau tombol "Ukur minyak".',
  why: 'Semua takaran berikutnya dihitung dari V minyak: metoksida = 20% V minyak, air cuci = 30% V minyak.',
  area: 'prep', targets: ['oilBottle'], marker: 'oilBottle', heater: null,
  ui: { type: 'slider', label: 'Volume minyak', unit: 'mL', min: CFG.oilMin, max: () => CFG.oilMax, step: 10, value: () => CFG.oilDefault, button: '🛢️ Ukur minyak' },
  act(v) {
    if (S.busy || ST.done) return;
    S.V = v; S.methTotal = v * CFG.methRatio; S.methV = S.methTotal * 1.3; renderMeth();
    pourArc({
      from: V3(-7.1, 3.55, .6), to: V3(-5.5, 3.55, .8), arc: 1.1, color: COL.oil, dur: 2, tilt: { g: G.oil, ang: -.55 },
      flow: f => { S.oilV = 360 - v * f; S.cylV = v * f; renderOil(); renderCyl(); },
      done: () => complete('Minyak terukur: ' + v + ' mL. Total metoksida = ' + S.methTotal.toFixed(0) + ' mL')
    });
  }
});
add({
  id: 'pourOil', phase: 0, title: 'Masukkan minyak ke reaktor',
  text: () => 'Tuang minyak dari gelas ukur ke dalam reaktor biodiesel.',
  hint: '👉 Klik reaktor atau tombol "Tuang ke reaktor".',
  why: 'Reaktor adalah tempat minyak bereaksi dengan metoksida di bawah pemanasan dan pengadukan.',
  area: 'prep', targets: ['reactor'], marker: 'reactor', heater: null,
  ui: { type: 'button', label: '🫗 Tuang ke reaktor' },
  act() {
    if (S.busy || ST.done) return;
    const v = S.V;
    pourArc({
      from: V3(-5.2, 3.5, .8), to: V3(-.5, 3.5, .1), arc: 1.6, color: COL.oil, dur: 2.4, tilt: { g: G.cyl, ang: -.5 },
      flow: f => { S.cylV = v * (1 - f); S.R.v = v * f; S.R.color = COL.oil; renderCyl(); renderReactor(); },
      done: () => complete('Minyak masuk ke reaktor')
    });
  }
});
add({
  id: 'condenser', phase: 0, title: 'Pasang kondensor',
  text: () => 'Pasang kondensor di atas reaktor.',
  hint: '👉 Klik kondensor yang tergeletak di belakang reaktor.',
  why: 'Metanol mendidih di 64,7°C. Kondensor mendinginkan uapnya supaya kembali cair dan tidak hilang dari reaktor.',
  area: 'react', targets: ['condenser'], marker: 'condenser', heater: null,
  ui: { type: 'button', label: '🔧 Pasang kondensor' },
  act() {
    if (S.busy || ST.done) return;
    setBusy(true);
    const p0 = G.cond.position.clone(), p1 = V3(0, 3.0, 0);
    tween(1.8, e => {
      G.cond.position.set(lerp(p0.x, p1.x, e), lerp(p0.y, p1.y, e) + Math.sin(Math.PI * e) * 3, lerp(p0.z, p1.z, e));
      G.cond.rotation.z = lerp(Math.PI / 2, 0, e);
    }, () => { S.cond = true; complete('Kondensor terpasang, air pendingin mengalir'); });
  }
});

/* ===== FASE 1: TRANSESTERIFIKASI TAHAP 1 ===== */
const RB = [CFG.reactTemp - CFG.reactTol, CFG.reactTemp + CFG.reactTol];
add(heatStep({
  id: 'heat1', phase: 1, title: 'Panaskan sambil diaduk sampai 60°C',
  text: () => 'Nyalakan pemanas dan pengaduk, lalu naikkan suhu minyak sampai 60°C.',
  hint: '👉 Klik pemanas untuk menyalakan, lalu atur "Daya pemanas". Tips: daya sekitar 30% menjaga suhu 60°C.',
  why: '60°C cukup panas agar reaksi cepat, tetapi masih di bawah titik didih metanol (64,7°C).',
  area: 'react', marker: 'hotplate1', markerOffWhenOn: true, heater: 0, band: RB, doneMsg: 'Suhu 60°C tercapai'
}));
add(methStep({
  id: 'meth1', phase: 1, portion: CFG.firstPortion, title: 'Masukkan katalis metoksida (80%)',
  text: () => 'Tuang 80% dari total metoksida: target ' + (S.methTotal * CFG.firstPortion).toFixed(1) + ' mL (total ' + S.methTotal.toFixed(0) + ' mL). Waktu awal reaksi dihitung sejak ini.',
  hint: '👉 Atur slider, klik botol metoksida. Jaga suhu tetap 60°C. Sisa 20% disimpan untuk tahap 2.',
  why: 'Pada metode dua tahap, metanol dan katalis KOH dibagi: 80% di tahap 1 dan 20% di tahap 2, sehingga reaksi lebih sempurna.'
}));
add(holdStep({
  id: 'hold1', phase: 1, title: 'Pertahankan reaksi 60°C selama 1 jam (trans 1)',
  text: () => 'Jaga suhu 58-62°C dengan pengaduk menyala selama 1 jam (waktu simulasi dipercepat).',
  hint: '👉 Atur daya pemanas. Waktu hanya berjalan jika suhu pas dan pengaduk menyala. Di atas 64,7°C metanol mendidih!',
  why: 'Pengadukan membuat minyak dan metoksida saling bertemu. Suhu stabil menjaga laju reaksi tanpa kehilangan metanol.',
  area: 'react', heater: 0, band: RB, timer: { total: CFG.reactMinutes, real: CFG.reactRealSec, label: 'Waktu reaksi (simulasi)' },
  doneMsg: '1 jam reaksi tahap 1 selesai',
  onTick(p) { S.R.color = lerpCol(COL.mix, COL.cloud, p).getHex(); renderReactor(); }
}));
add(transferStep({
  id: 'transfer1', phase: 1, glyc: CFG.glyc1, title: 'Masukkan ke corong pisah',
  text: () => 'Pindahkan hasil reaksi dari reaktor ke dalam corong pisah.',
  hint: '👉 Klik reaktor atau tombol "Pindahkan ke corong pisah".',
  why: 'Corong pisah memisahkan dua cairan yang tidak bercampur berdasarkan massa jenisnya.'
}));
add(settleStep({
  id: 'settle1', phase: 1, bottomName: 'gliserol', title: 'Diamkan sampai terbentuk 2 fasa',
  text: () => 'Diamkan campuran sampai terbentuk 2 fasa: fasa atas biodiesel dan fasa bawah gliserol.',
  hint: '👉 Klik corong pisah atau tombol "Diamkan".',
  why: 'Biodiesel lebih ringan sehingga di atas. Gliserol lebih berat sehingga turun ke bawah.'
}));
add(drainStep({
  id: 'drain1', phase: 1, title: 'Pisahkan fasa gliserol',
  text: () => 'Buka keran untuk mengeluarkan gliserol (fasa bawah, cokelat tua). Tutup keran sebelum biodiesel ikut keluar.',
  hint: '👉 Klik keran (panah kuning) untuk membuka, lalu klik lagi tepat saat gliserol habis.',
  why: 'Gliserol adalah produk samping. Jika masih tersisa, kualitas biodiesel turun. Jika biodiesel ikut keluar, rendemen turun.',
  doneMsg: () => 'Gliserol terpisah'
}));

/* ===== FASE 2: TRANSESTERIFIKASI TAHAP 2 ===== */
add({
  id: 'return1', phase: 2, title: 'Kembalikan fasa biodiesel ke reaktor',
  text: () => 'Tahap 2 dimulai: pindahkan fasa biodiesel dari corong pisah kembali ke reaktor.',
  hint: '👉 Klik corong pisah atau tombol "Pindahkan ke reaktor".',
  why: 'Biodiesel tahap 1 masih mengandung sisa minyak yang belum bereaksi. Tahap 2 menyempurnakannya.',
  area: 'funnel', targets: ['funnel'], marker: 'funnel', heater: null,
  ui: { type: 'button', label: '⬅️ Pindahkan ke reaktor' },
  act() {
    if (S.busy || ST.done) return;
    const top = S.F.top;
    pourArc({
      from: V3(5.0, 2.6, .3), to: V3(.9, 3.5, .2), arc: 1.6, color: COL.cloud, dur: 2.4,
      flow: f => { S.F.top = top * (1 - f); S.R.v = top * f; S.R.color = COL.cloud; renderFunnel(); renderReactor(); },
      done: () => { S.temps[0] = 36; complete('Biodiesel kembali di reaktor (suhu turun)'); }
    });
  }
});
add(heatStep({
  id: 'heat2', phase: 2, title: 'Panaskan kembali sampai 60°C',
  text: () => 'Fasa biodiesel dipanaskan kembali sampai suhu 60°C sambil diaduk.',
  hint: '👉 Klik pemanas, nyalakan pengaduk, atur daya (sekitar 30% menjaga 60°C).',
  why: 'Suhu sudah turun saat dipindahkan, jadi reaksi tahap 2 perlu dipanaskan lagi ke suhu optimal.',
  area: 'react', marker: 'hotplate1', markerOffWhenOn: true, heater: 0, band: RB, doneMsg: 'Suhu 60°C tercapai'
}));
add(methStep({
  id: 'meth2', phase: 2, portion: CFG.secondPortion, title: 'Masukkan katalis metoksida (20%)',
  text: () => 'Tuang sisa metoksida 20%: target ' + (S.methTotal * CFG.secondPortion).toFixed(1) + ' mL. Hitung awal reaksi (trans 2).',
  hint: '👉 Atur slider ke sisa takaran, klik botol metoksida. Jaga suhu 60°C.',
  why: 'Metoksida segar mendorong reaksi sisa minyak menjadi biodiesel.'
}));
add(holdStep({
  id: 'hold2', phase: 2, title: 'Pertahankan reaksi 60°C selama 1 jam (trans 2)',
  text: () => 'Jaga suhu 58-62°C dengan pengaduk menyala selama 1 jam.',
  hint: '👉 Sama seperti tahap 1: suhu pas dan pengaduk menyala.',
  why: 'Reaksi tahap 2 menyempurnakan konversi minyak menjadi metil ester (biodiesel).',
  area: 'react', heater: 0, band: RB, timer: { total: CFG.reactMinutes, real: CFG.reactRealSec, label: 'Waktu reaksi (simulasi)' },
  doneMsg: '1 jam reaksi tahap 2 selesai'
}));
add(transferStep({
  id: 'transfer2', phase: 2, glyc: CFG.glyc2, title: 'Masukkan ke corong pisah',
  text: () => 'Pindahkan hasil reaksi tahap 2 ke corong pisah.',
  hint: '👉 Klik reaktor atau tombol "Pindahkan ke corong pisah".',
  why: 'Sama seperti tahap 1, kita pisahkan gliserol yang terbentuk.'
}));
add(settleStep({
  id: 'settle2', phase: 2, bottomName: 'gliserol', title: 'Diamkan sampai terbentuk 2 fasa',
  text: () => 'Diamkan sampai fasa atas biodiesel dan fasa bawah gliserol terpisah.',
  hint: '👉 Klik corong pisah atau tombol "Diamkan".',
  why: 'Perhatikan lapisan gliserol kali ini lebih tipis.'
}));
add(drainStep({
  id: 'drain2', phase: 2, title: 'Pisahkan fasa gliserol (lebih sedikit)',
  text: () => 'Buang gliserol dari fasa bawah. Jumlahnya lebih sedikit dari tahap 1.',
  hint: '👉 Buka keran, lalu tutup tepat saat gliserol habis.',
  why: 'Sebagian besar minyak sudah bereaksi di tahap 1, jadi gliserol yang terbentuk di tahap 2 lebih sedikit.',
  doneMsg: () => 'Gliserol tahap 2 terpisah'
}));

/* ===== FASE 3: PENCUCIAN ===== */
add(heatStep({
  id: 'washHeat', phase: 3, title: 'Panaskan air cuci sampai 50°C',
  text: () => 'Siapkan air cuci hangat: ' + (CFG.washRatio * CFG.washCount * S.V).toFixed(0) + ' mL (3 kali x 30% dari V minyak). Panaskan sampai 50°C.',
  hint: '👉 Klik pemanas air (kanan corong pisah). Tips: daya sekitar 20% menjaga 50°C.',
  why: 'Air hangat lebih efektif melarutkan sisa metanol, katalis, sabun, dan gliserol.',
  area: 'wash', marker: 'hotplate2', markerOffWhenOn: true, heater: 1, band: [CFG.washTemp - CFG.washTol, CFG.washTemp + CFG.washTol],
  doneMsg: 'Air cuci 50°C siap',
  enter() { S.washV = CFG.washRatio * CFG.washCount * S.V; renderWash(); }
}));
for (let c = 0; c < CFG.washCount; c++) {
  const n = c + 1;
  add({
    id: 'washPour' + n, phase: 3, title: 'Pencucian ke-' + n + ': tuang air hangat',
    text: () => 'Tuang air cuci 50°C sebanyak 30% dari volume minyak (' + (CFG.washRatio * S.V).toFixed(0) + ' mL) ke corong pisah.',
    hint: '👉 Klik gelas air cuci atau tombol "Tuang air cuci".',
    why: 'Air melarutkan pengotor yang larut air, lalu terpisah sebagai fasa bawah.',
    area: 'wash', targets: ['washBeaker'], marker: 'washBeaker', heater: null,
    ui: { type: 'button', label: '💧 Tuang air cuci' },
    act() {
      if (S.busy || ST.done) return;
      const w = CFG.washRatio * S.V, w0 = S.washV, b0 = S.F.bottom;
      S.F.botColor = COL.wash[c]; S.F.mix = 0; S.F.topColor = lerpCol(COL.cloud, COL.bio, c / 3).getHex(); S.F.topOp = .92;
      S.washCycle = n;
      pourArc({
        from: V3(8.9, 2.9, 0), to: V3(5.4, 6.3, 0), arc: 2.2, color: COL.water, dur: 2.4, tilt: { g: G.wash, ang: .5 },
        flow: f => { S.washV = w0 - w * f; S.F.bottom = b0 + w * f; renderWash(); renderFunnel(); },
        done: () => complete('Air cuci masuk corong pisah')
      });
    }
  });
  add({
    id: 'washSwirl' + n, phase: 3, title: 'Aduk perlahan (3 kali)',
    text: () => 'Goyangkan corong pisah dengan perlahan agar air dan biodiesel bersentuhan.',
    hint: '👉 Klik corong atau tombol "Aduk pelan" 3 kali, beri jeda. Jangan terlalu cepat!',
    why: 'Pengadukan perlahan mencegah emulsi (campuran keruh yang sulit dipisah).',
    area: 'funnel', targets: ['funnel'], marker: 'funnel', heater: null,
    ui: { type: 'button', label: '🌀 Aduk pelan (0/3)' },
    enter() { ST.n = 0; ST.last = 0; },
    act() {
      if (ST.done) return;
      const now = performance.now();
      if (now - ST.last < 800) { penalty(10, .3); toast('Terlalu cepat! Pelan-pelan agar tidak terbentuk emulsi.', 'warn'); ST.last = now; return; }
      ST.last = now; ST.n++; beep('click');
      setActLabel('🌀 Aduk pelan (' + ST.n + '/3)');
      tween(.7, (e, k) => { G.funnel.rotation.z = Math.sin(k * Math.PI * 2) * .12; S.F.mix = (ST.n - 1 + e) / 3; renderFunnel(); },
        () => { G.funnel.rotation.z = 0; if (ST.n >= 3) complete('Pengadukan selesai'); });
    }
  });
  add(settleStep({
    id: 'washSettle' + n, phase: 3, sec: 2.6, bottomName: 'air cucian', title: 'Diamkan sampai 2 fasa',
    text: () => 'Diamkan sampai terbentuk dua fasa antara biodiesel dan fasa air.',
    hint: '👉 Klik corong pisah atau tombol "Diamkan".',
    why: 'Air lebih berat dari biodiesel, jadi air cucian mengendap di bawah.'
  }));
  add(drainStep({
    id: 'washDrain' + n, phase: 3, title: 'Buang air cucian ke-' + n,
    text: () => 'Buang fasa air di bawah. Tutup keran sebelum biodiesel keluar. Cek pH air cucian.',
    hint: '👉 Buka keran, tutup tepat saat air habis.',
    why: 'Pencucian diulang sampai pH air cucian netral (pH 7), tanda pengotor basa sudah hilang.',
    doneMsg: () => {
      const ph = CFG.washPH[c];
      return 'pH air cucian ' + n + ': ' + ph.toFixed(1) + (ph > 7.2 ? ' (masih basa, cuci lagi)' : ' (netral!)');
    }
  }));
}

/* ===== FASE 4: PENGERINGAN VAKUM ===== */
add({
  id: 'vacPour', phase: 4, title: 'Pindahkan biodiesel ke labu vakum',
  text: () => 'Pindahkan biodiesel hasil cucian ke labu pengering.',
  hint: '👉 Klik labu vakum atau tombol "Tuang ke labu".',
  why: 'Biodiesel masih mengandung sisa air dari pencucian sehingga tampak keruh.',
  area: 'vac', targets: ['vacFlask'], marker: 'vacFlask', heater: null,
  ui: { type: 'button', label: '🫗 Tuang ke labu' },
  act() {
    if (S.busy || ST.done) return;
    const top = S.F.top;
    S.flask.color = lerpCol(COL.bio, 0xd8c88a, .45).getHex(); S.flask.op = .8;
    pourArc({
      from: V3(5.0, 2.6, .3), to: V3(13.0, 4.1, 0), arc: 2.6, color: COL.bio, dur: 3,
      flow: f => { S.F.top = top * (1 - f); S.flask.v = top * f; renderFunnel(); renderFlask(); },
      done: () => complete('Biodiesel masuk labu pengering')
    });
  }
});
add({
  id: 'vacConnect', phase: 4, title: 'Sambungkan pompa vakum',
  text: () => 'Sambungkan selang pompa vakum ke labu, lalu nyalakan pompa.',
  hint: '👉 Klik pompa vakum atau tombol "Sambung & nyalakan".',
  why: 'Vakum menurunkan tekanan sehingga air dan sisa metanol menguap lebih mudah.',
  area: 'vac', targets: ['pump'], marker: 'pump', heater: null,
  ui: { type: 'button', label: '🔌 Sambung & nyalakan pompa' },
  act() {
    if (S.busy || ST.done) return;
    setBusy(true);
    tween(1.8, e => { setHose(e); drawGauge(76 * e); }, () => { S.pump = true; complete('Vakum terpasang (-76 cmHg)'); });
  }
});
add(holdStep({
  id: 'vacHeat', phase: 4, title: 'Panaskan 100°C selama 30 menit',
  text: () => 'Panaskan biodiesel pada 100°C dan jaga selama 30 menit sampai jernih.',
  hint: '👉 Klik pemanas labu. Tips: daya sekitar 65% menjaga 100°C. Waktu jalan hanya saat suhu 98-102°C.',
  why: 'Pemanasan vakum menguapkan sisa air dan metanol sampai biodiesel menjadi jernih.',
  area: 'vac', marker: 'hotplate3', markerOffWhenOn: true, heater: 2,
  band: [CFG.vacTemp - CFG.vacTol, CFG.vacTemp + CFG.vacTol],
  timer: { total: CFG.vacMinutes, real: CFG.vacRealSec, label: 'Waktu pengeringan (simulasi)' },
  doneMsg: 'Biodiesel jernih!',
  onTick(p) { S.flask.color = lerpCol(lerpCol(COL.bio, 0xd8c88a, .45), COL.bio, p).getHex(); S.flask.op = .8 + .17 * p; renderFlask(); }
}));

/* ===== bagian 4: UI, alur langkah, loop utama ===== */
"use strict";
function setActLabel(t) { const b = $('btnAct'); if (b) b.textContent = t; }
const fmtTime = m => Math.floor(m) + ':' + String(Math.floor((m % 1) * 60)).padStart(2, '0');
const phaseEls = [];
PHN.forEach(n => { const li = document.createElement('li'); li.textContent = n; $('phaseList').appendChild(li); phaseEls.push(li); });

function syncControls() {
  const st = STEPS[S.i];
  $('power').value = S.power; $('powerVal').textContent = Math.round(S.power) + '%';
  const b = $('btnStir');
  b.textContent = '🌀 Pengaduk: ' + (S.stir ? 'NYALA' : 'MATI');
  b.classList.toggle('on', S.stir);
  b.disabled = !(st && st.heater === 0);
}
function toggleHeater() {
  const st = STEPS[S.i];
  if (!st || st.heater == null) return;
  if (S.power > 0) S.power = 0;
  else { S.power = [40, 30, 70][st.heater]; if (st.heater === 0) S.stir = true; }
  beep('click'); syncControls();
}

function buildAction(st) {
  const a = $('action'); a.innerHTML = '';
  const ui = st.ui || { type: 'none' };
  if (ui.type === 'none') return;
  if (ui.type === 'slider') {
    const mn = typeof ui.min === 'function' ? ui.min() : ui.min, mx = typeof ui.max === 'function' ? ui.max() : ui.max;
    const val = ui.value(); S.sliderVal = val;
    a.innerHTML = '<div class="row"><span>' + ui.label + '</span><input type="range" id="sl" min="' + mn + '" max="' + mx + '" step="' + ui.step + '" value="' + val + '"><output id="slv">' + val + ' ' + ui.unit + '</output></div><button id="btnAct" class="primary">' + ui.button + '</button>';
    $('sl').oninput = e => { S.sliderVal = parseFloat(e.target.value); $('slv').textContent = S.sliderVal + ' ' + ui.unit; };
  } else {
    a.innerHTML = '<button id="btnAct" class="primary">' + ui.label + '</button>';
  }
  $('btnAct').onclick = () => { if (!S.busy && !ST.done && st.act) st.act(S.sliderVal); };
  $('btnAct').disabled = S.busy;
}

function goStep(n) {
  if (n >= STEPS.length) { finishGame(); return; }
  S.i = n; ST = {}; S.okT = 0; lastStatus = '';
  const st = STEPS[n];
  if (st.heater == null) { S.power = 0; S.stir = false; }
  else { S.lastHk = st.heater; if (st.heater !== 0) S.stir = false; }
  setBusy(false);
  if (st.enter) st.enter();
  $('stepNo').textContent = 'Langkah ' + (n + 1) + '/' + STEPS.length;
  $('phaseName').textContent = PHN[st.phase];
  $('stepTitle').textContent = st.title;
  $('stepText').textContent = st.text();
  $('stepHint').textContent = st.hint;
  $('whyText').textContent = st.why;
  $('why').open = false;
  phaseEls.forEach((li, i) => { li.className = i < st.phase ? 'done' : i === st.phase ? 'cur' : ''; });
  $('pfill').style.width = (n / STEPS.length * 100) + '%';
  buildAction(st);
  $('gauges').classList.toggle('off', st.heater == null);
  $('timerBox').style.display = st.timer ? 'block' : 'none';
  if (st.timer) $('timeLabel').textContent = st.timer.label;
  $('tempBand').style.display = st.band ? 'block' : 'none';
  if (st.band) {
    $('tempBand').style.left = ((st.band[0] - 20) / 110 * 100) + '%';
    $('tempBand').style.width = ((st.band[1] - st.band[0]) / 110 * 100) + '%';
    $('tempTarget').textContent = 'Target ' + Math.round((st.band[0] + st.band[1]) / 2) + '°C';
  } else $('tempTarget').textContent = '';
  setStatus(st.heater == null ? 'Ikuti petunjuk di bawah' : 'Atur pemanas', '');
  syncControls();
  setMarker(st.marker);
  if (st.area) goArea(st.area);
}

function onObjectClick(data) {
  if (!S.started || S.ended) return;
  const st = STEPS[S.i]; if (!st) return;
  const id = data.id;
  if (st.heater != null && id === 'hotplate' + (st.heater + 1)) { toggleHeater(); return; }
  if (S.busy || ST.done) return;
  if (st.targets && st.targets.includes(id)) { if (st.act) st.act(S.sliderVal); }
  else toast('ℹ️ ' + data.name + ': ' + data.info, '', 3600);
}

function finishGame() {
  S.ended = true; setMarker(null); goArea('over');
  const yld = clamp(96 - S.loss, 40, 96);
  S.finalVol = S.V * yld / 100;
  const stars = (S.score >= 900 && yld >= 90) ? 3 : (S.score >= 650 && yld >= 80) ? 2 : 1;
  $('stars').textContent = '⭐'.repeat(stars) + '☆'.repeat(3 - stars);
  $('rScore').textContent = Math.round(S.score);
  $('rYield').textContent = yld.toFixed(1) + '%';
  $('rVol').textContent = S.finalVol.toFixed(0) + ' mL';
  $('rMsg').textContent = ['Hasil sudah jadi, tetapi masih banyak kesalahan. Coba lagi dengan suhu dan takaran lebih teliti!',
    'Bagus! Biodiesel berhasil dibuat, sedikit lagi sempurna.', 'Luar biasa! Prosedur dijalankan nyaris sempurna.'][stars - 1];
  beep('done');
  setTimeout(() => $('result').classList.add('show'), 900);
}

/* ---- update per frame ---- */
let hudT = 0, dispT = 0, boilWarn = 0, clockT = 0;
function update(dt, time) {
  updateTweens(dt);
  const st = STEPS[S.i];
  for (let h = 0; h < 3; h++) {
    const p = (st && st.heater === h) ? S.power : 0;
    if (p > 0) {
      const teq = CFG.ambient + p * CFG.heatGain, k = (h === 0 && !S.stir) ? .11 : .22;
      S.temps[h] += (teq - S.temps[h]) * k * dt;
    } else S.temps[h] += (CFG.ambient - S.temps[h]) * .03 * dt;
  }
  if (st && st.heater === 0 && S.methAdded > 0 && S.R.v > 0 && S.temps[0] > CFG.methanolBoil) {
    penalty(25 * dt, 2 * dt);
    boilWarn -= dt;
    if (boilWarn <= 0) { toast('Metanol mendidih (>64,7°C)! Turunkan daya, rendemen berkurang.', 'bad'); boilWarn = 3; }
  }
  if (S.started && st && st.update && !ST.done) st.update(dt);

  // visual
  if (S.stir && st && st.heater === 0 && S.R.v > 0) G.stir.rotation.y += dt * 14;
  HP.forEach((h, i) => {
    const pw = (st && st.heater === i) ? S.power : 0;
    h.discMat.emissive.setRGB(pw / 100 * .9, pw / 100 * .2, 0);
    h.knobG.rotation.z = -pw / 100 * 4.5;
  });
  G.thermo.scale.y = .4 + clamp((S.temps[0] - 20) / 110, 0, 1) * 2.4;
  const on0 = st && st.heater === 0 && S.power > 0 && S.temps[0] > 40 && S.R.v > 5;
  BUB.reactor.update(dt, on0, .3, LQ.reactor.surface(S.R.v) - .05, S.stir ? 1.6 : .8);
  BUB.flask.update(dt, S.pump && S.temps[2] > 80 && S.flask.v > 5, .3, LQ.flask.surface(S.flask.v) - .05, 1.2);
  BUB.wash.update(dt, st && st.heater === 1 && S.power > 0 && S.temps[1] > 40 && S.washV > 5, .3, LQ.wash.surface(S.washV) - .05, .6);
  if (S.cond) G.jacket.material.opacity = .25 + Math.sin(time * 5) * .08;
  G.pump.position.y = S.pump ? Math.sin(time * 45) * .012 : 0;
  updateMarker(time);
  if (markerId && st && st.markerOffWhenOn) marker.visible = S.power <= 0;
  else if (markerId) marker.visible = !S.busy && !ST.done;

  // kamera
  if (camGoal.on) {
    const a = 1 - Math.exp(-3 * dt);
    controls.target.lerp(camGoal.t, a); camera.position.lerp(camGoal.p, a);
    if (camera.position.distanceTo(camGoal.p) < .05) camGoal.on = false;
  }

  dispT += dt;
  if (dispT > .1) {
    dispT = 0;
    HP.forEach((h, i) => drawDisp(h, S.temps[i], (st && st.heater === i) ? S.power : 0));
  }
  hudT += dt;
  if (hudT > .1) { hudT = 0; updateHUD(st); }
}
function updateHUD(st) {
  const h = (st && st.heater != null) ? st.heater : S.lastHk, t = S.temps[h];
  $('gTitle').textContent = ['Pemanas 1 - Reaktor', 'Pemanas 2 - Air cuci', 'Pemanas 3 - Labu vakum'][h];
  $('tempVal').textContent = t.toFixed(1) + '°C';
  $('tempVal').classList.toggle('hot', h === 0 && S.methAdded > 0 && t > CFG.methanolBoil);
  $('tempFill').style.width = clamp((t - 20) / 110, 0, 1) * 100 + '%';
  if (st && st.timer) {
    $('timeVal').textContent = fmtTime(S.hold) + ' / ' + fmtTime(st.timer.total) + ' menit';
    $('timeFill').style.width = clamp(S.hold / st.timer.total, 0, 1) * 100 + '%';
  }
  $('score').textContent = Math.round(S.score);
  $('yield').textContent = clamp(96 - S.loss, 40, 96).toFixed(0) + '%';
}

/* ---- input ---- */
$('power').addEventListener('input', e => { S.power = parseFloat(e.target.value); $('powerVal').textContent = Math.round(S.power) + '%'; });
$('btnStir').addEventListener('click', () => { S.stir = !S.stir; beep('click'); syncControls(); });
$('btnSpeed').addEventListener('click', () => { S.speed = S.speed === 1 ? 3 : 1; $('btnSpeed').textContent = '⏩ ×' + S.speed; });
$('btnCam').addEventListener('click', () => { const st = STEPS[S.i]; goArea(st && st.area ? st.area : 'over'); });
$('btnSound').addEventListener('click', () => { soundOn = !soundOn; $('btnSound').textContent = soundOn ? '🔊' : '🔇'; });
$('btnHelp').addEventListener('click', () => $('intro').classList.add('show'));
$('btnAgain').addEventListener('click', () => location.reload());
$('btnStart').addEventListener('click', () => {
  $('intro').classList.remove('show'); beep('click');
  if (!S.started) { S.started = true; controls.autoRotate = false; goStep(0); }
});
let down = null;
renderer.domElement.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
renderer.domElement.addEventListener('pointerup', e => {
  if (!down) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), dur = performance.now() - down.t;
  down = null;
  if (moved < 6 && dur < 600) { const d = pick(e); if (d) onObjectClick(d); }
});
renderer.domElement.addEventListener('pointermove', e => {
  if (e.pointerType !== 'mouse' || e.buttons) { $('tip').classList.remove('show'); return; }
  const d = pick(e), tip = $('tip');
  if (d) { tip.textContent = d.name; tip.style.left = e.clientX + 'px'; tip.style.top = e.clientY + 'px'; tip.classList.add('show'); renderer.domElement.style.cursor = 'pointer'; }
  else { tip.classList.remove('show'); renderer.domElement.style.cursor = 'default'; }
});

/* ---- mulai ---- */
renderOil(); renderCyl(); renderMeth(); renderReactor(); renderFunnel(); renderWaste(); renderWash(); renderFlask();
HP.forEach((h, i) => drawDisp(h, CFG.ambient, 0));
const clock = new T.Clock();
function loop() {
  const dt = Math.min(clock.getDelta(), .05);
  update(dt, clock.elapsedTime);
  controls.update();
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}
$('loading').classList.add('hide');
loop();
window.__bio = { S, STEPS, CFG, goStep, get ST() { return ST; } };