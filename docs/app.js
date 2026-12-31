/* 誰是臥底 — 純前端靜態版（GitHub Pages）。
   不用伺服器：同一個房號＋設定＋局數，每支手機用相同的種子亂數算出相同的詞、身分與發言順序。 */
(function () {
  'use strict';

  var MIN_P = 4, MAX_P = 12;
  var DEFAULTS = { p: 10, u: 2, b: 1, g: 1 };
  var STORE_KEY = 'undercover_static_v1';
  var ROLE_NAME = { civilian: '平民', undercover: '臥底', blank: '白板' };

  // ---------- 詞庫 ----------
  var PAIRS = [];
  (function () {
    var C = window.CATEGORIES || {};
    Object.keys(C).forEach(function (cat) {
      C[cat].forEach(function (pair) { PAIRS.push({ cat: cat, a: pair[0], b: pair[1] }); });
    });
  })();

  // ---------- 種子亂數 ----------
  function cyrb128(str) {
    var h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
    for (var i = 0, k; i < str.length; i++) {
      k = str.charCodeAt(i);
      h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
      h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
      h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
      h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
    }
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
    h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
    h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
    h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
    h1 ^= h2 ^ h3 ^ h4; h2 ^= h1; h3 ^= h1; h4 ^= h1;
    return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rngFor(str) { return mulberry32(cyrb128(str)[0]); }
  function shuffle(arr, rng) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // ---------- 遊戲計算 ----------
  function settingsKey(s) { return s.r + '-' + s.p + '-' + s.u + '-' + s.b; }

  function pairForRound(s) {
    // 同一房間依固定順序洗牌詞庫，第 g 局取第 g 組 → 同一房間不重複
    var idx = shuffle(PAIRS.map(function (_, i) { return i; }), rngFor('words-' + settingsKey(s)));
    return PAIRS[idx[(s.g - 1) % idx.length]];
  }

  function computeGame(s) {
    var rng = rngFor('game-' + settingsKey(s) + '-' + s.g);
    var pair = pairForRound(s);
    var swap = rng() < 0.5; // 隨機決定哪一個詞給平民
    var civWord = swap ? pair.b : pair.a;
    var ucWord = swap ? pair.a : pair.b;
    var seats = [];
    for (var i = 1; i <= s.p; i++) seats.push(i);
    var shuffled = shuffle(seats, rng);
    var roles = {};
    shuffled.forEach(function (seat, k) {
      roles[seat] = k < s.u ? 'undercover' : (k < s.u + s.b ? 'blank' : 'civilian');
    });
    // 發言順序：隨機從某一號開始，依座位號碼順時針；白板不首發
    var candidates = seats.filter(function (seat) { return roles[seat] !== 'blank'; });
    var start = candidates[Math.floor(rng() * candidates.length)];
    var order = [];
    for (var k2 = 0; k2 < s.p; k2++) order.push(((start - 1 + k2) % s.p) + 1);
    return { pair: pair, civWord: civWord, ucWord: ucWord, roles: roles, start: start, order: order };
  }

  function wordFor(game, seat) {
    var role = game.roles[seat];
    if (role === 'blank') return null;
    return role === 'undercover' ? game.ucWord : game.civWord;
  }

  // ---------- 同步核對碼 ----------
  // 由 房號＋局數＋人數＋臥底數＋白板數＋本局詞組 決定，所有手機算出同一個碼；不透露詞語內容。
  var SYNC_EMOJIS = ['🍓', '🍊', '🍋', '🍉', '🍇', '🍑', '🍒', '🥝', '🥑', '🌽', '🍩', '🍪', '🧁', '🐱', '🐶', '🐻', '🐼', '🦊', '🐸', '🐙'];
  var SYNC_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  var SYNC_DIGITS = '23456789';
  function pairIndexForRound(s) {
    var idx = shuffle(PAIRS.map(function (_, i) { return i; }), rngFor('words-' + settingsKey(s)));
    return idx[(s.g - 1) % idx.length];
  }
  function syncCode(s) {
    var h = cyrb128('sync-' + s.r + '-' + s.g + '-' + s.p + '-' + s.u + '-' + s.b + '-' + pairIndexForRound(s));
    var emoji = SYNC_EMOJIS[h[0] % SYNC_EMOJIS.length];
    var letter = SYNC_LETTERS[h[1] % SYNC_LETTERS.length];
    var digit = SYNC_DIGITS[h[2] % SYNC_DIGITS.length];
    return { emoji: emoji, text: letter + digit, label: emoji + ' ' + letter + digit };
  }
  function syncPillHtml(s) {
    var c = syncCode(s);
    return '<span class="sync-label">同步核對碼</span><span class="sync-code"><span class="sync-emoji">' + c.emoji + '</span><span class="sync-alnum">' + c.text + '</span></span>';
  }

  function checkWinner(game, out, s) {
    var uc = 0, bl = 0, cv = 0;
    for (var seat = 1; seat <= s.p; seat++) {
      if (out[seat]) continue;
      var r = game.roles[seat];
      if (r === 'undercover') uc++; else if (r === 'blank') bl++; else cv++;
    }
    if (uc === 0 && bl === 0) return { side: 'civilian', reason: s.b > 0 ? '所有臥底與白板都已出局' : '所有臥底都已出局' };
    if (uc === 0 && bl > 0) return { side: 'blank', reason: '臥底已全部出局，但白板仍存活' };
    if (uc + bl >= cv) return { side: 'undercover', reason: '存活的臥底（含白板）人數已不少於平民' };
    return null;
  }

  function validate(p, u, b) {
    if (u < 1) return '臥底至少 1 人';
    if (b < 0 || b > 2) return '白板最多 2 人';
    var cv = p - u - b;
    if (cv < 1) return '平民人數不足，請減少臥底或白板';
    if (u + b >= cv) return '臥底＋白板必須少於平民人數，否則遊戲一開始就結束';
    return null;
  }

  // ---------- 狀態 ----------
  var state = { view: 'home', room: null, seat: null, host: false, revealed: false };
  var forms = {
    create: { p: 10, u: 2, b: 1 },
    join: { p: 10, u: 2, b: 1, g: 1 }
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function clampInt(v, lo, hi, dflt) {
    var n = parseInt(v, 10);
    if (!isFinite(n)) return dflt;
    return Math.max(lo, Math.min(hi, n));
  }

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ room: state.room, seat: state.seat, host: state.host }));
    } catch (e) {}
  }
  function loadSaved() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { return null; }
  }
  function outKey(s) { return 'undercover_out_' + settingsKey(s) + '_' + s.g; }
  function loadOut(s) {
    try { return JSON.parse(localStorage.getItem(outKey(s)) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveOut(s, out) {
    try { localStorage.setItem(outKey(s), JSON.stringify(out)); } catch (e) {}
  }

  // ---------- 就位確認：依房間、局數、座位記住是否已領詞 ----------
  var unlockedMemory = {};
  function unlockPrefix(s) { return 'undercover_unlocked_' + settingsKey(s) + '_'; }
  function unlockKey(s, seat) { return unlockPrefix(s) + s.g + '_' + seat; }
  function isUnlocked() {
    if (!state.room || !state.seat) return false;
    var key = unlockKey(state.room, state.seat);
    if (Object.prototype.hasOwnProperty.call(unlockedMemory, key)) return unlockedMemory[key];
    try { return localStorage.getItem(key) === '1'; } catch (e) { return false; }
  }
  function setUnlocked(unlocked) {
    if (!state.room || !state.seat) return;
    var key = unlockKey(state.room, state.seat);
    unlockedMemory[key] = !!unlocked;
    try {
      if (unlocked) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    } catch (e) {}
  }
  function clearRoomUnlocks(s) {
    var prefix = unlockPrefix(s);
    Object.keys(unlockedMemory).forEach(function (k) { if (k.indexOf(prefix) === 0) delete unlockedMemory[k]; });
    try {
      var keys = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k2 = localStorage.key(i);
        if (k2 && k2.indexOf(prefix) === 0) keys.push(k2);
      }
      keys.forEach(function (k3) { localStorage.removeItem(k3); });
    } catch (e) {}
  }

  var toastTimer = null;
  function toast(msg, isErr) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.toggle('error', !!isErr);
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 2200);
  }

  var confirmCb = null;
  function confirmBox(text, cb, yesLabel) {
    $('confirm-text').textContent = text;
    $('confirm-yes').textContent = yesLabel || '確定';
    confirmCb = cb;
    $('confirm-modal').classList.remove('hidden');
  }

  // ---------- 網址 ----------
  function baseUrl() { return location.origin + location.pathname; }
  function roomQuery(s) { return '?r=' + s.r + '&p=' + s.p + '&u=' + s.u + '&b=' + s.b + '&g=' + s.g; }
  function shareUrl(s) { return baseUrl() + roomQuery(s); }
  function setUrl(s) {
    try { history.replaceState(null, '', s ? roomQuery(s) : location.pathname); } catch (e) {}
  }
  function parseUrl() {
    var q = new URLSearchParams(location.search);
    var r = (q.get('r') || '').replace(/\D/g, '');
    if (!/^\d{4}$/.test(r)) return null;
    var s = {
      r: r,
      p: clampInt(q.get('p'), MIN_P, MAX_P, DEFAULTS.p),
      u: clampInt(q.get('u'), 1, 5, DEFAULTS.u),
      b: clampInt(q.get('b'), 0, 2, DEFAULTS.b),
      g: clampInt(q.get('g'), 1, 9999, DEFAULTS.g)
    };
    if (validate(s.p, s.u, s.b)) { s.u = DEFAULTS.u; s.b = DEFAULTS.b; if (validate(s.p, s.u, s.b)) { s.p = DEFAULTS.p; s.u = DEFAULTS.u; s.b = DEFAULTS.b; } }
    return s;
  }

  // ---------- 畫面 ----------
  var VIEWS = ['home', 'create', 'join', 'seat', 'play'];
  function show(view) {
    state.view = view;
    VIEWS.forEach(function (v) { $('view-' + v).classList.toggle('hidden', v !== view); });
    var chip = $('room-chip');
    if (state.room && (view === 'seat' || view === 'play')) {
      chip.textContent = state.room.r + ' · 第' + state.room.g + '局';
      chip.classList.remove('hidden');
    } else chip.classList.add('hidden');
    hideWord();
    window.scrollTo(0, 0);
  }

  function settingsSummary(s) {
    var cv = s.p - s.u - s.b;
    return s.p + ' 人：' + cv + ' 平民 + ' + s.u + ' 臥底 + ' + s.b + ' 白板';
  }

  // 設定調整器
  function renderSteppers(containerId, f, withRound, summaryId, errId) {
    var rows = [
      { key: 'p', label: '玩家人數', hint: '4–12 人', min: MIN_P, max: MAX_P },
      { key: 'u', label: '臥底人數', hint: '至少 1 人', min: 1, max: 5 },
      { key: 'b', label: '白板人數', hint: '0–2 人', min: 0, max: 2 }
    ];
    if (withRound) rows.push({ key: 'g', label: '第幾局', hint: '房主畫面顯示的局數', min: 1, max: 9999 });
    var html = rows.map(function (row) {
      return '<div class="stepper-row"><div class="stepper-label">' + row.label + '<small>' + row.hint + '</small></div>' +
        '<div class="stepper"><button type="button" data-step="' + row.key + '" data-d="-1" aria-label="減少' + row.label + '">−</button>' +
        '<span class="sv" data-val="' + row.key + '">' + f[row.key] + '</span>' +
        '<button type="button" data-step="' + row.key + '" data-d="1" aria-label="增加' + row.label + '">＋</button></div></div>';
    }).join('');
    var el = $(containerId);
    el.innerHTML = html;
    el.onclick = function (ev) {
      var btn = ev.target.closest('button[data-step]');
      if (!btn) return;
      var key = btn.getAttribute('data-step');
      var d = parseInt(btn.getAttribute('data-d'), 10);
      var row = rows.filter(function (x) { return x.key === key; })[0];
      var nv = f[key] + d;
      if (nv < row.min || nv > row.max) return;
      f[key] = nv;
      if (key === 'p') {
        // 人數改變時套用建議配置
        var rec = recommended(nv);
        f.u = rec.u; f.b = rec.b;
      }
      renderSteppers(containerId, f, withRound, summaryId, errId);
    };
    $(summaryId).textContent = settingsSummary(f) + (withRound ? ' · 第 ' + f.g + ' 局' : '');
    var err = validate(f.p, f.u, f.b);
    $(errId).textContent = err || '';
    $(errId).classList.toggle('hidden', !err);
  }
  function recommended(n) {
    if (n <= 4) return { u: 1, b: 0 };
    if (n <= 6) return { u: 1, b: 1 };
    if (n <= 11) return { u: 2, b: 1 };
    return { u: 3, b: 1 };
  }

  function roomCardHtml(s) {
    var svg = '';
    try { svg = window.QRLocal.toSvg(shareUrl(s)); } catch (e) { svg = ''; }
    return '<div class="room-code-block"><div class="muted small">房號</div><div class="room-code">' + esc(s.r) + '</div></div>' +
      '<div class="settings-line"><b>' + esc(settingsSummary(s)) + '</b> · 第 <b>' + s.g + '</b> 局</div>' +
      '<div class="sync-pill sync-pill-room">' + syncPillHtml(s) + '</div>' +
      '<div class="sync-note">✅ 開局後請大家核對這個碼，一樣就代表玩同一組詞</div>' +
      '<div class="qr-wrap">' + svg + '</div>' +
      '<div class="share-row"><button class="btn btn-ghost" type="button" data-copy>複製邀請連結</button>' +
      (navigator.share ? '<button class="btn btn-ghost" type="button" data-share>分享</button>' : '') + '</div>' +
      '<div class="muted small link-text">' + esc(shareUrl(s)) + '</div>' +
      '<div class="manual-hint">朋友也可以打開同一個網址，按「加入房間」輸入房號 <b>' + esc(s.r) + '</b>。' +
      (s.p !== 10 || s.u !== 2 || s.b !== 1 || s.g !== 1 ? '手動輸入時請把設定改成：<b>' + s.p + ' 人、' + s.u + ' 臥底、' + s.b + ' 白板、第 ' + s.g + ' 局</b>。' : '（預設就是 10 人、2 臥底、1 白板、第 1 局）') +
      '</div>';
  }

  function bindRoomCardActions(container) {
    container.onclick = function (ev) {
      var s = state.room;
      if (!s) return;
      if (ev.target.closest('[data-copy]')) copyText(shareUrl(s));
      else if (ev.target.closest('[data-share]')) {
        navigator.share({ title: '誰是臥底', text: '誰是臥底 房號 ' + s.r, url: shareUrl(s) }).catch(function () {});
      }
    };
  }
  function copyText(text) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta);
      toast(ok ? '已複製邀請連結' : '請長按下方連結手動複製', !ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('已複製邀請連結'); }, fallback);
    } else fallback();
  }

  function renderSeat() {
    var s = state.room;
    $('seat-room-card').innerHTML = roomCardHtml(s);
    var html = '';
    for (var i = 1; i <= s.p; i++) {
      html += '<button class="seat-btn' + (state.seat === i ? ' mine' : '') + '" type="button" data-seat="' + i + '" aria-label="' + i + ' 號"><span class="seat-num">' + i + '</span><span class="seat-unit">號</span></button>';
    }
    if ($('seat-tip-n')) $('seat-tip-n').textContent = s.p;
    $('seat-grid').innerHTML = html;
    show('seat');
  }

  var revealed = false; // 法官揭曉
  function renderPlay() {
    var s = state.room;
    var game = computeGame(s);
    var seat = state.seat;
    $('play-code').textContent = s.r;
    $('play-round').textContent = '第 ' + s.g + ' 局';
    $('me-seat-num').textContent = seat;
    $('play-sync').innerHTML = syncPillHtml(s);
    $('play-sync-meta').textContent = '房號 ' + s.r + ' · 第 ' + s.g + ' 局 · ' + s.p + ' 人';
    var unlocked = isUnlocked();
    $('view-play').classList.toggle('waiting', !unlocked);
    $('ready-card').classList.toggle('hidden', unlocked);
    $('word-card-wrap').classList.toggle('hidden', !unlocked);
    $('order-card').classList.toggle('hidden', !unlocked);
    $('judge-box').classList.toggle('hidden', !unlocked);
    if (!unlocked) {
      $('my-word').textContent = '';
      $('my-word-hint').textContent = '';
      $('order-first').innerHTML = '';
      $('order-list').innerHTML = '';
      $('judge-body').innerHTML = '';
      $('judge-box').open = false;
    } else {
      var w = wordFor(game, seat);
      var mw = $('my-word');
      if (w === null) {
        mw.textContent = '你是白板（沒有詞）';
        mw.classList.add('blank');
        $('my-word-hint').textContent = '仔細聽大家的描述，猜出平民詞';
        document.querySelector('.word-front').classList.add('blank');
      } else {
        mw.textContent = w;
        mw.classList.remove('blank');
        $('my-word-hint').textContent = '描述時不能說出這個詞或其中任何一個字';
        document.querySelector('.word-front').classList.remove('blank');
      }
      var myPos = game.order.indexOf(seat) + 1;
      $('order-first').innerHTML = '從 <b>' + game.start + ' 號</b>開始，依座位號碼順時針發言' +
        '<div class="order-me">🙋 你是 <b>' + seat + ' 號</b>，第 <b>' + myPos + '</b> 位發言' +
        (myPos === 1 ? '（你第一個！）' : '（你前面有 ' + (myPos - 1) + ' 人）') + '</div>';
      $('order-list').innerHTML = game.order.map(function (n, i) {
        return '<span class="order-chip' + (i === 0 ? ' first' : '') + (n === seat ? ' me' : '') + '"><small>' + (i + 1) + '.</small> <b>' + n + '</b>號' + (n === seat ? '<span class="order-you">你</span>' : '') + '</span>';
      }).join('');
    }
    $('btn-next-round').textContent = '開下一局（第 ' + (s.g + 1) + ' 局）';
    $('sync-n').textContent = s.g + 1;
    $('btn-prev-round').disabled = s.g <= 1;
    $('play-room-card').innerHTML = roomCardHtml(s);
    revealed = false;
    if (unlocked) renderJudge(game);
    show('play');
  }

  function renderJudge(game) {
    if (!isUnlocked()) return;
    var s = state.room;
    game = game || computeGame(s);
    var out = loadOut(s);
    var alive = 0;
    var html = '<p class="muted small" style="margin:0 0 8px">由一位法官（通常是房主）記錄：每輪投票後，點出局的玩家號碼。再點一次可以取消。紀錄只存在這支手機上。</p><div class="judge-grid">';
    for (var i = 1; i <= s.p; i++) {
      var o = !!out[i];
      if (!o) alive++;
      html += '<button class="judge-seat' + (o ? ' out' : '') + '" type="button" data-out="' + i + '"><span class="jn">' + i + ' 號</span><small>' + (o ? '已出局' : '存活') + '</small></button>';
    }
    html += '</div>';
    var win = checkWinner(game, out, s);
    html += '<div class="judge-status">存活 ' + alive + ' / ' + s.p + ' 人</div>';
    if (win) {
      var emoji = win.side === 'civilian' ? '🎉' : (win.side === 'undercover' ? '🕵️' : '🃏');
      var title = win.side === 'civilian' ? '平民勝利' : (win.side === 'undercover' ? '臥底勝利' : '白板勝利');
      html += '<div class="winner-box winner-' + win.side + '"><div class="w-emoji">' + emoji + '</div><div class="w-title">' + title + '</div><div class="muted small">' + esc(win.reason) + '</div></div>';
    }
    html += '<div class="judge-actions"><button class="btn btn-ghost" type="button" data-reveal>' + (revealed ? '隱藏身分與詞彙' : '揭曉全部身分與詞彙') + '</button>' +
      '<button class="btn btn-text" type="button" data-reset-out>清除出局紀錄</button></div>';
    if (revealed) {
      html += '<div class="words-reveal" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px">' +
        '<div class="words-reveal-cell"><div class="muted small">平民詞</div><div style="font-size:20px;font-weight:900">' + esc(game.civWord) + '</div></div>' +
        '<div class="words-reveal-cell"><div class="muted small">臥底詞</div><div style="font-size:20px;font-weight:900">' + esc(game.ucWord) + '</div></div></div>';
      html += '<div class="reveal-list">';
      for (var k = 1; k <= s.p; k++) {
        var role = game.roles[k];
        var ww = wordFor(game, k);
        html += '<div class="reveal-item' + (out[k] ? ' out' : '') + '"><div><b>' + k + ' 號</b>' + (out[k] ? ' <span class="muted small">已出局</span>' : '') + '</div>' +
          '<span class="role-pill role-' + role + '">' + ROLE_NAME[role] + '</span><div class="rw">' + (ww === null ? '（沒有詞）' : esc(ww)) + '</div></div>';
      }
      html += '</div>';
    }
    $('judge-body').innerHTML = html;
  }

  // ---------- 詞卡 ----------
  function hideWord() {
    $('word-card').classList.remove('revealed');
    $('word-card').setAttribute('aria-pressed', 'false');
  }
  function showWord() {
    if (!isUnlocked()) return;
    $('word-card').classList.add('revealed');
    $('word-card').setAttribute('aria-pressed', 'true');
  }
  (function bindWordCard() {
    var card = $('word-card');
    var holding = false;
    card.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      holding = true;
      showWord();
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
      card.addEventListener(ev, function () { if (holding) { holding = false; hideWord(); } });
    });
    window.addEventListener('pointerup', function () { if (holding) { holding = false; hideWord(); } });
    card.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    card.addEventListener('click', function (e) { e.preventDefault(); });
    $('btn-toggle-word').addEventListener('click', function () {
      if (card.classList.contains('revealed')) hideWord(); else showWord();
    });
    document.addEventListener('visibilitychange', function () { if (document.hidden) hideWord(); });
    window.addEventListener('pagehide', hideWord);
    window.addEventListener('blur', hideWord);
  })();

  // ---------- 流程 ----------
  function enterRoom(s, opts) {
    opts = opts || {};
    var saved = loadSaved();
    state.room = s;
    state.host = !!opts.host;
    state.seat = null;
    if (saved && saved.room && saved.room.r === s.r && saved.room.p === s.p && saved.seat && saved.seat <= s.p) {
      state.seat = saved.seat;
      if (saved.host) state.host = true;
    }
    if (opts.seat) state.seat = opts.seat;
    setUrl(s);
    save();
    if (state.seat) renderPlay(); else renderSeat();
  }

  function goHome() {
    hideWord();
    state.room = null; state.seat = null;
    setUrl(null);
    renderHome();
  }

  function renderHome() {
    var saved = loadSaved();
    if (saved && saved.room && saved.room.r) {
      $('resume-box').classList.remove('hidden');
      $('btn-resume').textContent = '回到房間 ' + saved.room.r + '（第 ' + saved.room.g + ' 局' + (saved.seat ? '，' + saved.seat + ' 號' : '') + '）';
    } else $('resume-box').classList.add('hidden');
    show('home');
  }

  function randomCode() {
    var n;
    if (window.crypto && crypto.getRandomValues) {
      var a = new Uint32Array(1); crypto.getRandomValues(a); n = a[0] % 10000;
    } else n = Math.floor(Math.random() * 10000);
    return ('000' + n).slice(-4);
  }

  function changeRound(g) {
    var s = state.room;
    if (g < 1) return;
    var forward = g > s.g;
    s.g = g;
    if (forward) setUnlocked(false);
    setUrl(s); save();
    renderPlay();
    toast('已切換到第 ' + g + ' 局');
  }

  // ---------- 事件 ----------
  $('btn-go-create').addEventListener('click', function () {
    renderSteppers('create-settings', forms.create, false, 'create-summary', 'create-error');
    show('create');
  });
  $('btn-go-join').addEventListener('click', function () {
    renderSteppers('join-settings', forms.join, true, 'join-summary', 'join-error');
    show('join');
    setTimeout(function () { $('join-code').focus(); }, 50);
  });
  $('btn-create').addEventListener('click', function () {
    var f = forms.create;
    var err = validate(f.p, f.u, f.b);
    if (err) { toast(err, true); return; }
    var newRoom = { r: randomCode(), p: f.p, u: f.u, b: f.b, g: 1 };
    clearRoomUnlocks(newRoom);
    enterRoom(newRoom, { host: true });
  });
  $('join-code').addEventListener('input', function () { this.value = this.value.replace(/\D/g, '').slice(0, 4); });
  $('btn-join').addEventListener('click', function () {
    var code = $('join-code').value.replace(/\D/g, '');
    if (code.length !== 4) { toast('請輸入 4 位房號', true); return; }
    var f = forms.join;
    var err = validate(f.p, f.u, f.b);
    if (err) { toast(err, true); return; }
    enterRoom({ r: code, p: f.p, u: f.u, b: f.b, g: f.g });
  });
  $('join-code').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('btn-join').click(); });

  $('btn-resume').addEventListener('click', function () {
    var saved = loadSaved();
    if (saved && saved.room) enterRoom(Object.assign({}, saved.room), { seat: saved.seat, host: saved.host });
  });

  document.querySelectorAll('[data-home]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (state.room && state.view === 'play') confirmBox('要離開房間嗎？之後可以從首頁「回到上次的房間」。', goHome, '離開');
      else goHome();
    });
  });

  $('seat-grid').addEventListener('click', function (ev) {
    var btn = ev.target.closest('[data-seat]');
    if (!btn) return;
    state.seat = parseInt(btn.getAttribute('data-seat'), 10);
    setUnlocked(false);
    save();
    renderPlay();
  });

  $('btn-unlock').addEventListener('click', function (ev) {
    if (!state.room || !state.seat) return;
    ev.stopPropagation();
    setUnlocked(true);
    renderPlay();
  });
  bindRoomCardActions($('seat-room-card'));
  bindRoomCardActions($('play-room-card'));

  $('btn-change-seat').addEventListener('click', function () { renderSeat(); });
  $('btn-change-seat-top').addEventListener('click', function () { renderSeat(); });
  $('btn-next-round').addEventListener('click', function () {
    var s = state.room;
    confirmBox('開始第 ' + (s.g + 1) + ' 局？你會拿到新的詞。其他朋友要在自己手機按「切換到第 ' + (s.g + 1) + ' 局」。', function () { changeRound(s.g + 1); }, '開始下一局');
  });
  $('btn-sync-round').addEventListener('click', function () { changeRound(state.room.g + 1); });
  $('btn-prev-round').addEventListener('click', function () { if (state.room.g > 1) changeRound(state.room.g - 1); });

  $('judge-body').addEventListener('click', function (ev) {
    var s = state.room;
    var seatBtn = ev.target.closest('[data-out]');
    if (seatBtn) {
      var n = seatBtn.getAttribute('data-out');
      var out = loadOut(s);
      if (out[n]) delete out[n]; else out[n] = true;
      saveOut(s, out);
      renderJudge();
      return;
    }
    if (ev.target.closest('[data-reveal]')) {
      if (revealed) { revealed = false; renderJudge(); }
      else confirmBox('要揭曉全部人的身分與詞彙嗎？還沒結束的話會劇透！', function () { revealed = true; renderJudge(); }, '揭曉');
      return;
    }
    if (ev.target.closest('[data-reset-out]')) {
      saveOut(s, {});
      renderJudge();
    }
  });

  $('confirm-no').addEventListener('click', function () { $('confirm-modal').classList.add('hidden'); confirmCb = null; });
  $('confirm-yes').addEventListener('click', function () {
    $('confirm-modal').classList.add('hidden');
    var cb = confirmCb; confirmCb = null;
    if (cb) cb();
  });

  $('btn-rules').addEventListener('click', function () { $('rules-modal').classList.remove('hidden'); });
  document.querySelectorAll('[data-close-modal]').forEach(function (b) {
    b.addEventListener('click', function () { b.closest('.modal').classList.add('hidden'); });
  });
  $('rules-modal').addEventListener('click', function (e) { if (e.target === this) this.classList.add('hidden'); });

  // 測試用
  window.UndercoverStatic = { computeGame: computeGame, checkWinner: checkWinner, wordFor: wordFor, pairCount: PAIRS.length, syncCode: syncCode };

  // ---------- 啟動 ----------
  $('word-stats').textContent = '內建 ' + PAIRS.length + ' 組詞 · 純網頁，不需安裝';
  var fromUrl = parseUrl();
  if (fromUrl) enterRoom(fromUrl);
  else renderHome();
})();
