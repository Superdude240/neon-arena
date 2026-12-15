import * as THREE from 'three';
const $ = id => document.getElementById(id), socket = io();
const hex = c => '#' + (c ?? 0xffffff).toString(16).padStart(6, '0');

/* ---------- procedural audio (no files) ---------- */
let AC, master, muted = false;
function initAudio() { if (AC) return; AC = new (window.AudioContext || window.webkitAudioContext)(); master = AC.createGain(); master.gain.value = .4; master.connect(AC.destination); }
function tone(f, d, type = 'square', v = .2, f2 = f, delay = 0) {
  if (!AC) return;
  const t = AC.currentTime + delay, o = AC.createOscillator(), g = AC.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t + d);
  g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(.001, t + d);
  o.connect(g); g.connect(master); o.start(t); o.stop(t + d);
}
const SFX = {
  shoot: (v = .12) => tone(900, .1, 'square', v, 200), hit: () => tone(240, .15, 'sawtooth', .25, 60),
  kill: () => [500, 700, 1000].forEach((f, i) => tone(f, .14, 'triangle', .25, f, i * .07)),
  pick: () => tone(500, .25, 'sine', .3, 1400), dash: () => tone(300, .2, 'sine', .2, 900),
  die: () => tone(400, .6, 'sawtooth', .25, 40), spawn: () => tone(200, .3, 'sine', .2, 800),
};
function toggleMute() { muted = !muted; if (master) master.gain.value = muted ? 0 : .4; $('mute').textContent = muted ? '🔇' : '🔊'; }

/* ---------- menu ---------- */
const nm = () => $('name').value.trim();
$('create').onclick = () => { initAudio(); socket.emit('create', { name: nm() }); };
$('join').onclick = () => { initAudio(); socket.emit('join', { name: nm(), code: $('code').value }); };
$('mute').onclick = toggleMute;
socket.on('err', m => { $('err').textContent = m; });
socket.on('disconnect', () => { $('msg').textContent = 'Disconnected. Reload to rejoin.'; });

/* ---------- three.js setup ---------- */
const canvas = $('c'), scene = new THREE.Scene();
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setSize(innerWidth, innerHeight); renderer.shadowMap.enabled = true;
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, .1, 200);
scene.background = new THREE.Color(0x07051a);
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });
const mats = {}, mat = c => (mats[c] ??= new THREE.MeshBasicMaterial({ color: c }));

/* ---------- state ---------- */
let myId, cfg, map, roster = {}, snaps = [], pending = [], seq = 0, offset = 0, alive = false, wasAlive = false, inited = false, code = '';
let yaw = 0, pitch = .4, firing = false, fireT = 0, pickMeshes = [];
const me = { x: 0, y: 0, z: 0, vy: 0, dh: 0, dc: 0 }, vis = new THREE.Vector3(), keys = {};
const avatars = new Map(), bul = new Map(), parts = [], pops = [];

function buildWorld(m) {
  scene.fog = new THREE.Fog(0x07051a, 40, 110);
  scene.add(new THREE.HemisphereLight(0x7788ff, 0x120024, .9));
  const sun = new THREE.DirectionalLight(0xffffff, 1.2); sun.position.set(20, 40, 10); sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, near: 1, far: 100 }); scene.add(sun);
  const p1 = new THREE.PointLight(0xff2d95, 400, 60); p1.position.set(-22, 8, -22); const p2 = new THREE.PointLight(0x00e5ff, 400, 60); p2.position.set(22, 8, 22); scene.add(p1, p2);
  const H = m.half;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(H * 2, H * 2), new THREE.MeshStandardMaterial({ color: 0x0b0a1e, roughness: .8, metalness: .3 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
  const grid = new THREE.GridHelper(H * 2, H, 0x00e5ff, 0x2a1060); grid.position.y = .02; scene.add(grid);
  [[0, -H, H * 2, .4], [0, H, H * 2, .4], [-H, 0, .4, H * 2], [H, 0, .4, H * 2]].forEach(([x, z, w, d]) => {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(w, 1.2, d), new THREE.MeshStandardMaterial({ color: 0x1a0a30, emissive: 0xff2d95, emissiveIntensity: .8 }));
    wall.position.set(x, .6, z); scene.add(wall);
  });
  m.pillars.forEach(([x, z, r], k) => {
    const c = k % 2 ? 0x00e5ff : 0xff2d95;
    const p = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 5, 24), new THREE.MeshStandardMaterial({ color: 0x14122e, roughness: .5, metalness: .5, emissive: c, emissiveIntensity: .08 }));
    p.position.set(x, 2.5, z); p.castShadow = p.receiveShadow = true; scene.add(p);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r + .05, .08, 8, 32), mat(c)); ring.rotation.x = Math.PI / 2; ring.position.set(x, 4.8, z);
    const ring2 = ring.clone(); ring2.position.y = .3; scene.add(ring, ring2);
  });
  pickMeshes = m.pickups.map(([x, z]) => {
    const p = new THREE.Mesh(new THREE.OctahedronGeometry(.5), new THREE.MeshBasicMaterial({ color: 0x44ff88, wireframe: true }));
    p.position.set(x, 1.2, z); scene.add(p); return p;
  });
}

function drawPlate(a, hp) {
  a.hp = hp; const c = a.cv.getContext('2d'); c.clearRect(0, 0, 256, 64);
  c.font = 'bold 26px sans-serif'; c.textAlign = 'center'; c.fillStyle = '#fff'; c.shadowColor = a.css; c.shadowBlur = 8; c.fillText(a.name, 128, 28);
  c.shadowBlur = 0; c.fillStyle = '#0008'; c.fillRect(48, 40, 160, 10); c.fillStyle = a.css; c.fillRect(48, 40, 1.6 * hp, 10); a.tex.needsUpdate = true;
}
function makeAvatar(id) {
  const r = roster[id], col = new THREE.Color(r.color), g = new THREE.Group();
  const bm = new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: .5, roughness: .4 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(.45, .9, 4, 12), bm); body.position.y = .9; body.castShadow = true;
  const visor = new THREE.Mesh(new THREE.BoxGeometry(.5, .18, .3), mat(0xffffff)); visor.position.set(0, 1.25, -.38);
  const gun = new THREE.Mesh(new THREE.BoxGeometry(.15, .15, .7), new THREE.MeshStandardMaterial({ color: 0x222233 })); gun.position.set(.4, .9, -.5);
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64; const tex = new THREE.CanvasTexture(cv);
  const plate = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false })); plate.scale.set(2.4, .6, 1); plate.position.y = 2.6; plate.renderOrder = 10;
  g.add(body, visor, gun, plate); scene.add(g);
  const a = { g, cv, tex, plate, mat: bm, col: r.color, css: hex(r.color), name: r.name, hp: -1, flash: 0 };
  plate.visible = id !== myId; drawPlate(a, 100); avatars.set(id, a); return a;
}

/* ---------- networking ---------- */
socket.on('joined', d => { myId = d.id; cfg = d.cfg; map = d.map; code = d.code; buildWorld(map); document.body.classList.add('in'); $('room').textContent = 'ROOM ' + code; });
socket.on('roster', list => {
  roster = Object.fromEntries(list.map(p => [p.id, p]));
  for (const [id, a] of avatars) if (!roster[id]) { scene.remove(a.g); avatars.delete(id); }
  if (myId) for (const id in roster) if (!avatars.has(id)) makeAvatar(id);
});
socket.on('s', s => {
  if (!myId) return;
  const off = s.t - Date.now(); offset = snaps.length ? offset * .9 + off * .1 : off;
  s.pm = Object.fromEntries(s.p.map(p => [p.id, p])); s.bm = Object.fromEntries(s.b.map(b => [b.id, b]));
  snaps.push(s); if (snaps.length > 30) snaps.shift();
  const m = s.pm[myId]; if (!m) return;
  alive = !!m.al; Object.assign(me, { x: m.x, y: m.y, z: m.z, vy: m.vy, dh: m.dh, dc: m.dc });
  if (alive) { pending = pending.filter(i => i.seq > m.a); for (const i of pending) step(me, i); } else pending = [];
  if (!inited) { vis.set(me.x, me.y, me.z); inited = true; }
  if (alive && !wasAlive && inited) SFX.spawn(); wasAlive = alive;
  hud(s, m);
});
socket.on('hit', e => {
  const pos = new THREE.Vector3(e.x, e.y, e.z), a = avatars.get(e.id);
  burst(pos, 0xffffff, 10, 5); popup(pos.setY(e.y + 1), '-' + e.dmg, e.id === myId ? '#ff4466' : '#ffee55'); SFX.hit(); if (a) a.flash = .15;
});
socket.on('kill', e => {
  const a = avatars.get(e.v); feed(`${roster[e.k]?.name ?? '?'} ▸ ${roster[e.v]?.name ?? '?'}`);
  if (a) burst(a.g.position.clone().setY(1), a.col, 30, 9);
  if (e.v === myId) SFX.die(); else if (e.k === myId && a) { SFX.kill(); popup(a.g.position.clone().setY(2.9), '+1 KILL', '#44ffaa'); }
});
socket.on('pick', e => { if (e.id === myId) { SFX.pick(); popup(new THREE.Vector3(e.x, 2, e.z), '+40 HP', '#77ff99'); } });

function feed(t) { const d = document.createElement('div'); d.textContent = t; $('feed').appendChild(d); setTimeout(() => d.remove(), 4500); }
function hud(s, m) {
  $('hpf').style.width = m.hp + '%'; $('hpt').textContent = m.hp;
  const t = s.tl;
  $('time').textContent = s.ph === 'play' ? `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}` : s.ph === 'wait' ? 'WAITING' : 'ROUND OVER';
  const rows = [...s.p].sort((a, b) => b.k - a.k || a.d - b.d)
    .map(p => `<div style="color:${hex(roster[p.id]?.color)}"><span>${roster[p.id]?.name ?? '?'}</span><b>${p.k} / ${p.d}</b></div>`).join('');
  $('sb').innerHTML = rows;
  const b = $('board'); b.style.display = s.ph === 'end' ? 'block' : 'none';
  if (s.ph === 'end') b.innerHTML = `<h2>ROUND OVER</h2>${rows}<div style="justify-content:center;margin-top:10px;color:#b9a8ff">Next round in ${t}s</div>`;
  $('msg').textContent = !alive ? `Respawning in ${m.rs}…` : s.ph === 'wait' ? `Waiting for a second pilot. Share code ${code}` : '';
}

/* ---------- movement (mirror of server step) ---------- */
function step(p, i) {
  const c = cfg; let dx = i.dx, dz = i.dz; const l = Math.hypot(dx, dz);
  if (l > 1) { dx /= l; dz /= l; }
  p.dc = Math.max(0, p.dc - c.DT); p.dh = Math.max(0, p.dh - c.DT);
  if (i.dash && p.dc <= 0) { p.dh = c.DASH_T; p.dc = c.DASH_CD; }
  let sp = c.SPEED;
  if (p.dh > 0) { sp = c.DASH_SPEED; if (l < .1) { dx = -Math.sin(i.yaw); dz = -Math.cos(i.yaw); } }
  p.x += dx * sp * c.DT; p.z += dz * sp * c.DT;
  if (i.jump && p.y <= 0) p.vy = c.JUMP;
  p.vy -= c.GRAV * c.DT; p.y += p.vy * c.DT;
  if (p.y < 0) { p.y = 0; p.vy = 0; }
  for (const [px, pz, pr] of map.pillars) {
    const ex = p.x - px, ez = p.z - pz, d = Math.hypot(ex, ez), mm = pr + c.R;
    if (d < mm && d > 0) { p.x = px + ex / d * mm; p.z = pz + ez / d * mm; }
  }
  const b = c.HALF - c.R; p.x = Math.max(-b, Math.min(b, p.x)); p.z = Math.max(-b, Math.min(b, p.z));
}
function tickInput() {
  const f = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0), s = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0), sy = Math.sin(yaw), cy = Math.cos(yaw);
  const i = { seq: ++seq, dx: -sy * f + cy * s, dz: -cy * f - sy * s, yaw, jump: !!keys.Space, dash: !!(keys.ShiftLeft || keys.ShiftRight), fire: firing && !!document.pointerLockElement };
  if (alive) { const dh = me.dh; step(me, i); if (me.dh > dh) SFX.dash(); pending.push(i); if (pending.length > 120) pending.shift(); }
  socket.emit('in', i);
}

/* ---------- input ---------- */
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'KeyM') toggleMute(); keys[e.code] = true; if (e.code === 'Space') e.preventDefault();
});
addEventListener('keyup', e => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; firing = false; });
canvas.addEventListener('click', () => { if (myId && !document.pointerLockElement) canvas.requestPointerLock(); });
canvas.addEventListener('contextmenu', e => e.preventDefault());
addEventListener('mousedown', e => { if (e.button === 0 && document.pointerLockElement) firing = true; });
addEventListener('mouseup', () => { firing = false; });
addEventListener('mousemove', e => {
  if (!document.pointerLockElement) return;
  yaw -= e.movementX * .0025; pitch = Math.max(.05, Math.min(1.1, pitch - e.movementY * .0025));
});

/* ---------- effects ---------- */
const pgeo = new THREE.BoxGeometry(.15, .15, .15), bgeo = new THREE.SphereGeometry(.16, 8, 8);
function burst(pos, color, n, speed) {
  for (let i = 0; i < n; i++) {
    const m = new THREE.Mesh(pgeo, mat(color)); m.position.copy(pos); scene.add(m);
    parts.push({ m, l: .6, v: new THREE.Vector3(Math.random() - .5, Math.random() * .8 + .2, Math.random() - .5).multiplyScalar(speed * (.4 + Math.random()) * 2) });
  }
}
function popup(pos, text, color) {
  const el = document.createElement('div'); el.className = 'pop'; el.textContent = text; el.style.color = color;
  document.body.appendChild(el); pops.push({ el, p: pos.clone(), t: 0 });
}

/* ---------- render loop ---------- */
function frame() {
  if (!snaps.length) return null;
  const rt = Date.now() + offset - 100; let a = snaps[0], b = a;
  for (let i = snaps.length - 1; i >= 0; i--) if (snaps[i].t <= rt) { a = snaps[i]; b = snaps[i + 1] || a; break; }
  return { a, b, t: b === a ? 0 : Math.max(0, Math.min(1, (rt - a.t) / (b.t - a.t))) };
}
function update(dt) {
  fireT -= dt; if (alive && firing && document.pointerLockElement && fireT <= 0) { fireT = .22; SFX.shoot(.2); }
  if (Math.hypot(vis.x - me.x, vis.z - me.z) > 3) vis.set(me.x, me.y, me.z);
  const k = 1 - Math.exp(-30 * dt); vis.x += (me.x - vis.x) * k; vis.y += (me.y - vis.y) * k; vis.z += (me.z - vis.z) * k;
  const mine = avatars.get(myId) || (roster[myId] && makeAvatar(myId));
  if (mine) { mine.g.position.copy(vis); mine.g.rotation.y = yaw; mine.g.visible = alive; }

  const F = frame();
  if (F) {
    const { a, b, t } = F;
    for (const pb of b.p) {
      if (pb.id === myId) continue;
      const av = avatars.get(pb.id) || (roster[pb.id] && makeAvatar(pb.id)); if (!av) continue;
      const pa = a.pm[pb.id] || pb, L = key => pa[key] + (pb[key] - pa[key]) * t;
      av.g.position.set(L('x'), L('y'), L('z'));
      av.g.rotation.y = pa.yw + Math.atan2(Math.sin(pb.yw - pa.yw), Math.cos(pb.yw - pa.yw)) * t;
      av.g.visible = !!pb.al; if (av.hp !== pb.hp) drawPlate(av, pb.hp);
    }
    const seen = new Set();
    for (const bb of b.b) {
      seen.add(bb.id); const ba = a.bm[bb.id] || bb; let m = bul.get(bb.id);
      if (!m) {
        m = new THREE.Mesh(bgeo, mat(roster[bb.o]?.color ?? 0xffffff)); scene.add(m); bul.set(bb.id, m);
        if (bb.o !== myId && Math.hypot(bb.x - vis.x, bb.z - vis.z) < 30) SFX.shoot(.07);
      }
      m.position.set(ba.x + (bb.x - ba.x) * t, ba.y + (bb.y - ba.y) * t, ba.z + (bb.z - ba.z) * t);
    }
    for (const [id, m] of bul) if (!seen.has(id)) { scene.remove(m); bul.delete(id); }
    pickMeshes.forEach((p, i) => { p.visible = !!b.u[i]; p.rotation.y += dt * 2; });
  }
  for (const av of avatars.values()) {
    av.flash = Math.max(0, av.flash - dt); av.mat.emissive.setHex(av.flash > 0 ? 0xffffff : av.col); av.mat.emissiveIntensity = av.flash > 0 ? 1.5 : .5;
  }
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]; p.l -= dt; p.v.y -= 15 * dt; p.m.position.addScaledVector(p.v, dt); p.m.scale.setScalar(Math.max(.01, p.l / .6));
    if (p.l <= 0) { scene.remove(p.m); parts.splice(i, 1); }
  }
  for (let i = pops.length - 1; i >= 0; i--) {
    const p = pops[i]; p.t += dt; p.p.y += dt * 1.5; const v = p.p.clone().project(camera);
    p.el.style.transform = `translate(${(v.x * .5 + .5) * innerWidth}px,${(-v.y * .5 + .5) * innerHeight}px) translate(-50%,-50%)`;
    p.el.style.opacity = v.z > 1 ? 0 : 1 - p.t; if (p.t >= 1) { p.el.remove(); pops.splice(i, 1); }
  }
  const cp = Math.cos(pitch) * 7;
  camera.position.set(vis.x + Math.sin(yaw) * cp, vis.y + 1.6 + Math.sin(pitch) * 7, vis.z + Math.cos(yaw) * cp);
  camera.lookAt(vis.x - Math.sin(yaw) * 12, vis.y + 1.2, vis.z - Math.cos(yaw) * 12);
}

let last = performance.now(), acc = 0;
(function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(.1, (now - last) / 1000); last = now;
  if (myId && cfg && inited) { acc += dt; while (acc >= cfg.DT) { acc -= cfg.DT; tickInput(); } update(dt); }
  renderer.render(scene, camera);
})(last);
