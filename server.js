const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const TICK_RATE = 60;
const DT = 1 / TICK_RATE;
const ROUND_SECONDS = 60;
const MAX_PLAYERS = 4;
const WORLD = { width: 900, height: 700 };
const COLS = 7, ROWS = 5;
const X0 = 90, Y0 = 110, DX = 120, DY = 120;
const COLORS = ["#ff5b67", "#39c5ff", "#ffd34e", "#8e72ff"];
const DIRECTIONS = {
  up: { x: 0, y: -1 }, down: { x: 0, y: 1 },
  left: { x: -1, y: 0 }, right: { x: 1, y: 0 }
};
const OPPOSITE = { up: "down", down: "up", left: "right", right: "left" };

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
app.use(express.static("public"));
app.get("/health", (_req, res) => res.json({ ok: true, rooms: rooms.size }));

const rooms = new Map();
const randomCode = () => {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  let code;
  do {
    code = Array.from({ length: 4 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join("");
  } while (rooms.has(code));
  return code;
};
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const nodeAt = (x, y) => ({
  col: clamp(Math.round((x - X0) / DX), 0, COLS - 1),
  row: clamp(Math.round((y - Y0) / DY), 0, ROWS - 1)
});
const nodePosition = (col, row) => ({ x: X0 + col * DX, y: Y0 + row * DY });
const inBounds = (col, row) => col >= 0 && col < COLS && row >= 0 && row < ROWS;
const available = (p, dir) => {
  const d = DIRECTIONS[dir];
  if (!d) return false;
  const n = nodeAt(p.x, p.y);
  return inBounds(n.col + d.x, n.row + d.y);
};
const makePlayer = (id, name, slot, bot = false) => {
  const spawns = [
    { col: 0, row: 0, dir: "right" }, { col: 6, row: 4, dir: "left" },
    { col: 6, row: 0, dir: "down" }, { col: 0, row: 4, dir: "up" }
  ];
  const s = spawns[slot];
  const pos = nodePosition(s.col, s.row);
  return {
    id, name, slot, bot, x: pos.x, y: pos.y, dir: s.dir, queuedDir: s.dir,
    alive: true, speed: 112, slowUntil: 0, boostUntil: 0, boostFlash: 0,
    cooldownUntil: 0, kills: 0, respawnAt: 0
  };
};
const publicPlayer = p => ({
  id: p.id, name: p.name, slot: p.slot, x: p.x, y: p.y, dir: p.dir,
  alive: p.alive, bot: p.bot, color: COLORS[p.slot], kills: p.kills,
  slowed: p.slowUntil > Date.now(), boosted: p.boostUntil > Date.now()
});
function emitRoom(room) {
  const now = Date.now();
  const players = [...room.players.values()].map(publicPlayer);
  io.to(room.code).emit("state", {
    code: room.code, phase: room.phase, timeLeft: Math.max(0, room.endsAt ? (room.endsAt - now) / 1000 : ROUND_SECONDS),
    players, projectiles: room.projectiles, boosts: room.boosts,
    winnerIds: room.winnerIds || [], world: WORLD
  });
}
function roomInfo(room) {
  return { code: room.code, count: [...room.players.values()].filter(p => !p.bot).length, max: MAX_PLAYERS, phase: room.phase };
}
function startRound(room) {
  if (room.phase !== "lobby") return;
  const existing = [...room.players.values()].filter(p => !p.bot);
  if (!existing.length) return;
  room.players.clear();
  existing.slice(0, MAX_PLAYERS).forEach((p, i) => {
    const fresh = makePlayer(p.id, p.name, i, false);
    room.players.set(fresh.id, fresh);
  });
  for (let i = existing.length; i < MAX_PLAYERS; i++) {
    const id = `bot-${room.code}-${i}`;
    room.players.set(id, makePlayer(id, ["Pixel", "Turbo", "Comète", "Biscuit"][i], i, true));
  }
  room.phase = "playing";
  room.startedAt = Date.now();
  room.endsAt = room.startedAt + ROUND_SECONDS * 1000;
  room.projectiles = [];
  room.boosts = [];
  room.winnerIds = [];
  spawnBoost(room);
  io.to(room.code).emit("roundStarted", { code: room.code });
}
function spawnBoost(room) {
  if (room.phase !== "playing" || room.boosts.length >= 3) return;
  const col = 1 + Math.floor(Math.random() * (COLS - 2));
  const row = 1 + Math.floor(Math.random() * (ROWS - 2));
  room.boosts.push({ id: crypto.randomUUID(), ...nodePosition(col, row), bornAt: Date.now() });
}
function finishRound(room) {
  if (room.phase !== "playing") return;
  room.phase = "finished";
  room.winnerIds = [...room.players.values()].filter(p => p.alive).map(p => p.id);
  if (room.winnerIds.length === 0) {
    const best = [...room.players.values()].sort((a, b) => b.kills - a.kills)[0];
    if (best) room.winnerIds = [best.id];
  }
  io.to(room.code).emit("roundEnded", { winnerIds: room.winnerIds });
}
function chooseBotDirection(p) {
  const choices = Object.keys(DIRECTIONS).filter(d => d !== OPPOSITE[p.dir] && available(p, d));
  if (!choices.length) return p.dir;
  if (Math.random() < 0.62 && choices.includes(p.dir)) return p.dir;
  return choices[Math.floor(Math.random() * choices.length)];
}
function movePlayer(p, room, now) {
  if (!p.alive) return;
  const n = nodeAt(p.x, p.y), target = nodePosition(n.col, n.row);
  const atNode = distance(p, target) < 5;
  if (atNode) {
    p.x = target.x; p.y = target.y;
    if (p.bot && Math.random() < 0.16) p.queuedDir = chooseBotDirection(p);
    if (p.queuedDir && p.queuedDir !== OPPOSITE[p.dir] && available(p, p.queuedDir)) p.dir = p.queuedDir;
    if (!available(p, p.dir)) {
      const options = Object.keys(DIRECTIONS).filter(d => d !== OPPOSITE[p.dir] && available(p, d));
      if (options.length) p.dir = options[0];
    }
  }
  const d = DIRECTIONS[p.dir];
  const speed = p.speed * (p.slowUntil > now ? 0.6 : 1) * (p.boostUntil > now ? 1.35 : 1);
  p.x += d.x * speed * DT;
  p.y += d.y * speed * DT;
  p.x = clamp(p.x, X0, X0 + (COLS - 1) * DX);
  p.y = clamp(p.y, Y0, Y0 + (ROWS - 1) * DY);
  if (p.boostFlash > 0) p.boostFlash -= DT;
}
function shoot(room, p, now) {
  if (!p || !p.alive || room.phase !== "playing" || p.cooldownUntil > now) return;
  p.cooldownUntil = now + 500;
  const d = DIRECTIONS[p.dir];
  room.projectiles.push({
    id: crypto.randomUUID(), owner: p.id, x: p.x + d.x * 17, y: p.y + d.y * 17,
    vx: d.x * 360, vy: d.y * 360, bornAt: now, expiresAt: now + 1400
  });
}
function hitTarget(projectile, target) {
  const d = DIRECTIONS[target.dir];
  const rear = { x: target.x - d.x * 18, y: target.y - d.y * 18 };
  const front = { x: target.x + d.x * 18, y: target.y + d.y * 18 };
  if (distance(projectile, rear) < 19) return "rear";
  if (distance(projectile, front) < 19) return "front";
  return "side";
}
function updateProjectiles(room, now) {
  for (const b of room.projectiles) {
    b.x += b.vx * DT; b.y += b.vy * DT;
    if (b.expiresAt <= now) b.dead = true;
    for (const target of room.players.values()) {
      if (!target.alive || target.id === b.owner || b.dead) continue;
      if (Math.hypot(b.x - target.x, b.y - target.y) < 23) {
        const impact = hitTarget(b, target);
        if (impact === "rear") {
          target.alive = false; target.respawnAt = now;
          const owner = room.players.get(b.owner);
          if (owner) owner.kills++;
          io.to(room.code).emit("elimination", { id: target.id, by: b.owner, x: target.x, y: target.y });
        } else if (impact === "front") {
          target.slowUntil = Math.max(target.slowUntil, now + 1500);
        }
        b.dead = true;
      }
    }
  }
  room.projectiles = room.projectiles.filter(b => !b.dead);
}
function updateCollisions(room, now) {
  const alive = [...room.players.values()].filter(p => p.alive);
  for (let i = 0; i < alive.length; i++) for (let j = i + 1; j < alive.length; j++) {
    const a = alive[i], b = alive[j];
    if (distance(a, b) > 27) continue;
    const da = DIRECTIONS[a.dir], db = DIRECTIONS[b.dir];
    const dot = da.x * db.x + da.y * db.y;
    if (dot < -0.5) {
      a.dir = OPPOSITE[a.dir]; b.dir = OPPOSITE[b.dir];
      a.queuedDir = a.dir; b.queuedDir = b.dir;
      a.x += DIRECTIONS[a.dir].x * 8; a.y += DIRECTIONS[a.dir].y * 8;
      b.x += DIRECTIONS[b.dir].x * 8; b.y += DIRECTIONS[b.dir].y * 8;
    } else if (dot > 0.5) {
      const rear = (a.x - b.x) * da.x + (a.y - b.y) * da.y > 0 ? b : a;
      rear.boostUntil = Math.max(rear.boostUntil, now + 650);
    }
  }
}
function updateBoosts(room, now) {
  for (const p of room.players.values()) {
    if (!p.alive) continue;
    const i = room.boosts.findIndex(b => distance(p, b) < 19);
    if (i !== -1) {
      room.boosts.splice(i, 1);
      p.boostUntil = now + 3000;
      p.boostFlash = 3;
    }
  }
  if (Math.random() < 0.0025) spawnBoost(room);
}
function updateBots(room, now) {
  for (const p of room.players.values()) {
    if (!p.bot || !p.alive) continue;
    if (Math.random() < 0.035) {
      const enemies = [...room.players.values()].filter(q => q.alive && q.id !== p.id);
      if (enemies.length) {
        const target = enemies[Math.floor(Math.random() * enemies.length)];
        const aligned = Math.abs(target.x - p.x) < 28 || Math.abs(target.y - p.y) < 28;
        if (aligned && Math.random() < 0.55) shoot(room, p, now);
      }
    }
  }
}
function dangerFor(room, p) {
  return [...room.players.values()].some(q => {
    if (!q.alive || q.id === p.id) return false;
    const d = DIRECTIONS[q.dir];
    const sameX = Math.abs(q.x - p.x) < 16 && (p.y - q.y) * d.y > 0 && Math.abs(p.y - q.y) < 190 && d.x === 0;
    const sameY = Math.abs(q.y - p.y) < 16 && (p.x - q.x) * d.x > 0 && Math.abs(p.x - q.x) < 190 && d.y === 0;
    return sameX || sameY;
  });
}
function tickRoom(room, now) {
  if (room.phase === "lobby") {
    if (now - room.createdAt > 8000) startRound(room);
    return;
  }
  if (room.phase !== "playing") return;
  for (const p of room.players.values()) movePlayer(p, room, now);
  updateBots(room, now);
  updateProjectiles(room, now);
  updateCollisions(room, now);
  updateBoosts(room, now);
  if (now >= room.endsAt || [...room.players.values()].filter(p => p.alive).length <= 1) finishRound(room);
  room._danger = new Set([...room.players.values()].filter(p => p.alive && dangerFor(room, p)).map(p => p.id));
}

io.on("connection", socket => {
  socket.on("createRoom", ({ name } = {}) => {
    const code = randomCode();
    const room = {
      code, createdAt: Date.now(), phase: "lobby", players: new Map(),
      projectiles: [], boosts: [], winnerIds: [], lastEmit: 0
    };
    const player = makePlayer(socket.id, String(name || "Joueur").slice(0, 14), 0);
    room.players.set(socket.id, player);
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    socket.emit("joined", { ...roomInfo(room), playerId: socket.id });
    io.to(code).emit("lobbyUpdate", roomInfo(room));
  });
  socket.on("joinRoom", ({ code, name } = {}) => {
    code = String(code || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);
    const room = rooms.get(code);
    if (!room || room.phase !== "lobby") return socket.emit("joinError", "Salle introuvable ou déjà en cours.");
    const humans = [...room.players.values()].filter(p => !p.bot);
    if (humans.length >= MAX_PLAYERS) return socket.emit("joinError", "Cette salle est complète.");
    const slot = humans.length;
    const player = makePlayer(socket.id, String(name || "Joueur").slice(0, 14), slot);
    room.players.set(socket.id, player);
    socket.join(code);
    socket.data.roomCode = code;
    socket.emit("joined", { ...roomInfo(room), playerId: socket.id });
    io.to(code).emit("lobbyUpdate", roomInfo(room));
    if (humans.length + 1 === MAX_PLAYERS) startRound(room);
  });
  socket.on("input", ({ direction } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    const p = room?.players.get(socket.id);
    if (!p || room.phase !== "playing" || !DIRECTIONS[direction]) return;
    if (direction === OPPOSITE[p.dir]) return;
    if (available(p, direction)) p.queuedDir = direction;
  });
  socket.on("shoot", () => {
    const room = rooms.get(socket.data.roomCode);
    if (room) shoot(room, room.players.get(socket.id), Date.now());
  });
  socket.on("replay", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.phase !== "finished") return;
    const humans = [...room.players.values()].filter(p => !p.bot && io.sockets.sockets.has(p.id));
    if (!humans.length) { rooms.delete(room.code); return; }
    room.phase = "lobby";
    room.createdAt = Date.now();
    room.players.clear();
    humans.forEach((p, i) => room.players.set(p.id, makePlayer(p.id, p.name, i)));
    room.projectiles = []; room.boosts = []; room.winnerIds = [];
    io.to(room.code).emit("lobbyUpdate", roomInfo(room));
    if (humans.length >= MAX_PLAYERS) startRound(room);
  });
  socket.on("disconnect", () => {
    const code = socket.data.roomCode, room = rooms.get(code);
    if (!room) return;
    room.players.delete(socket.id);
    if (room.phase === "playing" && [...room.players.values()].filter(p => p.alive).length <= 1) finishRound(room);
    if (room.phase === "lobby") io.to(code).emit("lobbyUpdate", roomInfo(room));
    if (!room.players.size) rooms.delete(code);
  });
});

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    tickRoom(room, now);
    if (now - room.lastEmit >= 1000 / 30) {
      room.lastEmit = now;
      emitRoom(room);
      if (room._danger) io.to(room.code).emit("danger", [...room._danger]);
    }
  }
}, 1000 / TICK_RATE);

server.listen(PORT, "0.0.0.0", () => console.log(`Back Attack prêt sur http://localhost:${PORT}`));
