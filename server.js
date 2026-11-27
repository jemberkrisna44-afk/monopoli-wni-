const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.static("public"));
app.get("/health", (_req, res) => res.json({ ok: true, service: "Monopoli WNI" }));

const rooms = new Map();
const cities = [
  { name: "START", price: 0 },
  { name: "Jakarta", price: 2000 },
  { name: "Bandung", price: 1500 },
  { name: "Surabaya", price: 1800 },
  { name: "Yogyakarta", price: 1200 },
  { name: "Bali", price: 2500 },
  { name: "Semarang", price: 1400 },
  { name: "Medan", price: 1900 },
  { name: "Makassar", price: 1700 },
  { name: "Papua", price: 2200 },
  { name: "Lombok", price: 1600 },
  { name: "Palembang", price: 1300 }
];

function code() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}
function safeName(value) {
  return String(value || "Pemain").trim().slice(0, 18) || "Pemain";
}
function publicState(room) {
  return {
    code: room.code,
    started: room.started,
    players: room.players.map(p => ({
      id: p.id, name: p.name, money: p.money, pos: p.pos
    })),
    owner: room.owner,
    turn: room.turn,
    lastMessage: room.lastMessage,
    cities
  };
}
function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}
function broadcast(room) {
  const state = publicState(room);
  for (const p of room.players) send(p.ws, { type: "state", state });
}
function say(room, message) {
  room.lastMessage = message;
}
function removePlayer(ws) {
  if (!ws.playerId || !ws.roomCode) return;
  const room = rooms.get(ws.roomCode);
  if (!room) return;
  room.players = room.players.filter(p => p.id !== ws.playerId);
  if (room.players.length === 0) {
    rooms.delete(room.code);
    return;
  }
  if (room.turn >= room.players.length) room.turn = 0;
  if (room.players.length < 2) room.started = false;
  say(room, "Seorang pemain terputus.");
  broadcast(room);
}
wss.on("connection", ws => {
  ws.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === "create") {
      if (ws.roomCode) return;
      let roomCode = code();
      while (rooms.has(roomCode)) roomCode = code();
      const player = { id: crypto.randomUUID(), name: safeName(msg.name), money: 15000, pos: 0, ws };
      const room = {
        code: roomCode, players: [player], started: false, turn: 0,
        owner: Array(cities.length).fill(null), lastMessage: "Room dibuat. Bagikan kode kepada teman."
      };
      rooms.set(roomCode, room);
      ws.roomCode = roomCode; ws.playerId = player.id;
      send(ws, { type: "joined", code: roomCode, playerId: player.id });
      broadcast(room);
      return;
    }

    if (msg.type === "join") {
      const roomCode = String(msg.code || "").trim().toUpperCase();
      const room = rooms.get(roomCode);
      if (!room) return send(ws, { type: "error", message: "Room tidak ditemukan. Periksa kode room." });
      if (room.started) return send(ws, { type: "error", message: "Permainan sudah dimulai." });
      if (room.players.length >= 4) return send(ws, { type: "error", message: "Room sudah penuh (maksimal 4 pemain)." });
      const player = { id: crypto.randomUUID(), name: safeName(msg.name), money: 15000, pos: 0, ws };
      room.players.push(player);
      ws.roomCode = roomCode; ws.playerId = player.id;
      send(ws, { type: "joined", code: roomCode, playerId: player.id });
      say(room, player.name + " bergabung.");
      broadcast(room);
      return;
    }

    const room = rooms.get(ws.roomCode);
    if (!room) return;
    const meIndex = room.players.findIndex(p => p.id === ws.playerId);
    if (meIndex < 0) return;
    const me = room.players[meIndex];

    if (msg.type === "start") {
      if (meIndex !== 0) return send(ws, { type: "error", message: "Hanya pembuat room yang bisa memulai." });
      if (room.players.length < 2) return send(ws, { type: "error", message: "Tunggu minimal satu pemain lain bergabung." });
      room.started = true; room.turn = 0;
      say(room, "Permainan dimulai! Giliran " + room.players[0].name + ".");
      broadcast(room);
      return;
    }

    if (!room.started) return;
    if (meIndex !== room.turn) return send(ws, { type: "error", message: "Belum giliranmu." });

    if (msg.type === "roll") {
      if (me.pendingBuy !== undefined) return send(ws, { type: "error", message: "Pilih beli atau lewati properti dulu." });
      const dice = 1 + Math.floor(Math.random() * 6);
      const old = me.pos;
      me.pos = (me.pos + dice) % cities.length;
      if (me.pos < old) me.money += 2000;
      const price = cities[me.pos].price;
      const owner = room.owner[me.pos];
      if (price > 0 && owner === null) {
        me.pendingBuy = me.pos;
        say(room, `${me.name} melempar ${dice} dan tiba di ${cities[me.pos].name}. Harga Rp${price.toLocaleString("id-ID")}.`);
      } else if (price > 0 && owner !== meIndex) {
        const rent = Math.floor(price * 0.2);
        me.money -= rent;
        room.players[owner].money += rent;
        say(room, `${me.name} membayar sewa Rp${rent.toLocaleString("id-ID")} kepada ${room.players[owner].name}.`);
        room.turn = (room.turn + 1) % room.players.length;
      } else {
        say(room, `${me.name} melempar ${dice} dan tiba di ${cities[me.pos].name}.`);
        room.turn = (room.turn + 1) % room.players.length;
      }
      room.lastDice = dice;
      broadcast(room);
      return;
    }

    if (msg.type === "buy") {
      if (me.pendingBuy === undefined) return;
      const pos = me.pendingBuy, price = cities[pos].price;
      if (me.money >= price) {
        me.money -= price;
        room.owner[pos] = meIndex;
        say(room, `${me.name} membeli ${cities[pos].name}.`);
      } else say(room, "Uang tidak cukup untuk membeli properti.");
      delete me.pendingBuy;
      room.turn = (room.turn + 1) % room.players.length;
      broadcast(room);
      return;
    }

    if (msg.type === "skip") {
      if (me.pendingBuy === undefined) return;
      delete me.pendingBuy;
      say(room, me.name + " melewati pembelian properti.");
      room.turn = (room.turn + 1) % room.players.length;
      broadcast(room);
    }
  });

  ws.on("close", () => removePlayer(ws));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, "0.0.0.0", () => console.log("Monopoli WNI berjalan di port " + PORT));
