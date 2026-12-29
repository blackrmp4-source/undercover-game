// 誰是臥底 多人連線伺服器：Express 靜態網站 + WebSocket 即時同步 + 本機產生 QR Code
'use strict';

const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');
const G = require('./game');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ROOM_IDLE_MS = Number(process.env.ROOM_IDLE_MS) || 3 * 60 * 60 * 1000; // 3 小時沒動作就清掉
const HOST_GRACE_MS = Number(process.env.HOST_GRACE_MS) || 45 * 1000; // 房主斷線多久後轉交房主

const rooms = new Map();
const hostTimers = new Map();

function lanAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifs)) {
    for (const i of list || []) {
      if ((i.family === 'IPv4' || i.family === 4) && !i.internal) {
        out.push({ name, address: i.address });
      }
    }
  }
  // 常見的區網網段排前面
  const score = (a) => (/^192\.168\./.test(a) ? 0 : /^10\./.test(a) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2 : 3);
  out.sort((a, b) => score(a.address) - score(b.address));
  return out;
}

function lanUrls(port) {
  return lanAddresses().map((x) => `http://${x.address}:${port}`);
}

function newRoomCode() {
  for (let tries = 0; tries < 5000; tries++) {
    const code = String(Math.floor(1000 + Math.random() * 9000));
    if (!rooms.has(code)) return code;
  }
  throw new G.GameError('房間已滿，請稍後再試');
}

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  const pub = path.join(__dirname, '..', 'public');

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, rooms: rooms.size, uptime: Math.round(process.uptime()) });
  });

  app.get('/api/info', (req, res) => {
    const port = req.socket.localPort;
    res.json({
      port,
      lan: lanAddresses(),
      lanUrls: lanUrls(port),
      categories: Object.entries(G.CATEGORIES).map(([name, pairs]) => ({ name, count: pairs.length })),
      totalPairs: G.allBuiltinPairs().length,
    });
  });

  app.get('/api/qr', async (req, res) => {
    const text = String(req.query.text || '').slice(0, 512);
    if (!text) return res.status(400).json({ error: 'missing text' });
    try {
      const svg = await QRCode.toString(text, {
        type: 'svg', margin: 1, errorCorrectionLevel: 'M',
        color: { dark: '#0b1020', light: '#ffffff' },
      });
      res.set('Content-Type', 'image/svg+xml; charset=utf-8');
      res.set('Cache-Control', 'no-store');
      res.send(svg);
    } catch (e) {
      res.status(500).json({ error: 'qr failed' });
    }
  });

  app.get('/api/room/:code', (req, res) => {
    const room = rooms.get(String(req.params.code));
    if (!room) return res.json({ exists: false });
    res.json({ exists: true, phase: room.phase, players: room.players.length, maxPlayers: room.settings.maxPlayers });
  });

  app.use(express.static(pub, { extensions: ['html'], maxAge: 0 }));
  app.get('/{*splat}', (req, res) => res.sendFile(path.join(pub, 'index.html')));
  return app;
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function broadcastRoom(room, port) {
  const urls = lanUrls(port);
  for (const p of room.players) {
    if (p.ws) send(p.ws, { type: 'state', state: G.viewFor(room, p.id, { lanUrls: urls }) });
  }
}

function attachPlayerSocket(room, player, ws) {
  if (player.ws && player.ws !== ws) {
    try { send(player.ws, { type: 'replaced' }); player.ws.close(4000, 'replaced'); } catch (_) {}
  }
  player.ws = ws;
  player.connected = true;
  ws.roomCode = room.code;
  ws.playerId = player.id;
}

function detachSocket(ws) {
  const room = rooms.get(ws.roomCode);
  if (!room) return;
  const p = room.players.find((x) => x.id === ws.playerId);
  if (p && p.ws === ws) {
    p.ws = null;
    p.connected = false;
    if (room.hostId === p.id) scheduleHostTransfer(room, ws.serverPort);
    broadcastRoom(room, ws.serverPort);
  }
}

function scheduleHostTransfer(room, port) {
  clearTimeout(hostTimers.get(room.code));
  const t = setTimeout(() => {
    hostTimers.delete(room.code);
    if (G.ensureHostOnline(room)) broadcastRoom(room, port);
  }, HOST_GRACE_MS);
  if (t.unref) t.unref();
  hostTimers.set(room.code, t);
}

function handleMessage(ws, msg, port) {
  const reply = (obj) => send(ws, obj);
  const fail = (message) => reply({ type: 'error', message, reqId: msg.reqId });

  if (msg.type === 'ping') return reply({ type: 'pong', t: msg.t });

  if (msg.type === 'create') {
    const code = newRoomCode();
    const room = G.createRoom(code, msg.nickname, { settings: msg.settings });
    rooms.set(code, room);
    const host = room.players[0];
    attachPlayerSocket(room, host, ws);
    reply({ type: 'joined', roomCode: code, playerId: host.id, reqId: msg.reqId });
    broadcastRoom(room, port);
    return;
  }

  if (msg.type === 'join') {
    const code = String(msg.roomCode || '').trim();
    const room = rooms.get(code);
    if (!room) return fail('找不到這個房間，請確認房號');
    // 帶著舊身分回來 → 視為重連
    if (msg.playerId) {
      const existing = room.players.find((p) => p.id === msg.playerId);
      if (existing) return doReconnect(ws, room, existing, msg, port);
    }
    const p = G.addPlayer(room, msg.nickname);
    attachPlayerSocket(room, p, ws);
    reply({ type: 'joined', roomCode: code, playerId: p.id, reqId: msg.reqId });
    broadcastRoom(room, port);
    return;
  }

  if (msg.type === 'reconnect') {
    const room = rooms.get(String(msg.roomCode || ''));
    if (!room) { reply({ type: 'session_lost', reason: '房間已不存在（可能已結束或伺服器重啟）' }); return; }
    const p = room.players.find((x) => x.id === msg.playerId);
    if (!p) { reply({ type: 'session_lost', reason: '你已不在這個房間' }); return; }
    return doReconnect(ws, room, p, msg, port);
  }

  // 以下都需要已在房間內
  const room = rooms.get(ws.roomCode);
  if (!room) return fail('你還沒有加入房間');
  const me = ws.playerId;
  room.lastActivity = Date.now();

  switch (msg.type) {
    case 'settings': G.updateSettings(room, me, msg.settings || {}); break;
    case 'kick': {
      const removed = G.kickPlayer(room, me, msg.targetId);
      if (removed && removed.ws) {
        send(removed.ws, { type: 'session_lost', reason: '你已被房主移出房間' });
        removed.ws.roomCode = null; removed.ws.playerId = null;
        removed.ws = null;
      }
      break;
    }
    case 'transfer_host': G.transferHost(room, me, msg.targetId); break;
    case 'start': G.startGame(room, me); break;
    case 'next_speaker': G.nextSpeaker(room, me); break;
    case 'start_voting': G.startVoting(room, me); break;
    case 'vote': G.castVote(room, me, msg.targetId); break;
    case 'end_voting': G.endVoting(room, me); break;
    case 'continue': G.continueGame(room, me); break;
    case 'play_again': G.playAgain(room, me); break;
    case 'back_lobby': G.backToLobby(room, me); break;
    case 'leave': {
      const p = room.players.find((x) => x.id === me);
      const wasInGame = room.phase !== 'lobby' && room.phase !== 'ended';
      G.leaveRoom(room, me);
      if (p) p.ws = null;
      ws.roomCode = null; ws.playerId = null;
      reply({ type: 'left' });
      if (!room.players.length || (!wasInGame && room.players.every((x) => !x.connected))) {
        // 空房間稍後由清理程序處理
      }
      if (!G.getPlayer(room, room.hostId) && room.players.length) room.hostId = room.players[0].id;
      broadcastRoom(room, port);
      return;
    }
    default: return fail('未知的操作');
  }
  broadcastRoom(room, port);
}

function doReconnect(ws, room, p, msg, port) {
  attachPlayerSocket(room, p, ws);
  room.lastActivity = Date.now();
  send(ws, { type: 'joined', roomCode: room.code, playerId: p.id, reconnected: true, reqId: msg.reqId });
  broadcastRoom(room, port);
}

function cleanupRooms(now = Date.now()) {
  let removed = 0;
  for (const [code, room] of rooms) {
    const anyoneOnline = room.players.some((p) => p.connected);
    const idle = now - room.lastActivity;
    if ((!anyoneOnline && idle > Math.min(ROOM_IDLE_MS, 30 * 60 * 1000)) || idle > ROOM_IDLE_MS || room.players.length === 0) {
      rooms.delete(code);
      clearTimeout(hostTimers.get(code));
      hostTimers.delete(code);
      removed++;
    }
  }
  return removed;
}

function startServer(options = {}) {
  const port = options.port !== undefined ? options.port : PORT;
  const app = createApp();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.serverPort = server.address().port;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch (_) { return send(ws, { type: 'error', message: '訊息格式錯誤' }); }
      if (!msg || typeof msg.type !== 'string') return;
      try {
        handleMessage(ws, msg, server.address().port);
      } catch (e) {
        if (e && e.userFacing) send(ws, { type: 'error', message: e.message, reqId: msg.reqId });
        else { console.error(e); send(ws, { type: 'error', message: '伺服器發生錯誤', reqId: msg.reqId }); }
      }
    });
    ws.on('close', () => detachSocket(ws));
    ws.on('error', () => {});
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch (_) {}
    }
  }, 25000);
  heartbeat.unref();

  const cleaner = setInterval(() => cleanupRooms(), 5 * 60 * 1000);
  cleaner.unref();

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, options.host || HOST, () => {
      const actualPort = server.address().port;
      resolve({
        server, wss, app, port: actualPort,
        close: () => new Promise((r) => {
          clearInterval(heartbeat); clearInterval(cleaner);
          for (const ws of wss.clients) ws.terminate();
          wss.close(() => server.close(() => r()));
        }),
      });
    });
  });
}

if (require.main === module) {
  startServer().then(({ port }) => {
    const urls = lanUrls(port);
    console.log('');
    console.log('  🕵️  誰是臥底 伺服器已啟動');
    console.log('  ─────────────────────────────────────');
    console.log(`  本機開啟：   http://localhost:${port}`);
    if (urls.length) {
      console.log('  同一個 Wi-Fi / 熱點的手機請開啟：');
      for (const u of urls) console.log('    → ' + u);
    } else {
      console.log('  （沒有偵測到區網 IP，請確認已連上 Wi-Fi 或熱點）');
    }
    console.log('  ─────────────────────────────────────');
    console.log('  按 Ctrl + C 可停止伺服器');
    console.log('');
  }).catch((e) => {
    if (e.code === 'EADDRINUSE') console.error(`連接埠 ${PORT} 已被占用，請改用其他埠，例如：PORT=3001 npm start`);
    else console.error(e);
    process.exit(1);
  });
}

module.exports = { startServer, rooms, lanAddresses, lanUrls, cleanupRooms, createApp };
