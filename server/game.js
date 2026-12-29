// 誰是臥底 遊戲引擎（純邏輯，不依賴網路層，方便單元測試）
'use strict';

const { CATEGORIES } = require('../data/words');

const MIN_PLAYERS = 4;
const MAX_PLAYERS = 12;

const ROLE = { CIVILIAN: 'civilian', UNDERCOVER: 'undercover', BLANK: 'blank' };
const ROLE_NAME = { civilian: '平民', undercover: '臥底', blank: '白板' };

const DEFAULT_SETTINGS = {
  maxPlayers: 10,
  undercoverCount: 2,
  blankCount: 1,
  categories: [], // 空陣列 = 全部類別
  customPairs: [], // [{ a, b }]
  customOnly: false,
  revealRoleOnElimination: true,
  speakSeconds: 0, // 0 = 不計時
  allowAbstain: true,
};

/** 依人數給出建議配置（房主人數變動時可套用） */
function recommendedRoles(n) {
  if (n <= 4) return { undercoverCount: 1, blankCount: 0 };
  if (n === 5) return { undercoverCount: 1, blankCount: 1 };
  if (n === 6) return { undercoverCount: 1, blankCount: 1 };
  if (n <= 9) return { undercoverCount: 2, blankCount: 1 };
  if (n <= 11) return { undercoverCount: 2, blankCount: 1 }; // 10 人：7 平民 + 2 臥底 + 1 白板
  return { undercoverCount: 3, blankCount: 1 };
}

function validateRoleCounts(n, undercoverCount, blankCount) {
  if (!Number.isInteger(n) || n < MIN_PLAYERS) return `至少需要 ${MIN_PLAYERS} 位玩家`;
  if (n > MAX_PLAYERS) return `最多 ${MAX_PLAYERS} 位玩家`;
  if (!Number.isInteger(undercoverCount) || undercoverCount < 1) return '臥底至少 1 人';
  if (!Number.isInteger(blankCount) || blankCount < 0) return '白板人數不正確';
  if (blankCount > 2) return '白板最多 2 人';
  const civilians = n - undercoverCount - blankCount;
  if (civilians < 1) return '平民人數不足，請減少臥底或白板';
  if (undercoverCount + blankCount >= civilians) return '臥底＋白板必須少於平民人數，否則遊戲一開始就結束';
  return null;
}

function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pairKey(a, b) {
  return [String(a).trim(), String(b).trim()].sort().join('\u0001');
}

/** 取得所有內建詞組（含類別） */
function allBuiltinPairs() {
  const out = [];
  for (const [cat, pairs] of Object.entries(CATEGORIES)) {
    for (const [a, b] of pairs) out.push({ a, b, category: cat, custom: false });
  }
  return out;
}

function cleanWord(w) {
  return String(w == null ? '' : w).replace(/[\s\u3000]+/g, ' ').trim().slice(0, 20);
}

function sanitizeCustomPairs(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const p of list.slice(0, 200)) {
    let a, b;
    if (Array.isArray(p)) [a, b] = p;
    else if (p && typeof p === 'object') { a = p.a; b = p.b; }
    a = cleanWord(a); b = cleanWord(b);
    if (!a || !b || a === b) continue;
    const k = pairKey(a, b);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ a, b });
  }
  return out;
}

function sanitizeSettings(input, base = DEFAULT_SETTINGS) {
  const s = { ...base };
  if (!input || typeof input !== 'object') return s;
  const int = (v, d) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : d);
  if (input.maxPlayers !== undefined) s.maxPlayers = Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, int(input.maxPlayers, s.maxPlayers)));
  if (input.undercoverCount !== undefined) s.undercoverCount = Math.max(1, Math.min(5, int(input.undercoverCount, s.undercoverCount)));
  if (input.blankCount !== undefined) s.blankCount = Math.max(0, Math.min(2, int(input.blankCount, s.blankCount)));
  if (input.categories !== undefined && Array.isArray(input.categories)) {
    s.categories = input.categories.filter((c) => Object.prototype.hasOwnProperty.call(CATEGORIES, c));
  }
  if (input.customPairs !== undefined) s.customPairs = sanitizeCustomPairs(input.customPairs);
  if (input.customOnly !== undefined) s.customOnly = !!input.customOnly;
  if (input.revealRoleOnElimination !== undefined) s.revealRoleOnElimination = !!input.revealRoleOnElimination;
  if (input.speakSeconds !== undefined) {
    const v = int(input.speakSeconds, 0);
    s.speakSeconds = [0, 30, 45, 60, 90, 120].includes(v) ? v : 0;
  }
  if (input.allowAbstain !== undefined) s.allowAbstain = !!input.allowAbstain;
  return s;
}

let idCounter = 0;
function newId(prefix = 'p') {
  idCounter += 1;
  return prefix + '_' + Date.now().toString(36) + '_' + idCounter.toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}

function createRoom(code, hostNickname, opts = {}) {
  const now = opts.now || Date.now();
  const room = {
    code,
    createdAt: now,
    lastActivity: now,
    hostId: null,
    players: [],
    settings: sanitizeSettings(opts.settings || {}, DEFAULT_SETTINGS),
    phase: 'lobby', // lobby | speaking | voting | pk_speaking | pk_voting | result | ended
    gameNo: 0,
    usedPairKeys: [],
    game: null,
    log: [],
  };
  const host = addPlayer(room, hostNickname, { now });
  room.hostId = host.id;
  return room;
}

function cleanNickname(n) {
  return String(n == null ? '' : n).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 12);
}

function addPlayer(room, nickname, opts = {}) {
  const name = cleanNickname(nickname);
  if (!name) throw new GameError('請輸入暱稱');
  if (room.phase !== 'lobby') throw new GameError('遊戲已開始，無法加入；若你原本在房間內，請重新整理頁面');
  if (room.players.length >= room.settings.maxPlayers) throw new GameError('房間已滿');
  if (room.players.some((p) => p.name === name)) throw new GameError('這個暱稱已經有人使用了');
  const p = {
    id: opts.id || newId('p'),
    name,
    seat: room.players.length + 1,
    connected: true,
    joinedAt: opts.now || Date.now(),
    role: null,
    word: null,
    alive: true,
  };
  room.players.push(p);
  room.lastActivity = opts.now || Date.now();
  return p;
}

function reseat(room) {
  room.players.forEach((p, i) => { p.seat = i + 1; });
}

class GameError extends Error {
  constructor(msg) { super(msg); this.name = 'GameError'; this.userFacing = true; }
}

function isHost(room, playerId) { return room.hostId === playerId; }
function requireHost(room, playerId) { if (!isHost(room, playerId)) throw new GameError('只有房主可以操作'); }
function getPlayer(room, id) { return room.players.find((p) => p.id === id); }

function kickPlayer(room, byId, targetId) {
  requireHost(room, byId);
  if (room.phase !== 'lobby' && room.phase !== 'ended') throw new GameError('遊戲進行中不能踢人');
  if (targetId === byId) throw new GameError('不能踢出自己');
  const idx = room.players.findIndex((p) => p.id === targetId);
  if (idx < 0) throw new GameError('找不到這位玩家');
  const [removed] = room.players.splice(idx, 1);
  reseat(room);
  return removed;
}

function leaveRoom(room, playerId) {
  const idx = room.players.findIndex((p) => p.id === playerId);
  if (idx < 0) return null;
  // 遊戲進行中離開：保留座位（視為離線），方便回來
  if (room.phase !== 'lobby' && room.phase !== 'ended') {
    room.players[idx].connected = false;
    return null;
  }
  const [removed] = room.players.splice(idx, 1);
  reseat(room);
  if (room.hostId === playerId) room.hostId = room.players.length ? room.players[0].id : null;
  return removed;
}

function updateSettings(room, byId, patch) {
  requireHost(room, byId);
  if (room.phase !== 'lobby' && room.phase !== 'ended') throw new GameError('遊戲進行中不能修改設定');
  const next = sanitizeSettings(patch, room.settings);
  if (next.maxPlayers < room.players.length) throw new GameError(`目前已有 ${room.players.length} 人，人數上限不能更小`);
  room.settings = next;
  return next;
}

function transferHost(room, byId, targetId) {
  requireHost(room, byId);
  const t = getPlayer(room, targetId);
  if (!t) throw new GameError('找不到這位玩家');
  room.hostId = targetId;
}

/** 房主離線時，自動把房主交給一位在線玩家（避免遊戲卡住） */
function ensureHostOnline(room) {
  const host = getPlayer(room, room.hostId);
  if (host && host.connected) return false;
  const candidate = room.players.find((p) => p.connected && p.id !== room.hostId);
  if (!candidate) return false;
  room.hostId = candidate.id;
  return true;
}

// ---------------- 詞組抽取（每房不重複） ----------------
function buildPool(settings) {
  const pool = [];
  const seen = new Set();
  for (const p of settings.customPairs || []) {
    const k = pairKey(p.a, p.b);
    if (seen.has(k)) continue;
    seen.add(k);
    pool.push({ a: p.a, b: p.b, category: '自訂', custom: true });
  }
  if (settings.customOnly && pool.length) return pool;
  const cats = settings.categories && settings.categories.length ? settings.categories : Object.keys(CATEGORIES);
  for (const c of cats) {
    for (const [a, b] of CATEGORIES[c] || []) {
      const k = pairKey(a, b);
      if (seen.has(k)) continue;
      seen.add(k);
      pool.push({ a, b, category: c, custom: false });
    }
  }
  return pool;
}

function drawPair(room, rng = Math.random) {
  const pool = buildPool(room.settings);
  if (!pool.length) throw new GameError('沒有可用的詞組，請選擇類別或新增自訂詞');
  let avail = pool.filter((p) => !room.usedPairKeys.includes(pairKey(p.a, p.b)));
  let recycled = false;
  if (!avail.length) { avail = pool; room.usedPairKeys = []; recycled = true; }
  const pick = avail[Math.floor(rng() * avail.length)];
  room.usedPairKeys.push(pairKey(pick.a, pick.b));
  // 隨機決定哪一個詞給平民，避免固定
  const swap = rng() < 0.5;
  return { civilianWord: swap ? pick.b : pick.a, undercoverWord: swap ? pick.a : pick.b, category: pick.category, custom: pick.custom, recycled };
}

// ---------------- 開始遊戲 ----------------
function startGame(room, byId, opts = {}) {
  requireHost(room, byId);
  if (room.phase !== 'lobby' && room.phase !== 'ended') throw new GameError('遊戲已經開始了');
  const rng = opts.rng || Math.random;
  const n = room.players.length;
  const err = validateRoleCounts(n, room.settings.undercoverCount, room.settings.blankCount);
  if (err) throw new GameError(err);

  const roles = [];
  for (let i = 0; i < room.settings.undercoverCount; i++) roles.push(ROLE.UNDERCOVER);
  for (let i = 0; i < room.settings.blankCount; i++) roles.push(ROLE.BLANK);
  while (roles.length < n) roles.push(ROLE.CIVILIAN);
  const shuffled = shuffle(roles, rng);
  const pair = drawPair(room, rng);

  room.players.forEach((p, i) => {
    p.role = shuffled[i];
    p.alive = true;
    p.word = p.role === ROLE.BLANK ? null : p.role === ROLE.UNDERCOVER ? pair.undercoverWord : pair.civilianWord;
  });

  room.gameNo += 1;
  room.game = {
    no: room.gameNo,
    pair,
    round: 1,
    order: [],
    speakerIndex: 0,
    turnStartedAt: 0,
    votes: {},
    pk: null,
    lastResult: null,
    history: [],
    winner: null,
    startedAt: opts.now || Date.now(),
  };
  room.log = [];
  beginSpeaking(room, { rng, now: opts.now });
  return room.game;
}

function alivePlayers(room) { return room.players.filter((p) => p.alive); }

function beginSpeaking(room, opts = {}) {
  const rng = opts.rng || Math.random;
  const g = room.game;
  const alive = alivePlayers(room);
  let order = shuffle(alive.map((p) => p.id), rng);
  if (g.round === 1) {
    // 第一輪白板不首發
    const first = getPlayer(room, order[0]);
    if (first && first.role === ROLE.BLANK) {
      const j = order.findIndex((id) => getPlayer(room, id).role !== ROLE.BLANK);
      if (j > 0) [order[0], order[j]] = [order[j], order[0]];
    }
  }
  g.order = order;
  g.speakerIndex = 0;
  g.pk = null;
  g.votes = {};
  room.phase = 'speaking';
  g.turnStartedAt = opts.now || Date.now();
}

function currentSpeakerId(room) {
  const g = room.game;
  if (!g) return null;
  if (room.phase === 'speaking') return g.order[g.speakerIndex] || null;
  if (room.phase === 'pk_speaking') return g.pk.order[g.speakerIndex] || null;
  return null;
}

function canControlFlow(room, playerId) {
  return isHost(room, playerId) || currentSpeakerId(room) === playerId;
}

function nextSpeaker(room, byId, opts = {}) {
  if (room.phase !== 'speaking' && room.phase !== 'pk_speaking') throw new GameError('現在不是發言階段');
  if (!canControlFlow(room, byId)) throw new GameError('只有房主或目前發言者可以切換');
  const g = room.game;
  const order = room.phase === 'speaking' ? g.order : g.pk.order;
  if (g.speakerIndex < order.length - 1) {
    g.speakerIndex += 1;
    g.turnStartedAt = opts.now || Date.now();
    return { done: false };
  }
  beginVoting(room, opts);
  return { done: true };
}

function startVoting(room, byId, opts = {}) {
  if (room.phase !== 'speaking' && room.phase !== 'pk_speaking') throw new GameError('現在不是發言階段');
  if (!isHost(room, byId)) throw new GameError('只有房主可以提前進入投票');
  beginVoting(room, opts);
}

function beginVoting(room, opts = {}) {
  const g = room.game;
  g.votes = {};
  g.voteStartedAt = opts.now || Date.now();
  room.phase = room.phase === 'pk_speaking' ? 'pk_voting' : 'voting';
}

/** 本輪有投票權的人 */
function eligibleVoters(room) {
  const alive = alivePlayers(room);
  if (room.phase === 'pk_voting' || room.phase === 'pk_speaking') {
    const tied = new Set(room.game.pk.candidates);
    return alive.filter((p) => !tied.has(p.id));
  }
  return alive;
}

/** 可以被投的人 */
function votableTargets(room) {
  const alive = alivePlayers(room);
  if (room.phase === 'pk_voting' || room.phase === 'pk_speaking') {
    const tied = new Set(room.game.pk.candidates);
    return alive.filter((p) => tied.has(p.id));
  }
  return alive;
}

function castVote(room, voterId, targetId, opts = {}) {
  if (room.phase !== 'voting' && room.phase !== 'pk_voting') throw new GameError('現在不是投票階段');
  const voter = getPlayer(room, voterId);
  if (!voter) throw new GameError('你不在這個房間');
  if (!voter.alive) throw new GameError('已出局的玩家不能投票');
  const voters = eligibleVoters(room);
  if (!voters.some((p) => p.id === voterId)) throw new GameError('PK 玩家本輪不能投票');
  if (targetId === 'abstain') {
    if (!room.settings.allowAbstain) throw new GameError('本房間不允許棄票');
  } else {
    if (targetId === voterId) throw new GameError('不能投給自己');
    const targets = votableTargets(room);
    if (!targets.some((p) => p.id === targetId)) throw new GameError(room.phase === 'pk_voting' ? '只能投給 PK 的玩家' : '只能投給還在場上的玩家');
  }
  room.game.votes[voterId] = targetId;
  if (voters.every((p) => room.game.votes[p.id] !== undefined)) {
    return tally(room, opts);
  }
  return null;
}

function endVoting(room, byId, opts = {}) {
  requireHost(room, byId);
  if (room.phase !== 'voting' && room.phase !== 'pk_voting') throw new GameError('現在不是投票階段');
  return tally(room, opts);
}

function buildBreakdown(room) {
  const g = room.game;
  const counts = {};
  const votersOf = {};
  let abstain = 0;
  const notVoted = [];
  for (const v of eligibleVoters(room)) {
    const t = g.votes[v.id];
    if (t === undefined) { notVoted.push(v.id); continue; }
    if (t === 'abstain') { abstain++; continue; }
    counts[t] = (counts[t] || 0) + 1;
    (votersOf[t] = votersOf[t] || []).push(v.id);
  }
  return { counts, votersOf, abstain, notVoted };
}

function tally(room, opts = {}) {
  const g = room.game;
  const isPk = room.phase === 'pk_voting';
  const bd = buildBreakdown(room);
  const candidates = votableTargets(room).map((p) => p.id);
  let max = 0;
  for (const id of candidates) max = Math.max(max, bd.counts[id] || 0);
  const top = max > 0 ? candidates.filter((id) => (bd.counts[id] || 0) === max) : [];

  const base = {
    round: g.round,
    isPk,
    pkCandidates: isPk ? g.pk.candidates.slice() : null,
    breakdown: bd,
    eliminated: null,
    eliminatedRole: null,
    tied: [],
    noEliminationReason: null,
  };

  if (top.length === 1) {
    return eliminate(room, top[0], base, opts);
  }
  if (top.length === 0) {
    base.noEliminationReason = '本輪沒有有效票，無人出局';
    return finishRound(room, base, opts);
  }
  // 平票
  if (!isPk) {
    const tiedSet = new Set(top);
    const others = alivePlayers(room).filter((p) => !tiedSet.has(p.id));
    if (others.length === 0) {
      base.tied = top;
      base.noEliminationReason = '所有在場玩家平票，無人出局';
      return finishRound(room, base, opts);
    }
    // 進入 PK
    g.pk = { candidates: top, order: shuffle(top, opts.rng || Math.random), firstBreakdown: bd };
    g.speakerIndex = 0;
    g.votes = {};
    g.turnStartedAt = opts.now || Date.now();
    room.phase = 'pk_speaking';
    g.pendingTie = { round: g.round, tied: top, breakdown: bd };
    return { type: 'pk', tied: top };
  }
  // PK 再次平票
  base.tied = top;
  base.noEliminationReason = 'PK 再次平票，本輪無人出局';
  return finishRound(room, base, opts);
}

function eliminate(room, targetId, base, opts = {}) {
  const p = getPlayer(room, targetId);
  p.alive = false;
  base.eliminated = targetId;
  base.eliminatedRole = p.role;
  return finishRound(room, base, opts);
}

function checkWinner(room) {
  const alive = alivePlayers(room);
  const uc = alive.filter((p) => p.role === ROLE.UNDERCOVER).length;
  const bl = alive.filter((p) => p.role === ROLE.BLANK).length;
  const cv = alive.filter((p) => p.role === ROLE.CIVILIAN).length;
  const hadBlank = room.players.some((p) => p.role === ROLE.BLANK);
  if (uc === 0 && bl === 0) return { side: 'civilian', reason: hadBlank ? '所有臥底與白板都已出局' : '所有臥底都已出局' };
  if (uc === 0 && bl > 0) return { side: 'blank', reason: '臥底已全部出局，但白板仍存活' };
  if (uc + bl >= cv) return { side: 'undercover', reason: '存活的臥底（含白板）人數已不少於平民' };
  return null;
}

function finishRound(room, base, opts = {}) {
  const g = room.game;
  g.history.push(base);
  g.lastResult = base;
  g.pk = null;
  g.pendingTie = null;
  const w = checkWinner(room);
  if (w) {
    g.winner = w;
    room.phase = 'ended';
  } else {
    room.phase = 'result';
  }
  return { type: 'result', result: base, winner: w };
}

function continueGame(room, byId, opts = {}) {
  requireHost(room, byId);
  if (room.phase !== 'result') throw new GameError('現在不能進入下一輪');
  room.game.round += 1;
  beginSpeaking(room, opts);
}

function backToLobby(room, byId) {
  requireHost(room, byId);
  if (room.phase !== 'ended') throw new GameError('遊戲尚未結束');
  room.phase = 'lobby';
  room.game = null;
  for (const p of room.players) { p.role = null; p.word = null; p.alive = true; }
  // 移除離線玩家
  room.players = room.players.filter((p) => p.connected);
  reseat(room);
  if (!getPlayer(room, room.hostId) && room.players.length) room.hostId = room.players[0].id;
}

function playAgain(room, byId, opts = {}) {
  requireHost(room, byId);
  if (room.phase !== 'ended') throw new GameError('遊戲尚未結束');
  // 移除已離線的玩家再檢查人數
  const online = room.players.filter((p) => p.connected);
  if (online.length >= MIN_PLAYERS) { room.players = online; reseat(room); }
  if (!getPlayer(room, room.hostId) && room.players.length) room.hostId = room.players[0].id;
  room.phase = 'lobby';
  return startGame(room, room.hostId, opts);
}

// ---------------- 給客戶端的狀態（隱藏他人詞語與身分） ----------------
function publicPlayer(room, p, viewerId) {
  const ended = room.phase === 'ended';
  const showRole = ended || (!p.alive && room.settings.revealRoleOnElimination && room.phase !== 'lobby');
  return {
    id: p.id,
    name: p.name,
    seat: p.seat,
    connected: p.connected,
    alive: room.phase === 'lobby' ? true : p.alive,
    isHost: room.hostId === p.id,
    role: showRole ? p.role : null,
    word: ended ? p.word : null,
  };
}

function viewFor(room, viewerId, extra = {}) {
  const g = room.game;
  const me = getPlayer(room, viewerId);
  const inGame = !!g && room.phase !== 'lobby';
  const state = {
    code: room.code,
    phase: room.phase,
    hostId: room.hostId,
    settings: { ...room.settings },
    players: room.players.map((p) => publicPlayer(room, p, viewerId)),
    you: me ? {
      id: me.id,
      name: me.name,
      seat: me.seat,
      isHost: room.hostId === me.id,
      alive: inGame ? me.alive : true,
      word: inGame ? me.word : null,
      isBlank: inGame ? me.role === ROLE.BLANK : false,
      role: inGame && (room.phase === 'ended' || (!me.alive && room.settings.revealRoleOnElimination)) ? me.role : null,
    } : null,
    gameNo: room.gameNo,
    lanUrls: extra.lanUrls || [],
    serverTime: Date.now(),
  };
  if (g && inGame) {
    const voters = (room.phase === 'voting' || room.phase === 'pk_voting') ? eligibleVoters(room) : [];
    state.game = {
      no: g.no,
      round: g.round,
      order: g.order.slice(),
      speakerIndex: g.speakerIndex,
      currentSpeakerId: currentSpeakerId(room),
      turnStartedAt: g.turnStartedAt,
      speakSeconds: room.settings.speakSeconds,
      category: g.pair.category,
      pk: g.pk ? { candidates: g.pk.candidates.slice(), order: g.pk.order.slice(), firstBreakdown: g.pk.firstBreakdown } : null,
      vote: (room.phase === 'voting' || room.phase === 'pk_voting') ? {
        votedCount: voters.filter((p) => g.votes[p.id] !== undefined).length,
        total: voters.length,
        votedIds: voters.filter((p) => g.votes[p.id] !== undefined).map((p) => p.id),
        eligibleIds: voters.map((p) => p.id),
        targetIds: votableTargets(room).map((p) => p.id),
        myVote: me ? (g.votes[me.id] !== undefined ? g.votes[me.id] : null) : null,
      } : null,
      lastResult: (room.phase === 'result' || room.phase === 'ended') ? g.lastResult : null,
      history: g.history,
      winner: room.phase === 'ended' ? g.winner : null,
      reveal: room.phase === 'ended' ? {
        civilianWord: g.pair.civilianWord,
        undercoverWord: g.pair.undercoverWord,
        category: g.pair.category,
      } : null,
    };
  }
  return state;
}

module.exports = {
  MIN_PLAYERS, MAX_PLAYERS, ROLE, ROLE_NAME, DEFAULT_SETTINGS, CATEGORIES,
  GameError, recommendedRoles, validateRoleCounts, shuffle, pairKey, allBuiltinPairs,
  sanitizeCustomPairs, sanitizeSettings, createRoom, addPlayer, cleanNickname,
  kickPlayer, leaveRoom, updateSettings, transferHost, ensureHostOnline,
  buildPool, drawPair, startGame, nextSpeaker, startVoting, castVote, endVoting,
  continueGame, playAgain, backToLobby, checkWinner, viewFor, alivePlayers,
  eligibleVoters, votableTargets, currentSpeakerId, getPlayer, isHost,
};
