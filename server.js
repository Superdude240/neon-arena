import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { Server } from 'socket.io';

const app = express();
app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), 'public')));
const server = http.createServer(app);
const io = new Server(server);

const TICK = 30, DT = 1 / TICK, ROUND = 180, END = 10, RESPAWN = 3, MAXP = 8;
const CFG = { DT, SPEED: 9, DASH_SPEED: 26, DASH_T: .16, DASH_CD: 1.5, JUMP: 9, GRAV: 26, R: .6, HALF: 30, MAX_HP: 100 };
const MAP = {
  half: CFG.HALF,
  pillars: [[0, 0, 2.5], [12, 12, 2], [-12, 12, 2], [12, -12, 2], [-12, -12, 2], [20, 0, 1.5], [-20, 0, 1.5], [0, 20, 1.5], [0, -20, 1.5]],
  pickups: [[7, 0], [-7, 0], [0, 7], [0, -7]],
};
const SPAWNS = Array.from({ length: 8 }, (_, i) => { const a = (i + .5) * Math.PI / 4; return [Math.cos(a) * 25, Math.sin(a) * 25]; });
const COLORS = [0x00e5ff, 0xff2d95, 0x9dff00, 0xffb000, 0xa56bff, 0xff5a36, 0x2d7bff, 0xffffff];
const rooms = new Map();
const rnd = n => Math.round(n * 1000) / 1000;

function makeCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; let c;
  do { c = ''; for (let i = 0; i < 4; i++) c += A[Math.random() * A.length | 0]; } while (rooms.has(c));
  return c;
}
function newRoom() {
  const r = { code: makeCode(), players: new Map(), bullets: [], bid: 0, pk: MAP.pickups.map(() => 0), ph: 'wait', pe: 0 };
  rooms.set(r.code, r); return r;
}
function roster(r) {
  io.to(r.code).emit('roster', [...r.players.values()].map(p => ({ id: p.id, name: p.name, color: p.color })));
}
function spawn(r, p) {
  let best = SPAWNS[0], bd = -1;
  for (const s of SPAWNS) {
    let m = 1e9;
    for (const o of r.players.values()) if (o !== p && o.al) m = Math.min(m, Math.hypot(o.x - s[0], o.z - s[1]));
    m += Math.random() * 5; if (m > bd) { bd = m; best = s; }
  }
  Object.assign(p, { x: best[0], z: best[1], y: 0, vy: 0, hp: CFG.MAX_HP, al: true, dh: 0, dc: 0, fc: 0, fire: false });
}
function startRound(r, now) {
  r.ph = 'play'; r.pe = now + ROUND * 1000; r.bullets = []; r.pk = r.pk.map(() => 0);
  for (const p of r.players.values()) { p.k = p.d = 0; spawn(r, p); }
}

// Movement step: identical copy lives in client.js for prediction.
function step(p, i) {
  const c = CFG; let dx = i.dx, dz = i.dz; const l = Math.hypot(dx, dz);
  if (l > 1) { dx /= l; dz /= l; }
  p.dc = Math.max(0, p.dc - c.DT); p.dh = Math.max(0, p.dh - c.DT);
  if (i.dash && p.dc <= 0) { p.dh = c.DASH_T; p.dc = c.DASH_CD; }
  let sp = c.SPEED;
  if (p.dh > 0) { sp = c.DASH_SPEED; if (l < .1) { dx = -Math.sin(i.yaw); dz = -Math.cos(i.yaw); } }
  p.x += dx * sp * c.DT; p.z += dz * sp * c.DT;
  if (i.jump && p.y <= 0) p.vy = c.JUMP;
  p.vy -= c.GRAV * c.DT; p.y += p.vy * c.DT;
  if (p.y < 0) { p.y = 0; p.vy = 0; }
  p.yaw = i.yaw;
  for (const [px, pz, pr] of MAP.pillars) {
    const ex = p.x - px, ez = p.z - pz, d = Math.hypot(ex, ez), m = pr + c.R;
    if (d < m && d > 0) { p.x = px + ex / d * m; p.z = pz + ez / d * m; }
  }
  const b = c.HALF - c.R;
  p.x = Math.max(-b, Math.min(b, p.x)); p.z = Math.max(-b, Math.min(b, p.z));
}

function hit(r, v, b) {
  v.hp -= 25;
  io.to(r.code).emit('hit', { id: v.id, x: rnd(b.x), y: rnd(b.y), z: rnd(b.z), dmg: 25 });
  if (v.hp <= 0) {
    v.hp = 0; v.al = false; v.d++; v.fire = false; v.rt = Date.now() + RESPAWN * 1000;
    const k = r.players.get(b.o); if (k) k.k++;
    io.to(r.code).emit('kill', { v: v.id, k: b.o });
  }
}

function tick(r, now) {
  const P = [...r.players.values()];
  if (r.ph === 'wait' && P.length >= 2) startRound(r, now);
  else if (r.ph === 'play' && now >= r.pe) { r.ph = 'end'; r.pe = now + END * 1000; r.bullets = []; }
  else if (r.ph === 'end' && now >= r.pe) { if (P.length >= 2) startRound(r, now); else { r.ph = 'wait'; r.pe = 0; } }

  for (const p of P) {
    p.fc = Math.max(0, p.fc - DT);
    if (!p.al && now >= p.rt) spawn(r, p);
    for (let n = 0; n < 2 && p.q.length; n++) {
      const i = p.q.shift(); p.a = i.seq;
      if (p.al) { step(p, i); p.fire = i.fire; }
    }
    if (p.al && p.fire && p.fc <= 0) {
      p.fc = .22;
      const dx = -Math.sin(p.yaw), dz = -Math.cos(p.yaw);
      r.bullets.push({ id: ++r.bid, o: p.id, x: p.x + dx * .9, y: p.y + 1, z: p.z + dz * .9, vx: dx * 45, vz: dz * 45, life: 1.3 });
    }
  }

  r.bullets = r.bullets.filter(b => {
    b.x += b.vx * DT; b.z += b.vz * DT; b.life -= DT;
    if (b.life <= 0 || Math.abs(b.x) > CFG.HALF || Math.abs(b.z) > CFG.HALF) return false;
    if (MAP.pillars.some(([x, z, pr]) => Math.hypot(b.x - x, b.z - z) < pr)) return false;
    if (r.ph === 'play') for (const p of P) {
      if (p.id === b.o || !p.al) continue;
      if (Math.hypot(b.x - p.x, b.z - p.z) < .95 && b.y >= p.y && b.y <= p.y + 1.9) { hit(r, p, b); return false; }
    }
    return true;
  });

  MAP.pickups.forEach(([x, z], i) => {
    if (now < r.pk[i]) return;
    for (const p of P) if (p.al && p.hp < CFG.MAX_HP && Math.hypot(p.x - x, p.z - z) < 1.3) {
      p.hp = Math.min(CFG.MAX_HP, p.hp + 40); r.pk[i] = now + 10000;
      io.to(r.code).emit('pick', { id: p.id, x, z }); break;
    }
  });

  io.to(r.code).emit('s', {
    t: now, ph: r.ph, tl: r.pe ? Math.max(0, Math.ceil((r.pe - now) / 1000)) : 0,
    p: P.map(p => ({
      id: p.id, x: rnd(p.x), y: rnd(p.y), z: rnd(p.z), yw: rnd(p.yaw), hp: p.hp, al: p.al ? 1 : 0, k: p.k, d: p.d,
      a: p.a, vy: rnd(p.vy), dh: rnd(p.dh), dc: rnd(p.dc), rs: p.al ? 0 : Math.max(0, Math.ceil((p.rt - now) / 1000)),
    })),
    b: r.bullets.map(b => ({ id: b.id, o: b.o, x: rnd(b.x), y: rnd(b.y), z: rnd(b.z) })),
    u: r.pk.map(t => (now >= t ? 1 : 0)),
  });
}

io.on('connection', sock => {
  let room = null, me = null;

  const enter = (r, name) => {
    if (r.players.size >= MAXP) return sock.emit('err', 'Room is full (max 8 players)');
    const used = new Set([...r.players.values()].map(p => p.color));
    me = {
      id: sock.id, color: COLORS.find(c => !used.has(c)) ?? COLORS[0],
      name: String(name || '').replace(/[^\w \-]/g, '').trim().slice(0, 12) || 'Pilot' + (10 + Math.random() * 90 | 0),
      yaw: 0, k: 0, d: 0, a: 0, rt: 0, q: [],
    };
    spawn(r, me); r.players.set(sock.id, me); room = r; sock.join(r.code);
    sock.emit('joined', { id: sock.id, code: r.code, cfg: CFG, map: MAP });
    roster(r);
  };
  const leave = () => {
    if (!room) return;
    room.players.delete(sock.id); sock.leave(room.code);
    if (room.players.size === 0) rooms.delete(room.code); else roster(room);
    room = me = null;
  };

  sock.on('create', d => { if (!room) enter(newRoom(), d?.name); });
  sock.on('join', d => {
    if (room) return;
    const r = rooms.get(String(d?.code || '').toUpperCase().trim().slice(0, 4));
    if (!r) return sock.emit('err', 'Room not found. Check the 4-letter code.');
    enter(r, d?.name);
  });
  sock.on('in', i => {
    if (!me || !i || typeof i !== 'object') return;
    const n = v => (Number.isFinite(v) ? v : 0);
    me.q.push({ seq: n(i.seq) | 0, dx: n(i.dx), dz: n(i.dz), yaw: n(i.yaw), jump: !!i.jump, dash: !!i.dash, fire: !!i.fire });
    if (me.q.length > 5) me.q.shift();
  });
  sock.on('disconnect', leave);
});

setInterval(() => {
  const now = Date.now();
  for (const r of rooms.values()) { try { tick(r, now); } catch (e) { console.error('tick error', e); } }
}, 1000 / TICK);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Neon Arena running on http://localhost:${PORT}`));
