/* 誰是臥底 前端（原生 JS，無任何外部依賴） */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const LS_SESSION = 'uc_session_v1';
  const LS_NICK = 'uc_nickname_v1';

  const ROLE_NAME = { civilian: '平民', undercover: '臥底', blank: '白板' };

  let ws = null;
  let connected = false;
  let state = null;
  let session = loadSession();
  let reconnectDelay = 800;
  let reconnectTimer = null;
  let pingTimer = null;
  let serverInfo = null;
  let wordRevealed = false;
  let wordLocked = false; // 點一下切換的鎖定顯示
  let selectedVote = null;
  let pendingJoinCode = null;
  let lastPhaseKey = '';
  let timerTick = null;
  let clockOffset = 0;

  // ---------- 工具 ----------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function loadSession() {
    try { return JSON.parse(localStorage.getItem(LS_SESSION) || 'null'); } catch (_) { return null; }
  }
  function saveSession(s) {
    session = s;
    try { if (s) localStorage.setItem(LS_SESSION, JSON.stringify(s)); else localStorage.removeItem(LS_SESSION); } catch (_) {}
  }
  let toastTimer = null;
  function toast(msg, isError) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
  }
  function vibrate(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (_) {} }

  function confirmDialog(text, yesLabel) {
    return new Promise((resolve) => {
      const m = $('confirm-modal');
      $('confirm-text').textContent = text;
      $('confirm-yes').textContent = yesLabel || '確定';
      m.classList.remove('hidden');
      const done = (v) => { m.classList.add('hidden'); $('confirm-yes').onclick = null; $('confirm-no').onclick = null; resolve(v); };
      $('confirm-yes').onclick = () => done(true);
      $('confirm-no').onclick = () => done(false);
    });
  }

  function showView(name) {
    for (const v of ['home', 'lobby', 'game']) $('view-' + v).classList.toggle('hidden', v !== name);
  }

  // ---------- WebSocket ----------
  function wsUrl() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + location.host + '/ws';
  }

  function connect() {
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    try { ws = new WebSocket(wsUrl()); } catch (_) { scheduleReconnect(); return; }
    ws.onopen = () => {
      connected = true;
      reconnectDelay = 800;
      $('conn-banner').classList.add('hidden');
      if (session && session.roomCode && session.playerId) {
        sendRaw({ type: 'reconnect', roomCode: session.roomCode, playerId: session.playerId });
      }
      clearInterval(pingTimer);
      pingTimer = setInterval(() => sendRaw({ type: 'ping', t: Date.now() }), 20000);
    };
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch (_) { return; }
      onMessage(msg);
    };
    ws.onclose = () => {
      connected = false;
      clearInterval(pingTimer);
      if (session) $('conn-banner').classList.remove('hidden');
      scheduleReconnect();
    };
    ws.onerror = () => {};
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 1.6, 8000);
  }

  function sendRaw(obj) {
    if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; }
    return false;
  }
  function send(obj) {
    if (!sendRaw(obj)) toast('尚未連上伺服器，請稍候…', true);
  }

  function onMessage(msg) {
    switch (msg.type) {
      case 'joined':
        saveSession({ roomCode: msg.roomCode, playerId: msg.playerId });
        if (msg.reconnected) { /* 靜默 */ }
        history.replaceState(null, '', '/?room=' + msg.roomCode);
        break;
      case 'state':
        state = msg.state;
        clockOffset = Date.now() - (state.serverTime || Date.now());
        render();
        break;
      case 'error':
        toast(msg.message || '操作失敗', true);
        vibrate(60);
        break;
      case 'session_lost':
        saveSession(null);
        state = null;
        toast(msg.reason || '連線階段已失效', true);
        history.replaceState(null, '', '/');
        render();
        break;
      case 'left':
        saveSession(null);
        state = null;
        history.replaceState(null, '', '/');
        render();
        break;
      case 'replaced':
        toast('你的座位已在另一個頁面開啟');
        break;
      default: break;
    }
  }

  // ---------- 伺服器資訊（區網 IP、詞庫統計） ----------
  async function loadInfo() {
    try {
      const r = await fetch('/api/info', { cache: 'no-store' });
      serverInfo = await r.json();
      if (serverInfo.totalPairs) {
        $('word-stats').textContent = '內建詞庫：' + serverInfo.totalPairs + ' 組詞 · ' + serverInfo.categories.length + ' 大類別';
      }
      renderHomeLan();
      if (state) render();
    } catch (_) {}
  }

  function isLocalHost() {
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
  }

  function qrImg(text, alt) {
    return '<img src="/api/qr?text=' + encodeURIComponent(text) + '" alt="' + esc(alt || 'QR Code') + '" width="180" height="180" />';
  }

  function renderHomeLan() {
    const box = $('lan-box');
    if (!serverInfo || !isLocalHost() || !serverInfo.lanUrls || !serverInfo.lanUrls.length) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    $('lan-list').innerHTML = serverInfo.lanUrls.map((u) => '<a href="' + esc(u) + '">' + esc(u) + '</a>').join('');
    $('lan-qr').innerHTML = qrImg(serverInfo.lanUrls[0], '區網網址 QR Code');
  }

  /** 產生分享連結：若房主用 localhost 開啟，改用區網 IP，手機才能掃 */
  function shareUrl(code) {
    let base = location.origin;
    if (isLocalHost() && serverInfo && serverInfo.lanUrls && serverInfo.lanUrls.length) base = serverInfo.lanUrls[0];
    return base + '/?room=' + code;
  }

  // ---------- 首頁 ----------
  function nickname() { return $('nickname').value.trim(); }

  $('btn-create').onclick = () => {
    const n = nickname();
    if (!n) { toast('請先輸入暱稱', true); $('nickname').focus(); return; }
    try { localStorage.setItem(LS_NICK, n); } catch (_) {}
    send({ type: 'create', nickname: n });
  };
  function doJoin() {
    const n = nickname();
    const code = $('join-code').value.trim();
    if (!n) { toast('請先輸入暱稱', true); $('nickname').focus(); return; }
    if (!/^\d{4}$/.test(code)) { toast('請輸入 4 位數房號', true); $('join-code').focus(); return; }
    try { localStorage.setItem(LS_NICK, n); } catch (_) {}
    send({ type: 'join', roomCode: code, nickname: n, playerId: session && session.roomCode === code ? session.playerId : undefined });
  }
  $('btn-join').onclick = doJoin;
  $('join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
  $('join-code').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); });
  $('nickname').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

  // ---------- 規則彈窗 ----------
  $('btn-rules').onclick = () => $('rules-modal').classList.remove('hidden');
  document.querySelectorAll('[data-close-modal]').forEach((b) => b.onclick = () => b.closest('.modal').classList.add('hidden'));
  $('rules-modal').addEventListener('click', (e) => { if (e.target === $('rules-modal')) $('rules-modal').classList.add('hidden'); });

  // ---------- 大廳 ----------
  $('btn-copy-link').onclick = async () => {
    if (!state) return;
    const url = shareUrl(state.code);
    try { await navigator.clipboard.writeText(url); toast('已複製邀請連結'); }
    catch (_) {
      const ta = document.createElement('textarea'); ta.value = url; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('已複製邀請連結'); } catch (__) { toast(url); }
      ta.remove();
    }
  };
  if (navigator.share) $('btn-share').classList.remove('hidden');
  $('btn-share').onclick = () => {
    if (!state) return;
    navigator.share({ title: '誰是臥底', text: '來玩誰是臥底！房號 ' + state.code, url: shareUrl(state.code) }).catch(() => {});
  };

  async function leaveRoom() {
    if (!(await confirmDialog('確定要離開房間嗎？', '離開'))) return;
    send({ type: 'leave' });
    saveSession(null);
    state = null;
    history.replaceState(null, '', '/');
    render();
  }
  $('btn-leave-lobby').onclick = leaveRoom;

  $('btn-start').onclick = () => send({ type: 'start' });

  function renderLobby() {
    const s = state;
    $('lobby-code').textContent = s.code;
    const url = shareUrl(s.code);
    $('lobby-qr').innerHTML = qrImg(url, '加入房間 QR Code');
    $('lobby-link').textContent = url;
    const lan = $('lobby-lan');
    if (isLocalHost() && s.lanUrls && s.lanUrls.length) {
      lan.classList.remove('hidden');
      lan.innerHTML = '📶 你目前用 localhost 開啟。同一個 Wi-Fi 的手機請連：<br>' + s.lanUrls.map((u) => '<b>' + esc(u) + '</b>').join('<br>') + '<br>或直接掃描上方 QR Code。';
    } else lan.classList.add('hidden');

    const n = s.players.length;
    $('lobby-count').textContent = n + ' / ' + s.settings.maxPlayers;
    const isHost = s.you && s.you.isHost;
    $('lobby-players').innerHTML = s.players.map((p) => {
      const tags = [];
      if (p.isHost) tags.push('<span class="tag tag-host">👑 房主</span>');
      if (s.you && p.id === s.you.id) tags.push('<span class="tag tag-me">我</span>');
      if (!p.connected) tags.push('<span class="tag tag-off">離線</span>');
      return '<div class="player' + (s.you && p.id === s.you.id ? ' is-me' : '') + (p.connected ? '' : ' is-offline') + '">' +
        '<span class="seat">' + p.seat + '</span><span class="pname">' + esc(p.name) + '</span>' +
        '<span class="ptags">' + tags.join('') + '</span></div>';
    }).join('');

    const need = Math.max(0, 4 - n);
    $('lobby-wait').textContent = need > 0 ? '還差 ' + need + ' 人' : (isHost ? '可以開始了' : '等待房主開始');
    const startBtn = $('btn-start');
    startBtn.classList.toggle('hidden', !isHost);
    startBtn.disabled = n < 4;
    startBtn.textContent = n < 4 ? '至少需要 4 人（目前 ' + n + ' 人）' : '開始遊戲（' + n + ' 人）';
    renderSettings();
  }

  function roleError(n, uc, bl) {
    if (n < 4) return '';
    const civ = n - uc - bl;
    if (civ < 1) return '平民人數不足';
    if (uc + bl >= civ) return '臥底＋白板必須少於平民';
    return '';
  }

  function renderSettings() {
    const s = state;
    const st = s.settings;
    const isHost = s.you && s.you.isHost;
    const n = s.players.length;
    $('settings-lock').textContent = isHost ? '只有你（房主）可以修改' : '由房主設定';
    const dis = isHost ? '' : 'disabled';
    const civ = Math.max(0, n - st.undercoverCount - st.blankCount);
    const err = roleError(n, st.undercoverCount, st.blankCount);
    const body = $('settings-body');
    body.innerHTML =
      row('臥底人數', '拿到相似但不相同詞的人', stepper('undercoverCount', st.undercoverCount, 1, 5, dis)) +
      row('白板人數', '沒有詞的人（0–2）', stepper('blankCount', st.blankCount, 0, 2, dis)) +
      '<div class="role-summary' + (err ? ' warn' : '') + '">目前 ' + n + ' 人：平民 <b>' + civ + '</b> · 臥底 <b>' + st.undercoverCount + '</b> · 白板 <b>' + st.blankCount + '</b>' +
      (err ? '　⚠️ ' + esc(err) : '') + '</div>' +
      '<div class="muted small" style="margin-top:6px">10 人局建議：7 平民 + 2 臥底 + 1 白板</div>';
    body.classList.toggle('settings-readonly', !isHost);
    if (!isHost) return;
    body.querySelectorAll('[data-step]').forEach((b) => {
      b.onclick = () => {
        const key = b.dataset.step;
        const patch = {}; patch[key] = st[key] + Number(b.dataset.delta);
        send({ type: 'settings', settings: patch });
      };
    });
  }
  function rowInner(label, desc, ctrl) {
    return '<div><div class="slabel">' + label + '</div><div class="sdesc">' + desc + '</div></div>' + ctrl;
  }
  function row(label, desc, ctrl) { return '<div class="setting-row">' + rowInner(label, desc, ctrl) + '</div>'; }
  function stepper(key, val, min, max, dis) {
    return '<div class="stepper"><button type="button" data-step="' + key + '" data-delta="-1" ' + (dis || (val <= min ? 'disabled' : '')) + ' aria-label="減少">−</button>' +
      '<span class="sval">' + val + '</span>' +
      '<button type="button" data-step="' + key + '" data-delta="1" ' + (dis || (val >= max ? 'disabled' : '')) + ' aria-label="增加">＋</button></div>';
  }
  function toggle(key, on, dis) {
    return '<label class="switch"><input type="checkbox" data-toggle="' + key + '" ' + (on ? 'checked' : '') + ' ' + dis + ' /><span class="slider"></span></label>';
  }

  // ---------- 秘密詞卡 ----------
  const wordCard = $('word-card');
  function setReveal(v) {
    wordRevealed = v;
    wordCard.classList.toggle('revealed', v || wordLocked);
    wordCard.setAttribute('aria-pressed', String(v || wordLocked));
  }
  wordCard.addEventListener('pointerdown', (e) => { e.preventDefault(); setReveal(true); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => wordCard.addEventListener(ev, () => setReveal(false)));
  wordCard.addEventListener('contextmenu', (e) => e.preventDefault());
  $('btn-toggle-word').onclick = () => { wordLocked = !wordLocked; setReveal(false); $('btn-toggle-word').textContent = wordLocked ? '🔒 隱藏我的詞' : '點一下切換顯示／隱藏'; };
  document.addEventListener('visibilitychange', () => { if (document.hidden) { wordLocked = false; setReveal(false); $('btn-toggle-word').textContent = '點一下切換顯示／隱藏'; } });

  function renderWordCard() {
    const you = state.you;
    const front = wordCard.querySelector('.word-front');
    if (you && you.isBlank) {
      front.classList.add('blank');
      $('my-word').textContent = '你是白板';
      $('my-word').classList.add('blank');
      $('my-word-hint').textContent = '你沒有詞，仔細聽大家的描述，假裝自己知道！';
    } else {
      front.classList.remove('blank');
      $('my-word').textContent = you && you.word ? you.word : '？';
      $('my-word').classList.remove('blank');
      $('my-word-hint').textContent = '描述時不能說出這個詞或其中任何一個字';
    }
  }

  // ---------- 遊戲畫面 ----------
  function playerById(id) { return state.players.find((p) => p.id === id); }
  function nameOf(id) { const p = playerById(id); return p ? p.seat + '號 ' + p.name : '？'; }
  function shortName(id) { const p = playerById(id); return p ? p.name : '？'; }

  function renderGamePlayers(opts) {
    opts = opts || {};
    const s = state, g = s.game;
    const alive = s.players.filter((p) => p.alive).length;
    $('alive-count').textContent = '存活 ' + alive + ' / ' + s.players.length;
    const cur = g ? g.currentSpeakerId : null;
    const vote = g ? g.vote : null;
    const pkSet = new Set(g && g.pk ? g.pk.candidates : []);
    $('game-players').innerHTML = s.players.map((p) => {
      const tags = [];
      if (p.isHost) tags.push('<span class="tag tag-host">👑</span>');
      if (s.you && p.id === s.you.id) tags.push('<span class="tag tag-me">我</span>');
      if (!p.connected) tags.push('<span class="tag tag-off">離線</span>');
      if (!p.alive) tags.push('<span class="tag tag-out">出局</span>');
      if (p.alive && p.id === cur) tags.push('<span class="tag tag-turn">發言中</span>');
      if (p.alive && pkSet.has(p.id)) tags.push('<span class="tag tag-pk">PK</span>');
      if (vote && vote.votedIds.includes(p.id)) tags.push('<span class="tag tag-voted">已投票</span>');
      if (p.role && s.phase !== 'ended') tags.push('<span class="tag role-' + p.role + '">' + ROLE_NAME[p.role] + '</span>');
      let cls = 'player';
      if (s.you && p.id === s.you.id) cls += ' is-me';
      if (p.alive && p.id === cur) cls += ' is-turn';
      if (!p.alive) cls += ' is-out';
      if (!p.connected) cls += ' is-offline';
      let attrs = '';
      if (opts.voteMode) {
        const canVote = opts.canVote && p.alive && opts.targetIds.includes(p.id) && p.id !== s.you.id;
        if (canVote) { cls += ' votable'; attrs = ' data-vote="' + esc(p.id) + '" role="button" tabindex="0"'; }
        else cls += ' disabled-vote';
        if (selectedVote === p.id || (vote && vote.myVote === p.id)) cls += ' selected';
      }
      return '<div class="' + cls + '"' + attrs + '><span class="seat">' + p.seat + '</span><span class="pname">' + esc(p.name) + '</span><span class="ptags">' + tags.join('') + '</span></div>';
    }).join('');
  }

  function renderPhaseBar() {
    const ph = state.phase;
    const step = (ph === 'speaking' || ph === 'pk_speaking') ? 'speak' : (ph === 'voting' || ph === 'pk_voting') ? 'vote' : 'result';
    const order = ['speak', 'vote', 'result'];
    document.querySelectorAll('.phase-step').forEach((el) => {
      const i = order.indexOf(el.dataset.step), j = order.indexOf(step);
      el.classList.toggle('active', i === j);
      el.classList.toggle('done', i < j);
    });
    const g = state.game;
    $('round-label').textContent = '第 ' + (g ? g.round : 1) + ' 輪' + (state.gameNo > 1 ? '　·　第 ' + state.gameNo + ' 局' : '');
    const labels = { speaking: '發言階段', pk_speaking: 'PK 發言', voting: '投票階段', pk_voting: 'PK 投票', result: '本輪結果', ended: '遊戲結束' };
    $('phase-label').textContent = labels[ph] || '';
  }

  function orderHtml(order, idx) {
    return '<div class="order-list">' + order.map((id, i) => {
      const cls = i < idx ? ' done' : i === idx ? ' now' : '';
      return '<span class="order-item' + cls + '"><span class="n">' + (i + 1) + '.</span>' + esc(shortName(id)) + '</span>';
    }).join('') + '</div>';
  }

  function timerHtml(g) {
    if (!g.speakSeconds) return '';
    return '<div class="timer"><div class="timer-bar"><div class="timer-fill" id="timer-fill"></div></div><div class="timer-text" id="timer-text"></div></div>';
  }
  function updateTimer() {
    const fill = $('timer-fill');
    if (!fill || !state || !state.game || !state.game.speakSeconds) return;
    const g = state.game;
    const now = Date.now() - clockOffset;
    const elapsed = Math.max(0, (now - g.turnStartedAt) / 1000);
    const left = Math.max(0, g.speakSeconds - elapsed);
    fill.style.width = (left / g.speakSeconds * 100) + '%';
    fill.classList.toggle('low', left <= 10);
    $('timer-text').textContent = left > 0 ? '剩餘 ' + Math.ceil(left) + ' 秒' : '⏰ 時間到';
  }

  function renderStage() {
    const s = state, g = s.game;
    const stage = $('stage');
    const isHost = s.you && s.you.isHost;
    const meAlive = s.you && s.you.alive;
    let html = '';

    if (s.phase === 'speaking' || s.phase === 'pk_speaking') {
      const isPk = s.phase === 'pk_speaking';
      const order = isPk ? g.pk.order : g.order;
      const curId = g.currentSpeakerId;
      const cur = playerById(curId);
      const isMyTurn = s.you && curId === s.you.id;
      const isLast = g.speakerIndex >= order.length - 1;
      if (isPk) html += '<div class="pk-banner">⚔️ 平票 PK！由 <b>' + g.pk.candidates.map((id) => esc(shortName(id))).join('、') + '</b> 再次描述</div>';
      html += '<div class="stage-card">' +
        '<div class="speaker-now"><div class="big-seat">' + (cur ? cur.seat : '?') + '</div><div style="min-width:0">' +
        '<div class="muted small">現在輪到</div><div class="sname">' + esc(cur ? cur.name : '') + (isMyTurn ? ' <span class="you-turn">（你）</span>' : '') + '</div></div></div>' +
        '<p class="muted small" style="margin:10px 0 0">' + (isMyTurn ? '請用一句話描述你的詞，說完後按下方按鈕。' : '請聽 ' + esc(cur ? cur.name : '') + ' 的描述。') + '描述不能包含詞語本身或其中任何一個字。</p>' +
        timerHtml(g) +
        orderHtml(order, g.speakerIndex) +
        '<div class="stage-actions">';
      if (isHost || isMyTurn) {
        html += '<button class="btn btn-accent btn-lg" id="btn-next" type="button">' + (isLast ? '全部發言完畢，開始投票' : '下一位發言 →') + '</button>';
      } else {
        html += '<div class="muted small center">等待發言結束…（房主或目前發言者可按「下一位」）</div>';
      }
      if (isHost && !isLast) html += '<button class="btn btn-ghost" id="btn-skip-vote" type="button">直接進入投票</button>';
      html += '</div></div>';
      stage.innerHTML = html;
      const nx = $('btn-next'); if (nx) nx.onclick = () => send({ type: 'next_speaker' });
      const sv = $('btn-skip-vote'); if (sv) sv.onclick = () => send({ type: 'start_voting' });
      renderGamePlayers();
      updateTimer();
      return;
    }

    if (s.phase === 'voting' || s.phase === 'pk_voting') {
      const v = g.vote;
      const isPk = s.phase === 'pk_voting';
      const canVote = meAlive && v.eligibleIds.includes(s.you.id);
      const myVote = v.myVote;
      if (isPk) html += '<div class="pk-banner">⚔️ PK 投票：只能投給 <b>' + g.pk.candidates.map((id) => esc(shortName(id))).join('、') + '</b></div>';
      html += '<div class="stage-card"><h3 class="stage-title">🗳️ ' + (isPk ? 'PK 投票' : '投票') + '</h3>';
      if (!meAlive) html += '<p class="muted">你已出局，請安靜觀戰。</p>';
      else if (!canVote) html += '<p class="muted">你是 PK 玩家，本輪不用投票，等待其他人投票。</p>';
      else if (myVote) html += '<p>你已投票' + (myVote === 'abstain' ? '：<b>棄票</b>' : '給 <b>' + esc(nameOf(myVote)) + '</b>') + '。可以重新點選更改。</p>';
      else html += '<p class="muted">點選下方玩家，選出你認為的臥底（不能投自己）。</p>';
      html += '<div class="vote-progress"><span>已投票 ' + v.votedCount + ' / ' + v.total + '</span></div>' +
        '<div class="progress"><div style="width:' + (v.total ? (v.votedCount / v.total * 100) : 0) + '%"></div></div>';
      if (canVote && s.settings.allowAbstain) {
        html += '<div class="stage-actions"><button class="btn ' + (myVote === 'abstain' ? 'btn-accent' : 'btn-ghost') + '" id="btn-abstain" type="button">棄票</button></div>';
      }
      if (isHost) html += '<div class="stage-actions"><button class="btn btn-ghost" id="btn-end-vote" type="button">房主：結束投票並開票（' + v.votedCount + '/' + v.total + '）</button></div>';
      html += '</div>';
      stage.innerHTML = html;
      renderGamePlayers({ voteMode: true, canVote, targetIds: v.targetIds });
      $('game-players').querySelectorAll('[data-vote]').forEach((el) => {
        el.onclick = () => { selectedVote = el.dataset.vote; send({ type: 'vote', targetId: el.dataset.vote }); vibrate(20); };
      });
      const ab = $('btn-abstain'); if (ab) ab.onclick = () => send({ type: 'vote', targetId: 'abstain' });
      const ev = $('btn-end-vote'); if (ev) ev.onclick = async () => {
        if (v.votedCount < v.total && !(await confirmDialog('還有 ' + (v.total - v.votedCount) + ' 人未投票，確定要提前開票嗎？未投票者視為棄票。', '開票'))) return;
        send({ type: 'end_voting' });
      };
      return;
    }

    if (s.phase === 'result') {
      html += resultHtml(g.lastResult);
      if (isHost) html += '<div class="stage-actions"><button class="btn btn-accent btn-lg" id="btn-continue" type="button">進入第 ' + (g.round + 1) + ' 輪發言 →</button></div>';
      else html += '<p class="muted center">等待房主進入下一輪…</p>';
      stage.innerHTML = '<div class="stage-card">' + html + '</div>';
      const c = $('btn-continue'); if (c) c.onclick = () => send({ type: 'continue' });
      renderGamePlayers();
      return;
    }

    if (s.phase === 'ended') {
      stage.innerHTML = '<div class="stage-card">' + endHtml() + '</div>';
      const pa = $('btn-again'); if (pa) pa.onclick = () => send({ type: 'play_again' });
      const bl = $('btn-back-lobby'); if (bl) bl.onclick = () => send({ type: 'back_lobby' });
      renderGamePlayers();
      return;
    }
  }

  function breakdownHtml(bd, candidatesTop) {
    const ids = Object.keys(bd.counts);
    const max = Math.max(1, ...ids.map((id) => bd.counts[id]));
    const totalVotes = ids.reduce((a, id) => a + bd.counts[id], 0);
    let html = '<div class="breakdown">';
    const sorted = ids.sort((a, b) => bd.counts[b] - bd.counts[a]);
    for (const id of sorted) {
      const c = bd.counts[id];
      const from = (bd.votersOf[id] || []).map(shortName).join('、');
      html += '<div class="bd-row' + (candidatesTop && candidatesTop.includes(id) ? ' top' : '') + '"><div class="bd-name">' + esc(nameOf(id)) + '</div>' +
        '<div class="bd-bar"><div style="width:' + (c / Math.max(max, totalVotes ? max : 1) * 100) + '%"></div></div>' +
        '<div class="bd-votes">' + c + ' 票</div>' +
        (from ? '<div class="bd-from">投票者：' + esc(from) + '</div>' : '') + '</div>';
    }
    if (!ids.length) html += '<div class="muted small">沒有有效票</div>';
    html += '</div>';
    const extra = [];
    if (bd.abstain) extra.push('棄票 ' + bd.abstain);
    if (bd.notVoted && bd.notVoted.length) extra.push('未投票 ' + bd.notVoted.length + '（' + bd.notVoted.map(shortName).join('、') + '）');
    if (extra.length) html += '<div class="muted small" style="margin-top:6px">' + esc(extra.join(' · ')) + '</div>';
    return html;
  }

  function resultHtml(r) {
    if (!r) return '';
    let html = '';
    if (r.eliminated) {
      const p = playerById(r.eliminated);
      html += '<div class="elim-box"><div class="muted small">' + (r.isPk ? 'PK 結果 · ' : '') + '本輪出局</div><div class="elim-name">' + esc(p ? p.seat + '號 ' + p.name : '') + '</div>' +
        (r.eliminatedRole && state.settings.revealRoleOnElimination ? '<div class="role-pill role-' + r.eliminatedRole + '">' + ROLE_NAME[r.eliminatedRole] + '</div>' : '<div class="muted small">身分未公開</div>') + '</div>';
    } else {
      html += '<div class="elim-box none"><div class="muted small">本輪結果</div><div class="elim-name">無人出局</div><div class="muted small">' + esc(r.noEliminationReason || '') + '</div></div>';
    }
    html += '<div class="muted small">' + (r.isPk ? 'PK 投票結果' : '投票結果') + '</div>';
    const top = r.eliminated ? [r.eliminated] : r.tied;
    html += breakdownHtml(r.breakdown, top);
    return html;
  }

  function endHtml() {
    const s = state, g = s.game;
    const w = g.winner || { side: 'civilian', reason: '' };
    const emoji = { civilian: '🎉', undercover: '🕵️', blank: '🃏' }[w.side];
    const title = { civilian: '平民勝利！', undercover: '臥底勝利！', blank: '白板勝利！' }[w.side];
    const isHost = s.you && s.you.isHost;
    let html = '<div class="winner-box winner-' + w.side + '"><div class="w-emoji">' + emoji + '</div><div class="w-title">' + title + '</div><div class="muted">' + esc(w.reason) + '</div></div>';
    if (g.reveal) {
      html += '<div class="words-reveal"><div class="wr"><div class="muted small">平民詞</div><div class="w">' + esc(g.reveal.civilianWord) + '</div></div>' +
        '<div class="wr"><div class="muted small">臥底詞</div><div class="w">' + esc(g.reveal.undercoverWord) + '</div></div></div>' +
        '<div class="muted small center">類別：' + esc(g.reveal.category) + '</div>';
    }
    html += '<div class="table-wrap"><table class="reveal-table"><thead><tr><th>座位</th><th>玩家</th><th>身分</th><th>詞語</th><th>狀態</th></tr></thead><tbody>' +
      s.players.map((p) => '<tr><td>' + p.seat + '</td><td class="name">' + esc(p.name) + (s.you && p.id === s.you.id ? ' <span class="tag tag-me">我</span>' : '') + '</td>' +
        '<td><span class="role-pill role-' + p.role + '" style="margin:0">' + (ROLE_NAME[p.role] || '') + '</span></td>' +
        '<td>' + (p.role === 'blank' ? '<span class="muted">（無）</span>' : esc(p.word || '')) + '</td>' +
        '<td>' + (p.alive ? '存活' : '出局') + '</td></tr>').join('') +
      '</tbody></table></div>';
    if (g.lastResult) html += '<details class="history" style="margin-top:10px"><summary>最後一輪投票</summary>' + resultHtml(g.lastResult) + '</details>';
    if (isHost) html += '<div class="stage-actions"><button class="btn btn-accent btn-lg" id="btn-again" type="button">🔁 再來一局</button><button class="btn btn-ghost" id="btn-back-lobby" type="button">回到大廳調整設定</button></div>';
    else html += '<p class="muted center">等待房主開始下一局…</p>';
    return html;
  }

  function renderHistory() {
    const g = state.game;
    const box = $('history-box');
    if (!g || !g.history || !g.history.length) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    $('history-list').innerHTML = g.history.map((h) => {
      const who = h.eliminated ? esc(nameOf(h.eliminated)) + ' 出局' + (h.eliminatedRole && state.settings.revealRoleOnElimination ? '（' + ROLE_NAME[h.eliminatedRole] + '）' : '') : '無人出局';
      const votes = Object.keys(h.breakdown.counts).sort((a, b) => h.breakdown.counts[b] - h.breakdown.counts[a]).map((id) => esc(shortName(id)) + ' ' + h.breakdown.counts[id]).join('、');
      return '<div class="history-item"><b>第 ' + h.round + ' 輪' + (h.isPk ? ' PK' : '') + '</b>：' + who + (votes ? '<div class="muted small">' + votes + '</div>' : '') + '</div>';
    }).join('');
  }

  // ---------- 總渲染 ----------
  function render() {
    const chip = $('room-chip');
    if (!state || !state.you) {
      chip.classList.add('hidden');
      showView('home');
      renderHomeLan();
      return;
    }
    chip.classList.remove('hidden');
    chip.textContent = '房號 ' + state.code;
    if (state.phase === 'lobby') {
      showView('lobby');
      renderLobby();
      wordLocked = false;
      return;
    }
    showView('game');
    const key = state.phase + ':' + (state.game ? state.game.round : 0) + ':' + state.gameNo;
    if (key !== lastPhaseKey) {
      lastPhaseKey = key;
      selectedVote = null;
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (state.phase === 'voting' || state.phase === 'pk_voting') vibrate(30);
    }
    $('word-card-wrap').classList.toggle('hidden', state.phase === 'ended');
    renderWordCard();
    renderPhaseBar();
    renderStage();
    renderHistory();
  }

  // ---------- 啟動 ----------
  try { const n = localStorage.getItem(LS_NICK); if (n) $('nickname').value = n; } catch (_) {}
  const params = new URLSearchParams(location.search);
  const roomParam = params.get('room');
  if (roomParam && /^\d{4}$/.test(roomParam)) {
    $('join-code').value = roomParam;
    pendingJoinCode = roomParam;
  }
  if (session && roomParam && session.roomCode !== roomParam) {
    // 掃了別的房間的 QR Code：保留暱稱，讓使用者自行加入
  }
  connect();
  loadInfo();
  timerTick = setInterval(updateTimer, 500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && (!ws || ws.readyState > 1)) { reconnectDelay = 300; connect(); } });
  window.addEventListener('online', () => { reconnectDelay = 300; connect(); });
  window.addEventListener('pageshow', () => { if (!ws || ws.readyState > 1) connect(); });
})();
