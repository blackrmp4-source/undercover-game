// 快速端對端測試：啟動伺服器、10 個 WebSocket 玩家、完整玩完一局並再來一局
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const { startServer, rooms } = require('../server/index');
const { CATEGORIES } = require('../data/words');
const G = require('../server/game');

class Client {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.state = null; this.errors = []; this.joined = null;
    this.ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'state') this.state = m.state;
      if (m.type === 'joined') this.joined = m;
      if (m.type === 'error') this.errors.push(m.message);
    });
    this.opened = new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  close() { this.ws.close(); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, ms = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return; await sleep(15); }
  throw new Error('逾時：' + label);
}

test('詞庫：≥250 組、≥8 類、無重複', () => {
  const cats = Object.keys(CATEGORIES);
  assert.ok(cats.length >= 8);
  const seen = new Set(); let n = 0;
  for (const c of cats) for (const [a, b] of CATEGORIES[c]) {
    n++; assert.ok(a && b && a !== b);
    const k = G.pairKey(a, b); assert.ok(!seen.has(k), '重複 ' + a + '|' + b); seen.add(k);
  }
  assert.ok(n >= 250, '詞組數 ' + n);
});

test('端對端：10 人連線玩完一局誰是臥底', async (t) => {
  const srv = await startServer({ port: 0, host: '127.0.0.1' });
  const base = 'http://127.0.0.1:' + srv.port;
  const url = 'ws://127.0.0.1:' + srv.port + '/ws';
  const cs = [];
  t.after(async () => { cs.forEach((c) => c.close()); await srv.close(); rooms.clear(); });

  // HTTP 與靜態資源
  for (const p of ['/', '/style.css', '/app.js', '/api/health', '/api/info']) assert.equal((await fetch(base + p)).status, 200, p);
  const qr = await fetch(base + '/api/qr?text=' + encodeURIComponent(base + '/?room=1234'));
  assert.equal(qr.status, 200); assert.match(await qr.text(), /^<svg/);
  const info = await (await fetch(base + '/api/info')).json();
  assert.ok(info.totalPairs >= 250);

  // 前端不含外部資源
  const pub = path.join(__dirname, '..', 'public');
  for (const f of fs.readdirSync(pub)) {
    const txt = fs.readFileSync(path.join(pub, f), 'utf8');
    const urls = (txt.match(/(?:https?:)?\/\/[^\s"'()]+/g) || []).filter((u) => !u.startsWith('http://www.w3.org/'));
    assert.deepEqual(urls, [], f + ' 含外部網址');
    assert.ok(!/@import|googleapis|cdn\./i.test(txt), f);
  }

  // 建房 + 加入
  const host = new Client(url); cs.push(host); await host.opened;
  host.send({ type: 'create', nickname: '玩家1' });
  await until(() => host.joined, '建立房間');
  const code = host.joined.roomCode;
  assert.match(code, /^\d{4}$/);
  for (let i = 2; i <= 10; i++) {
    const c = new Client(url); cs.push(c); await c.opened;
    c.send({ type: 'join', roomCode: code, nickname: '玩家' + i });
    await until(() => c.joined, '玩家' + i + ' 加入');
  }
  await until(() => host.state && host.state.players.length === 10, '10 人到齊');
  const room = rooms.get(code);

  // 斷線重連
  const p3 = cs[2]; const p3id = p3.joined.playerId;
  p3.close();
  await until(() => host.state.players.find((p) => p.id === p3id).connected === false, '玩家3 離線');
  const p3b = new Client(url); cs[2] = p3b; cs.push(p3b); await p3b.opened;
  p3b.send({ type: 'reconnect', roomCode: code, playerId: p3id });
  await until(() => p3b.state && p3b.state.you && p3b.state.you.id === p3id, '玩家3 重連');

  host.send({ type: 'start' });
  await until(() => cs.slice(0, 10).every((c) => c.state && c.state.phase === 'speaking'), '開始遊戲');
  const cnt = { civilian: 0, undercover: 0, blank: 0 };
  room.players.forEach((p) => cnt[p.role]++);
  assert.deepEqual(cnt, { civilian: 7, undercover: 2, blank: 1 });
  const first = room.players.find((p) => p.id === host.state.game.currentSpeakerId);
  assert.notEqual(first.role, 'blank');
  for (const c of cs.slice(0, 10)) for (const p of c.state.players) assert.equal(p.role, null);

  const clientOf = (id) => cs.find((c) => c.joined && c.state && c.state.you && c.state.you.id === id);
  async function speakAll() {
    for (let i = 0; i < 40; i++) {
      const ph = host.state.phase;
      if (ph !== 'speaking' && ph !== 'pk_speaking') return;
      const key = ph + host.state.game.speakerIndex + host.state.game.round;
      host.send({ type: 'next_speaker' });
      await until(() => host.state.phase + host.state.game.speakerIndex + host.state.game.round !== key, '下一位發言');
    }
    throw new Error('發言未結束');
  }
  async function voteOut(targetId) {
    for (const v of room.players.filter((p) => p.alive)) {
      const tg = v.id === targetId ? room.players.find((p) => p.alive && p.id !== v.id).id : targetId;
      clientOf(v.id).send({ type: 'vote', targetId: tg });
    }
    await until(() => host.state.phase === 'result' || host.state.phase === 'ended', '開票');
  }

  const uc = room.players.filter((p) => p.role === 'undercover').map((p) => p.id);
  const blank = room.players.find((p) => p.role === 'blank').id;
  const civ = room.players.filter((p) => p.role === 'civilian').map((p) => p.id);

  // 第 1 輪：平民出局
  await speakAll();
  await until(() => host.state.phase === 'voting', '進入投票');
  await voteOut(civ[0]);
  assert.equal(host.state.phase, 'result');
  assert.equal(host.state.game.lastResult.eliminated, civ[0]);

  // 第 2 輪：平票 → PK → 臥底出局
  host.send({ type: 'continue' });
  await until(() => host.state.phase === 'speaking' && host.state.game.round === 2, '第2輪');
  await speakAll();
  await until(() => host.state.phase === 'voting', '第2輪投票');
  {
    const alive = room.players.filter((p) => p.alive).map((p) => p.id);
    const A = uc[0], B = civ[1];
    const others = alive.filter((id) => id !== A && id !== B);
    const votes = { [A]: B, [B]: A };
    others.forEach((o, i) => { votes[o] = i < 3 ? A : i < 6 ? B : 'abstain'; });
    for (const [v, tg] of Object.entries(votes)) clientOf(v).send({ type: 'vote', targetId: tg });
    await until(() => host.state.phase === 'pk_speaking', '進入 PK');
    assert.deepEqual(new Set(host.state.game.pk.candidates), new Set([A, B]));
    await speakAll();
    await until(() => host.state.phase === 'pk_voting', 'PK 投票');
    for (const o of others) clientOf(o).send({ type: 'vote', targetId: A });
    await until(() => host.state.phase === 'result', 'PK 結果');
    assert.equal(host.state.game.lastResult.eliminated, A);
  }

  // 之後投掉白板與另一個臥底 → 平民勝
  for (const target of [blank, uc[1]]) {
    host.send({ type: 'continue' });
    await until(() => host.state.phase === 'speaking', '下一輪');
    await speakAll();
    await until(() => host.state.phase === 'voting', '投票');
    await voteOut(target);
  }
  assert.equal(host.state.phase, 'ended');
  assert.equal(host.state.game.winner.side, 'civilian');
  assert.ok(host.state.players.every((p) => p.role));
  assert.ok(host.state.game.reveal.civilianWord);

  // 再來一局
  const pair1 = G.pairKey(room.game.pair.civilianWord, room.game.pair.undercoverWord);
  host.send({ type: 'play_again' });
  await until(() => host.state.phase === 'speaking' && host.state.gameNo === 2, '再來一局');
  assert.equal(host.state.players.length, 10);
  assert.notEqual(G.pairKey(room.game.pair.civilianWord, room.game.pair.undercoverWord), pair1);
});
