(function () {
  'use strict';

  var CFG = window.APP_CONFIG || {};
  var TOKEN_KEY = 'kuji_session';
  var STATE_KEY = 'kuji_oauth_state';
  var RETURN_KEY = 'kuji_return_hash';
  // 導回網址：目前頁面去掉 query、hash 與 index.html，需與 Discord 後台登記的一致
  var REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, '');

  var STATUS = {
    upcoming: { label: '尚未開始', cls: 'st-upcoming' },
    open: { label: '進行中', cls: 'st-open' },
    ended: { label: '已結束', cls: 'st-ended' },
    closed: { label: '已關閉', cls: 'st-closed' },
  };

  var ACTION_LABELS = {
    'draw': '抽獎',
    'event.create': '建立活動',
    'event.migrate': '舊資料轉換',
    'event.update': '修改活動資訊',
    'event.close': '手動關閉活動',
    'event.reopen': '重新開放活動',
    'event.setRoles': '設定參加身分組',
    'eventAdmin.save': '設定活動管理員',
    'defaultAdmin.save': '設定預設管理員',
    'prize.create': '新增獎品',
    'prize.update': '修改獎品',
    'prize.delete': '刪除獎品',
    'draw.delete': '刪除抽獎紀錄',
    'draws.reset': '全部重來',
    'draws.reset.item': '全部重來（單筆）',
    'session.revoke': '撤銷登入憑證',
    'session.revokeUser': '撤銷某人的全部登入',
    'sessionAdmin.save': '設定登入管理員',
  };

  var state = { me: null, isOwner: false, route: null, ev: null, admin: null, owner: null, adminTab: null, settingsTab: 'create' };

  /* ================= 小工具 ================= */

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function safeImg(url) {
    return /^https:\/\/[^\s"'<>\\]+$/i.test(url || '') ? url : '';
  }

  function fmtTime(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString('zh-TW', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  /** ISO → datetime-local 輸入框的值（使用者本地時區） */
  function toLocalInput(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    var pad = function (n) { return ('0' + n).slice(-2); };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function fromLocalInput(v) {
    var d = new Date(v);
    return isNaN(d) ? '' : d.toISOString();
  }

  function showView(name) {
    ['loading', 'login', 'events', 'event', 'settings', 'sessions'].forEach(function (v) {
      $('view-' + v).classList.toggle('hidden', v !== name);
    });
  }

  var toastTimer;
  function toast(msg, isError) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.toggle('error', !!isError);
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 3500);
  }

  /** 自製確認視窗；buttons: [{label, value, cls}]，回傳 Promise<value|null> */
  function ask(msg, buttons) {
    return new Promise(function (resolve) {
      $('modal-msg').textContent = msg;
      var box = $('modal-actions');
      box.innerHTML = '';
      buttons.concat([{ label: '取消', value: null, cls: 'btn-ghost' }]).forEach(function (b) {
        var el = document.createElement('button');
        el.className = 'btn ' + (b.cls || '');
        el.textContent = b.label;
        el.onclick = function () { $('modal').classList.add('hidden'); resolve(b.value); };
        box.appendChild(el);
      });
      $('modal').classList.remove('hidden');
    });
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function statusBadge(status) {
    var s = STATUS[status] || STATUS.closed;
    return '<span class="badge ' + s.cls + '">' + s.label + '</span>';
  }

  function permBadges(a) {
    if (a.isOwner) return '<span class="badge b-owner">擁有者</span>';
    return (a.canPrize ? '<span class="badge b-prize">獎項</span>' : '') +
      (a.canAccess ? '<span class="badge b-access">權限</span>' : '');
  }

  function adminsInline(admins) {
    return admins.map(function (a) {
      return '<span class="admin-chip">' + esc(a.name || a.discordId) + ' ' + permBadges(a) + '</span>';
    }).join('');
  }

  /* ================= 登入（Discord OAuth2 authorization code） ================= */

  function getToken() {
    var t = localStorage.getItem(TOKEN_KEY);
    if (!t) return null;
    try {
      var b64 = t.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
      var payload = JSON.parse(decodeURIComponent(escape(atob(b64))));
      if (payload.exp < Date.now() + 60000) return null;
    } catch (e) { return null; }
    return t;
  }

  function startLogin(forceConsent) {
    var arr = new Uint8Array(16);
    crypto.getRandomValues(arr);
    var st = Array.prototype.map.call(arr, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    sessionStorage.setItem(STATE_KEY, st);
    if (location.hash && location.hash.length > 2) sessionStorage.setItem(RETURN_KEY, location.hash);
    var params = new URLSearchParams({
      client_id: CFG.DISCORD_CLIENT_ID,
      response_type: 'code',
      redirect_uri: REDIRECT_URI,
      scope: 'identify guilds.members.read',
      state: st,
      prompt: forceConsent === true ? 'consent' : 'none',
    });
    location.href = 'https://discord.com/oauth2/authorize?' + params.toString();
  }

  /** 處理 Discord 導回來的 ?code=...&state=... */
  function handleOAuthCallback() {
    var q = new URLSearchParams(location.search);
    if (!q.has('code') && !q.has('error')) return false;

    var returnHash = sessionStorage.getItem(RETURN_KEY) || '#/';
    sessionStorage.removeItem(RETURN_KEY);
    history.replaceState(null, '', REDIRECT_URI + returnHash); // 清掉網址上的 code
    var expected = sessionStorage.getItem(STATE_KEY);
    sessionStorage.removeItem(STATE_KEY);

    // prompt=none 失敗（尚未授權、瀏覽器沒登入 Discord 等）→ 改用會顯示畫面的方式重試一次
    if (q.has('error') && q.get('error') !== 'access_denied' && expected && q.get('state') === expected &&
        !sessionStorage.getItem('kuji_consent_retry')) {
      sessionStorage.setItem('kuji_consent_retry', '1');
      startLogin(true);
      return true;
    }
    sessionStorage.removeItem('kuji_consent_retry');
    if (q.has('error')) { showLogin('已取消 Discord 授權'); return true; }
    if (!expected || q.get('state') !== expected) { showLogin('登入驗證失敗，請重新登入'); return true; }

    showView('loading');
    post({ action: 'login', payload: { code: q.get('code'), redirectUri: REDIRECT_URI } })
      .then(function (data) {
        localStorage.setItem(TOKEN_KEY, data.token);
        boot();
      })
      .catch(function (e) { showLogin(e.message); });
    return true;
  }

  function showLogin(msg) {
    state.me = null;
    $('userbox').classList.add('hidden');
    $('login-msg').textContent = msg || '';
    showView('login');
  }

  function logout(msg) {
    localStorage.removeItem(TOKEN_KEY);
    showLogin(typeof msg === 'string' ? msg : '');
  }

  /* ================= API ================= */

  function post(body) {
    return fetch(CFG.API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // 避免 CORS 預檢
      body: JSON.stringify(body),
      credentials: 'omit',
    })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (j.ok) return j.data;
        var err = new Error(j.error || '發生錯誤');
        err.code = j.code;
        throw err;
      });
  }

  function api(action, payload) {
    var token = getToken();
    if (!token) {
      if (location.hash) sessionStorage.setItem(RETURN_KEY, location.hash);
      logout('請重新登入');
      return Promise.reject(Object.assign(new Error('請重新登入'), { code: 'AUTH_REQUIRED' }));
    }
    return post({ action: action, payload: payload || {}, token: token })
      .catch(function (e) {
        if (/^AUTH_/.test(e.code)) {
          if (location.hash) sessionStorage.setItem(RETURN_KEY, location.hash);
          logout(e.message);
        }
        throw e;
      });
  }

  /* ================= 路由 ================= */

  function boot() {
    showView('loading');
    api('me').then(function (me) {
      state.me = me.user;
      state.isOwner = me.isOwner;
      state.canManageSessions = me.canManageSessions;
      $('link-sessions').classList.toggle('hidden', !me.canManageSessions);
      $('user-pic').src = safeImg(me.user.avatar);
      $('user-name').textContent = me.user.name;
      $('userbox').classList.remove('hidden');
      $('link-settings').classList.toggle('hidden', !me.isOwner);
      route();
    }).catch(function (e) {
      if (!/^AUTH_/.test(e.code)) showLogin(e.message);
    });
  }

  function route() {
    if (!state.me) return;
    var h = location.hash || '#/';
    var m;
    if ((m = h.match(/^#\/event\/([A-Za-z0-9-]{1,64})$/))) {
      if (state.route !== 'event:' + m[1]) state.adminTab = null;
      state.route = 'event:' + m[1];
      loadEvent(m[1]);
    } else if (h === '#/settings' && state.isOwner) {
      state.route = 'settings';
      loadSettings();
    } else if (h === '#/sessions' && state.canManageSessions) {
      state.route = 'sessions';
      loadSessions();
    } else {
      state.route = 'events';
      loadEvents();
    }
  }

  window.addEventListener('hashchange', route);

  /* ================= 活動列表 ================= */

  function loadEvents() {
    showView('loading');
    api('events.list').then(function (events) {
      var html = '<div class="page-head"><h2>活動列表</h2>' +
        (state.isOwner ? '<a href="#/settings" class="btn btn-primary">＋ 建立活動</a>' : '') + '</div>';
      if (!events.length) {
        html += '<div class="card center muted">目前沒有可以參加的活動</div>';
      } else {
        html += '<div class="event-grid">' + events.map(eventCard).join('') + '</div>';
      }
      $('view-events').innerHTML = html;
      showView('events');
    }).catch(function (e) { if (!/^AUTH_/.test(e.code)) { toast(e.message, true); } });
  }

  function eventCard(ev) {
    var cover = safeImg(ev.coverUrl);
    var reason = '';
    if (!ev.canEnter) {
      reason = ev.status === 'open' ? '沒有參加資格' : (STATUS[ev.status] || STATUS.closed).label;
    }
    return '<article class="event-card">' +
      (cover ? '<img class="cover" src="' + esc(cover) + '" alt="" loading="lazy" />' : '<div class="cover cover-empty">🍁</div>') +
      '<div class="event-body">' +
      '<div class="event-title">' + statusBadge(ev.status) + ' <h3>' + esc(ev.name) + '</h3></div>' +
      '<p class="muted small">🕒 ' + esc(fmtTime(ev.startAt)) + ' ～ ' + esc(fmtTime(ev.endAt)) + '</p>' +
      (ev.description ? '<p class="desc">' + esc(ev.description) + '</p>' : '') +
      (ev.myDraw ? '<p class="my-draw">🎁 你抽到：<b>' + esc(ev.myDraw.tier) + '</b> ' + esc(ev.myDraw.prizeName) + '</p>' : '') +
      '<div class="admins small"><span class="muted">管理員：</span>' + adminsInline(ev.admins) + '</div>' +
      '<div class="event-actions">' +
      (ev.canEnter
        ? '<a class="btn btn-primary" href="#/event/' + esc(ev.id) + '">' +
          (ev.status === 'open' ? '進入活動' : (ev.isAdmin ? '進入管理' : '查看結果')) + '</a>'
        : '<button class="btn" disabled>' + esc(reason) + '</button>') +
      '</div></div></article>';
  }

  /* ================= 活動頁 ================= */

  function loadEvent(eventId) {
    showView('loading');
    api('event.get', { eventId: eventId }).then(function (d) {
      state.ev = d;
      renderEvent();
      showView('event');
      if (d.perms.prize || d.perms.access) loadAdmin();
    }).catch(function (e) {
      if (/^AUTH_/.test(e.code)) return;
      toast(e.message, true);
      location.hash = '#/';
    });
  }

  function renderEvent() {
    var d = state.ev, ev = d.event;
    var cover = safeImg(ev.coverUrl);
    var html = '<p><a href="#/" class="back">← 回到活動列表</a></p>' +
      '<div class="card event-hero">' +
      (cover ? '<img class="hero-cover" src="' + esc(cover) + '" alt="" />' : '') +
      '<div><div class="event-title">' + statusBadge(ev.status) + ' <h2>' + esc(ev.name) + '</h2></div>' +
      '<p class="muted">🕒 ' + esc(fmtTime(ev.startAt)) + ' ～ ' + esc(fmtTime(ev.endAt)) + '</p>' +
      (ev.description ? '<p class="desc">' + esc(ev.description) + '</p>' : '') +
      '<div class="admins"><span class="muted">本活動管理員：</span>' + adminsInline(d.admins) + '</div></div></div>' +
      '<div class="card"><h2>獎品一覽</h2><p class="muted" id="pool-summary"></p><div id="prize-board" class="prize-board"></div></div>' +
      '<div class="card center" id="draw-area"></div>' +
      '<div class="card"><h2>抽獎結果 <span class="muted" id="public-draw-count"></span></h2><div id="public-draws"></div></div>' +
      '<div class="card"><h2>公開變更紀錄</h2>' +
      '<p class="muted small">管理員對活動時間、開關、身分組、獎品數量與抽獎紀錄的所有變更都會公開在這裡，無法刪除。</p>' +
      '<div id="public-log"></div></div>' +
      '<div id="admin-area"></div>';
    $('view-event').innerHTML = html;
    renderPrizeBoard(d.prizes);
    renderDrawArea();
    renderPublicLog(d.publicLog);
    renderPublicDraws(d.publicDraws || []);
  }

  function renderPublicDraws(list) {
    $('public-draw-count').textContent = '（' + list.length + ' 人）';
    $('public-draws').innerHTML = list.length
      ? '<table class="table"><thead><tr><th>時間</th><th>成員</th><th>獎品</th></tr></thead><tbody>' + list.map(function (r) {
        return '<tr><td class="sub">' + esc(fmtTime(r.time)) + '</td><td>' + esc(r.name) + '</td><td><b>' + esc(r.tier) + '</b> ' + esc(r.prizeName) + '</td></tr>';
      }).join('') + '</tbody></table>'
      : '<p class="muted">還沒有人抽獎</p>';
  }

  /** page = {items, total, offset, pageSize} */
  function renderPublicLog(page) {
    page = page || { items: [], total: 0, offset: 0, pageSize: 100 };
    var list = page.items;
    var shown = page.offset + list.length;
    $('public-log').innerHTML = (list.length
      ? '<p class="muted small">共 ' + page.total + ' 筆，顯示第 ' + (page.offset + 1) + '～' + shown + ' 筆（新到舊）</p>' +
        '<ul class="public-log">' + list.map(function (l) {
          return '<li><span class="sub">' + esc(fmtTime(l.time)) + '</span> <b>' + esc(l.actorName) + '</b> ' +
            esc(ACTION_LABELS[l.action] || l.action) + (summarizeLog(l) ? '：' + esc(summarizeLog(l)) : '') + '</li>';
        }).join('') + '</ul>'
      : '<p class="muted">目前沒有任何變更</p>') +
      '<div class="pager">' +
      (page.offset > 0 ? '<button class="btn btn-small" data-poff="' + Math.max(0, page.offset - page.pageSize) + '">← 較新</button>' : '') +
      (shown < page.total ? '<button class="btn btn-small" data-poff="' + shown + '">較舊 →</button>' : '') + '</div>';
    $('public-log').querySelectorAll('[data-poff]').forEach(function (b) {
      b.onclick = function () {
        api('event.publicLog', { eventId: state.ev.event.id, offset: Number(b.dataset.poff) }).then(renderPublicLog)
          .catch(function (e) { if (!/^AUTH_/.test(e.code)) toast(e.message, true); });
      };
    });
  }

  /** 把 log detail 轉成一句白話摘要 */
  function summarizeLog(l) {
    var d;
    try { d = JSON.parse(l.detail || '{}'); } catch (e) { return ''; }
    var p = function (x) { return x ? (x.tier || '') + ' ' + (x.name || x.prizeName || '') : ''; };
    switch (l.action) {
      case 'event.update': {
        var parts = [];
        if (d.before && d.after) {
          if (d.before.name !== d.after.name) parts.push('名稱「' + d.before.name + '」→「' + d.after.name + '」');
          if (d.before.startAt !== d.after.startAt) parts.push('開始 ' + fmtTime(d.before.startAt) + ' → ' + fmtTime(d.after.startAt));
          if (d.before.endAt !== d.after.endAt) parts.push('結束 ' + fmtTime(d.before.endAt) + ' → ' + fmtTime(d.after.endAt));
          if (d.before.description !== d.after.description) parts.push('說明已修改');
          if (d.before.coverUrl !== d.after.coverUrl) parts.push('封面已修改');
        }
        return parts.join('、');
      }
      case 'event.setRoles':
        return (d.after || []).map(function (r) { return r.label; }).join('、') || '不限身分組';
      case 'prize.create': return p(d) + ' ×' + d.remaining;
      case 'prize.update': {
        var s = p(d.before);
        if (d.before && d.after && d.before.remaining !== d.after.remaining) s += '，數量 ' + d.before.remaining + ' → ' + d.after.remaining;
        if (d.before && d.after && (d.before.tier !== d.after.tier || d.before.name !== d.after.name)) s += '，改名為 ' + p(d.after);
        return s;
      }
      case 'prize.delete': return p(d) + '（剩 ' + d.remaining + '）';
      case 'draw.delete': return d.draw ? d.draw.name + ' 抽到的 ' + d.draw.tier + ' ' + d.draw.prizeName + (d.restocked ? '（獎品放回）' : '') : '';
      case 'draws.reset': return d.count + ' 筆' + (d.restock ? '，獎品全部放回' : '');
      case 'draws.reset.item': return d.draw ? d.draw.name + ' 抽到的 ' + d.draw.tier + ' ' + d.draw.prizeName + (d.restock ? '（獎品放回）' : '') : '';
      default: return '';
    }
  }

  function renderPrizeBoard(prizes) {
    var left = 0, total = 0;
    prizes.forEach(function (p) { left += p.remaining; total += p.total; });
    $('pool-summary').textContent = prizes.length
      ? '剩餘 ' + left + ' / ' + total + ' 張籤（每張籤機率相同）'
      : '管理員還沒有設定獎品';
    $('prize-board').innerHTML = prizes.map(function (p) {
      var img = safeImg(p.imageUrl);
      var pct = left > 0 ? (p.remaining / left * 100) : 0;
      return '<div class="prize' + (p.remaining ? '' : ' empty') + '">' +
        (img ? '<img src="' + esc(img) + '" alt="" loading="lazy" />' : '') +
        '<span class="tier">' + esc(p.tier) + '</span>' +
        '<div class="name">' + esc(p.name) + '</div>' +
        '<div class="count">剩 ' + p.remaining + ' / ' + p.total + '</div>' +
        '<div class="count">目前機率 ' + pct.toFixed(pct > 0 && pct < 1 ? 2 : 1) + '%</div>' +
        '</div>';
    }).join('');
    return left;
  }

  function resultHtml(draw, imageUrl) {
    var img = safeImg(imageUrl);
    return '<div class="result">' +
      '<p class="muted">你抽到了</p>' +
      '<div class="tier">' + esc(draw.tier) + '</div>' +
      (img ? '<img src="' + esc(img) + '" alt="" />' : '') +
      '<div class="name">' + esc(draw.prizeName) + '</div>' +
      '<p class="muted">抽獎時間：' + esc(fmtTime(draw.time)) + '</p>' +
      '</div>';
  }

  function renderDrawArea() {
    var d = state.ev;
    var left = d.prizes.reduce(function (s, p) { return s + p.remaining; }, 0);
    var area = $('draw-area');
    if (d.myDraw) {
      var prize = d.prizes.filter(function (p) { return p.id === d.myDraw.prizeId; })[0];
      area.innerHTML = resultHtml(d.myDraw, prize && prize.imageUrl);
    } else if (d.event.status !== 'open') {
      area.innerHTML = '<h2>' + esc((STATUS[d.event.status] || STATUS.closed).label) + '</h2><p class="muted">目前不開放抽獎</p>';
    } else if (!d.hasRole) {
      area.innerHTML = '<h2>你沒有參加這個活動的資格</h2>';
    } else if (left <= 0) {
      area.innerHTML = d.prizes.length ? '<h2>獎品已全部抽完 🎉</h2>' : '<p class="muted">尚未設定獎品</p>';
    } else {
      area.innerHTML =
        '<div class="ticket" id="ticket"><div class="ticket-inner">' +
        '<div class="ticket-front">籤</div><div class="ticket-back" id="ticket-back"></div></div></div>' +
        '<button id="btn-draw" class="btn btn-primary btn-big">抽一張！</button>';
      $('btn-draw').onclick = doDraw;
    }
  }

  function doDraw() {
    ask('每個活動每人只能抽一次，確定要抽嗎？', [{ label: '抽！', value: true, cls: 'btn-primary' }]).then(function (ok) {
      if (!ok) return;
      var btn = $('btn-draw');
      var ticket = $('ticket');
      btn.disabled = true;
      ticket.classList.add('shaking');
      var eventId = state.ev.event.id;

      Promise.all([api('event.draw', { eventId: eventId }), sleep(1500)]).then(function (res) {
        var r = res[0];
        var img = safeImg(r.imageUrl);
        $('ticket-back').innerHTML =
          '<div class="tier">' + esc(r.draw.tier) + '</div>' +
          (img ? '<img src="' + esc(img) + '" alt="" />' : '') +
          '<div class="name">' + esc(r.draw.prizeName) + '</div>';
        ticket.classList.remove('shaking');
        ticket.classList.add('flipped');
        btn.classList.add('hidden');
        state.ev.myDraw = r.draw;
        state.ev.prizes = r.prizes;
        renderPrizeBoard(r.prizes);
        return sleep(2500).then(function () {
          renderDrawArea();
          refreshPublicLog();
          if (state.admin) loadAdmin();
        });
      }).catch(function (e) {
        ticket.classList.remove('shaking');
        if (/^AUTH_/.test(e.code)) return;
        toast(e.message, true);
        if (['ALREADY_DRAWN', 'SOLD_OUT', 'EVENT_CLOSED', 'FORBIDDEN'].indexOf(e.code) >= 0) loadEvent(eventId);
        else btn.disabled = false;
      });
    });
  }

  /* ================= 活動管理 ================= */

  function loadAdmin() {
    return api('event.adminData', { eventId: state.ev.event.id }).then(renderAdmin).catch(function (e) {
      if (!/^AUTH_/.test(e.code)) toast(e.message, true);
    });
  }

  function adminCall(action, payload, okMsg) {
    payload.eventId = state.ev.event.id;
    return api(action, payload).then(function (d) {
      renderAdmin(d);
      // 同步更新上方的玩家區塊
      state.ev.prizes = d.prizes;
      state.ev.admins = d.admins;
      state.ev.event = Object.assign(state.ev.event, { name: d.event.name, description: d.event.description, coverUrl: d.event.coverUrl, startAt: d.event.startAt, endAt: d.event.endAt, status: d.event.status });
      if (okMsg) toast(okMsg);
      refreshPublicLog();
      return d;
    }).catch(function (e) { if (!/^AUTH_/.test(e.code)) toast(e.message, true); throw e; });
  }

  function refreshPublicLog() {
    var id = state.ev.event.id;
    api('event.get', { eventId: id }).then(function (g) {
      if (!state.ev || state.ev.event.id !== id) return;
      state.ev.publicLog = g.publicLog;
      state.ev.publicDraws = g.publicDraws;
      if ($('public-log')) renderPublicLog(g.publicLog);
      if ($('public-draws')) renderPublicDraws(g.publicDraws);
    }).catch(function () {});
  }

  function renderAdmin(d) {
    state.admin = d;
    var tabs = [];
    if (d.perms.prize) tabs.push(['info', '活動設定'], ['prizes', '獎品']);
    tabs.push(['draws', '抽獎紀錄']);
    if (d.perms.access) tabs.push(['access', '權限管理'], ['logs', 'Log']);
    if (!state.adminTab || !tabs.some(function (t) { return t[0] === state.adminTab; })) state.adminTab = tabs[0][0];

    var html = '<div class="card admin-card"><h2>管理後台 ' +
      (d.perms.prize ? '<span class="badge b-prize">獎項</span>' : '') +
      (d.perms.access ? '<span class="badge b-access">權限</span>' : '') + '</h2>' +
      '<nav class="tabs">' + tabs.map(function (t) {
        return '<button class="tab' + (t[0] === state.adminTab ? ' active' : '') + '" data-tab="' + t[0] + '">' + t[1] + '</button>';
      }).join('') + '</nav><div id="admin-panel"></div></div>';
    $('admin-area').innerHTML = html;
    $('admin-area').querySelectorAll('.tab').forEach(function (b) {
      b.onclick = function () { state.adminTab = b.dataset.tab; renderAdmin(state.admin); };
    });

    var panel = $('admin-panel');
    ({ info: panelInfo, prizes: panelPrizes, draws: panelDraws, access: panelAccess, logs: panelLogs })[state.adminTab](panel, d);
    if (state.adminTab === 'prizes' || state.adminTab === 'draws') {
      panel.insertAdjacentHTML('afterbegin', '<p class="notice">📢 這裡的所有變更（數量、刪除紀錄等）都會公開顯示在活動頁的「公開變更紀錄」。不能刪除自己的抽獎紀錄。</p>');
    }

    // 上方區塊同步
    renderPrizeBoard(d.prizes);
  }

  function eventFormHtml(ev) {
    ev = ev || {};
    return '<form id="event-form" class="form-grid">' +
      '<label>活動名稱<input name="name" required maxlength="60" value="' + esc(ev.name || '') + '" /></label>' +
      '<label>封面圖網址（選填，https）<input name="coverUrl" type="url" maxlength="500" value="' + esc(ev.coverUrl || '') + '" /></label>' +
      '<label>開始時間<input name="startAt" type="datetime-local" required value="' + esc(ev.startAt ? toLocalInput(ev.startAt) : '') + '" /></label>' +
      '<label>結束時間<input name="endAt" type="datetime-local" required value="' + esc(ev.endAt ? toLocalInput(ev.endAt) : '') + '" /></label>' +
      '<label class="full">活動說明（選填）<textarea name="description" maxlength="1000" rows="3">' + esc(ev.description || '') + '</textarea></label>' +
      '<div class="full form-actions"><button type="submit" class="btn btn-primary">' + (ev.id ? '儲存活動設定' : '建立活動') + '</button></div>' +
      '</form>';
  }

  function readEventForm(f) {
    var el = f.elements;
    return {
      name: el['name'].value,
      coverUrl: el['coverUrl'].value,
      startAt: fromLocalInput(el['startAt'].value),
      endAt: fromLocalInput(el['endAt'].value),
      description: el['description'].value,
    };
  }

  function panelInfo(panel, d) {
    panel.innerHTML = '<p class="muted">時間以你的電腦時區顯示。時間外會自動關閉，無法進入也無法抽獎。</p>' + eventFormHtml(d.event);
    $('event-form').onsubmit = function (e) {
      e.preventDefault();
      adminCall('event.update', readEventForm(e.target), '已儲存活動設定').then(function () { renderEvent(); renderAdmin(state.admin); }).catch(function () {});
    };
  }

  function panelPrizes(panel, d) {
    panel.innerHTML =
      '<form id="prize-form" class="form-row">' +
      '<input type="hidden" name="prizeId" />' +
      '<label>賞別<input name="tier" placeholder="A賞" required maxlength="20" /></label>' +
      '<label class="grow">獎品名稱<input name="name" required maxlength="100" /></label>' +
      '<label>剩餘數量<input name="remaining" type="number" min="0" step="1" required /></label>' +
      '<label class="grow">圖片網址（選填）<input name="imageUrl" type="url" maxlength="500" placeholder="https://..." /></label>' +
      '<div class="form-actions"><button type="submit" class="btn btn-primary" id="prize-submit">新增獎品</button>' +
      '<button type="button" class="btn btn-ghost hidden" id="prize-cancel">取消編輯</button></div></form>' +
      '<table class="table"><thead><tr><th>賞別</th><th>名稱</th><th>剩餘 / 總數</th><th>目前機率</th><th></th></tr></thead><tbody>' +
      (d.prizes.length ? (function () {
        var left = d.prizes.reduce(function (s, p) { return s + p.remaining; }, 0);
        return d.prizes.map(function (p) {
          return '<tr><td><b>' + esc(p.tier) + '</b></td><td>' + esc(p.name) + '</td><td>' + p.remaining + ' / ' + p.total + '</td>' +
            '<td>' + (left ? (p.remaining / left * 100).toFixed(1) : '0.0') + '%</td>' +
            '<td class="actions"><button class="btn btn-small" data-edit="' + esc(p.id) + '">編輯</button>' +
            '<button class="btn btn-small btn-danger" data-del="' + esc(p.id) + '">刪除</button></td></tr>';
        }).join('');
      })() : '<tr><td colspan="5" class="muted">尚未設定獎品</td></tr>') +
      '</tbody></table>';

    var f = $('prize-form');
    var reset = function () {
      f.reset();
      f.elements['prizeId'].value = '';
      $('prize-submit').textContent = '新增獎品';
      $('prize-cancel').classList.add('hidden');
    };
    f.onsubmit = function (e) {
      e.preventDefault();
      var el = f.elements;
      adminCall('prize.save', {
        prizeId: el['prizeId'].value,
        tier: el['tier'].value,
        name: el['name'].value,
        remaining: Number(el['remaining'].value),
        imageUrl: el['imageUrl'].value,
      }, '已儲存').catch(function () {});
    };
    $('prize-cancel').onclick = reset;
    panel.querySelectorAll('[data-edit]').forEach(function (b) {
      b.onclick = function () {
        var p = d.prizes.filter(function (x) { return x.id === b.dataset.edit; })[0];
        var el = f.elements;
        el['prizeId'].value = p.id;
        el['tier'].value = p.tier;
        el['name'].value = p.name;
        el['remaining'].value = p.remaining;
        el['imageUrl'].value = p.imageUrl;
        $('prize-submit').textContent = '儲存變更';
        $('prize-cancel').classList.remove('hidden');
        f.scrollIntoView({ behavior: 'smooth' });
      };
    });
    panel.querySelectorAll('[data-del]').forEach(function (b) {
      b.onclick = function () {
        ask('確定刪除這個獎品？（已抽出的紀錄會保留）', [{ label: '刪除', value: true, cls: 'btn-danger' }]).then(function (ok) {
          if (ok) adminCall('prize.delete', { prizeId: b.dataset.del }, '已刪除').catch(function () {});
        });
      };
    });
  }

  function panelDraws(panel, d) {
    var canEdit = d.perms.prize;
    panel.innerHTML =
      '<div class="panel-head"><p class="muted">共 ' + d.draws.length + ' 筆' + (canEdit ? '。刪除紀錄後，該成員就可以重新抽獎。' : '') + '</p>' +
      (canEdit ? '<button class="btn btn-danger" id="btn-reset">全部重來</button>' : '') + '</div>' +
      '<table class="table"><thead><tr><th>時間</th><th>成員</th><th>獎品</th>' + (canEdit ? '<th></th>' : '') + '</tr></thead><tbody>' +
      (d.draws.length ? d.draws.map(function (r) {
        return '<tr><td class="sub">' + esc(fmtTime(r.time)) + '</td>' +
          '<td>' + esc(r.name) + '<div class="sub">ID ' + esc(r.discordId) + '</div></td>' +
          '<td><b>' + esc(r.tier) + '</b> ' + esc(r.prizeName) + '</td>' +
          (canEdit ? '<td class="actions"><button class="btn btn-small btn-danger" data-del="' + esc(r.id) + '">刪除</button></td>' : '') + '</tr>';
      }).join('') : '<tr><td colspan="4" class="muted">還沒有人抽獎</td></tr>') +
      '</tbody></table>';

    if (!canEdit) return;
    panel.querySelectorAll('[data-del]').forEach(function (b) {
      b.onclick = function () {
        ask('刪除這筆紀錄後，該成員可以重新抽獎。要把抽到的獎品放回籤池嗎？', [
          { label: '刪除並放回獎品', value: 'restock', cls: 'btn-primary' },
          { label: '只刪除紀錄', value: 'only', cls: 'btn-danger' },
        ]).then(function (v) {
          if (v) adminCall('draw.delete', { drawId: b.dataset.del, restock: v === 'restock' }, '已刪除').catch(function () {});
        });
      };
    });
    $('btn-reset').onclick = function () {
      var n = d.draws.length;
      if (!n) { toast('目前沒有抽獎紀錄'); return; }
      ask('要清空抽獎紀錄，讓大家重新抽獎嗎？（你自己的紀錄會保留，需由其他管理員刪除）抽出的獎品要放回籤池嗎？', [
        { label: '清空並放回獎品', value: 'restock', cls: 'btn-primary' },
        { label: '只清空紀錄', value: 'only', cls: 'btn-danger' },
      ]).then(function (v) {
        if (!v) return null;
        return ask('最後確認：刪除其他人的抽獎紀錄' + (v === 'restock' ? '並放回獎品' : '（獎品不放回）') + '，此操作無法復原，且每一筆都會公開在活動頁。', [
          { label: '確定全部重來', value: v, cls: 'btn-danger' },
        ]);
      }).then(function (v) {
        if (v) adminCall('draws.reset', { restock: v === 'restock' }, '已全部重來').catch(function () {});
      });
    };
  }

  function panelAccess(panel, d) {
    var ev = d.event;
    var roles = ev.allowedRoles.slice();

    panel.innerHTML =
      '<h3>活動開關</h3>' +
      '<p>目前狀態：' + statusBadge(ev.status) + (ev.closed ? '（已手動關閉）' : '') + '</p>' +
      '<p class="muted small">手動關閉後，即使在活動時間內也無法進入或抽獎。重新開放後仍受活動時間限制。</p>' +
      (ev.closed
        ? '<button class="btn btn-primary" id="btn-open">重新開放</button>'
        : '<button class="btn btn-danger" id="btn-close">手動關閉活動</button>') +

      '<h3>可參加的 Discord 身分組</h3>' +
      '<p class="muted small">沒有設定任何身分組時，伺服器所有成員都可以參加。身分組 ID：Discord 開啟開發者模式後，在成員檔案的身分組上按右鍵 → 複製身分組 ID。</p>' +
      '<ul class="role-list" id="role-list"></ul>' +
      '<form id="role-form" class="form-row">' +
      '<label>名稱（方便辨識）<input name="label" maxlength="40" required /></label>' +
      '<label class="grow">身分組 ID<input name="id" pattern="\\d{15,21}" required /></label>' +
      '<div class="form-actions"><button type="submit" class="btn">加入清單</button></div></form>' +
      '<button class="btn btn-primary" id="btn-save-roles">儲存身分組設定</button>' +

      '<h3>活動管理員</h3>' +
      '<p class="muted small">「獎項」：活動設定、獎品、抽獎紀錄。「權限」：活動開關、身分組、管理員、Log。兩者獨立，都取消即移除。不能修改自己的權限。</p>' +
      '<div id="admin-editor"></div>';

    var renderRoles = function () {
      $('role-list').innerHTML = roles.length ? roles.map(function (r, i) {
        return '<li><span><b>' + esc(r.label) + '</b> <span class="muted">' + esc(r.id) + '</span></span>' +
          '<button class="btn btn-small btn-danger" data-i="' + i + '">移除</button></li>';
      }).join('') : '<li class="muted">（未設定，所有伺服器成員皆可參加）</li>';
      $('role-list').querySelectorAll('[data-i]').forEach(function (b) {
        b.onclick = function () { roles.splice(Number(b.dataset.i), 1); renderRoles(); };
      });
    };
    renderRoles();

    $('role-form').onsubmit = function (e) {
      e.preventDefault();
      var el = e.target.elements;
      var id = el['id'].value.trim();
      if (roles.some(function (r) { return r.id === id; })) { toast('這個身分組已在清單中', true); return; }
      roles.push({ id: id, label: el['label'].value.trim() });
      e.target.reset();
      renderRoles();
    };
    $('btn-save-roles').onclick = function () {
      adminCall('event.setRoles', { roles: roles }, '已儲存身分組設定').catch(function () {});
    };

    var toggle = $('btn-open') || $('btn-close');
    toggle.onclick = function () {
      var closing = !ev.closed;
      ask(closing ? '確定要手動關閉這個活動？關閉後所有人都無法進入與抽獎。' : '確定要重新開放這個活動？', [
        { label: closing ? '關閉活動' : '重新開放', value: true, cls: closing ? 'btn-danger' : 'btn-primary' },
      ]).then(function (ok) {
        if (ok) adminCall('event.setClosed', { closed: closing }, closing ? '已關閉活動' : '已重新開放').catch(function () {});
      });
    };

    renderAdminEditor($('admin-editor'), d.admins, d.users || [], function (row) {
      return adminCall('eventAdmin.save', row, '已更新管理員');
    }, { canGrantPrize: d.perms.prize });
    if (!d.perms.prize) {
      $('admin-editor').insertAdjacentHTML('afterbegin', '<p class="notice">你沒有獎項權限，所以只能給予或移除別人的「權限」，不能動「獎項」權限。</p>');
    }  }

  /**
   * 管理員權限編輯器（活動管理員與預設管理員共用）
   * list: [{discordId, name, canPrize, canAccess, isOwner}]
   */
  function renderAdminEditor(box, list, users, save, opts) {
    opts = opts || {};
    var lockPrize = opts.canGrantPrize === false ? ' disabled' : '';
    var myId = state.me.id;
    var listed = list.map(function (a) { return a.discordId; });
    var candidates = users.filter(function (u) { return listed.indexOf(u.discordId) < 0; });

    box.innerHTML =
      '<table class="table"><thead><tr><th>成員</th><th>獎項</th><th>權限</th><th></th></tr></thead><tbody>' +
      (list.length ? list.map(function (a) {
        var locked = a.isOwner || (a.discordId === myId && !state.isOwner);
        return '<tr data-id="' + esc(a.discordId) + '"><td>' + esc(a.name || a.discordId) + (a.isOwner ? ' <span class="badge b-owner">擁有者</span>' : '') +
          (a.discordId === myId ? ' <span class="muted">（你）</span>' : '') + '<div class="sub">ID ' + esc(a.discordId) + '</div></td>' +
          '<td><input type="checkbox" class="cb-prize"' + (a.canPrize ? ' checked' : '') + (locked ? ' disabled' : lockPrize) + ' /></td>' +
          '<td><input type="checkbox" class="cb-access"' + (a.canAccess ? ' checked' : '') + (locked ? ' disabled' : '') + ' /></td>' +
          '<td class="actions">' + (locked ? '' : '<button class="btn btn-small" data-save>儲存</button>' +
            (lockPrize && a.canPrize ? '' : '<button class="btn btn-small btn-danger" data-remove>移除</button>')) + '</td></tr>';
      }).join('') : '<tr><td colspan="4" class="muted">尚未設定</td></tr>') +
      '</tbody></table>' +
      '<form class="form-row add-admin">' +
      '<label class="grow">新增成員（需登入過一次）<select name="discordId" required>' +
      (candidates.length ? '<option value="">— 選擇成員 —</option>' + candidates.map(function (u) {
        return '<option value="' + esc(u.discordId) + '">' + esc(u.name) + ' (@' + esc(u.username) + ')</option>';
      }).join('') : '<option value="">沒有可新增的成員</option>') + '</select></label>' +
      '<label class="inline"><input type="checkbox" name="canPrize"' + lockPrize + ' /> 獎項</label>' +
      '<label class="inline"><input type="checkbox" name="canAccess" /> 權限</label>' +
      '<div class="form-actions"><button type="submit" class="btn btn-primary">新增</button></div></form>';

    box.querySelectorAll('tr[data-id]').forEach(function (tr) {
      var id = tr.dataset.id;
      var s = tr.querySelector('[data-save]');
      var r = tr.querySelector('[data-remove]');
      if (s) s.onclick = function () {
        save({ discordId: id, canPrize: tr.querySelector('.cb-prize').checked, canAccess: tr.querySelector('.cb-access').checked }).catch(function () {});
      };
      if (r) r.onclick = function () {
        ask('確定移除這位管理員？', [{ label: '移除', value: true, cls: 'btn-danger' }]).then(function (ok) {
          if (ok) save({ discordId: id, canPrize: false, canAccess: false }).catch(function () {});
        });
      };
    });
    box.querySelector('.add-admin').onsubmit = function (e) {
      e.preventDefault();
      var el = e.target.elements;
      if (!el['discordId'].value) return;
      if (!el['canPrize'].checked && !el['canAccess'].checked) { toast('請至少勾選一種權限', true); return; }
      save({ discordId: el['discordId'].value, canPrize: el['canPrize'].checked, canAccess: el['canAccess'].checked }).catch(function () {});
    };
  }

  /** 分頁 log 區塊：page = {items, total, offset, pageSize}；eventId 為空代表全域 */
  function renderLogsBlock(box, page, eventId, showEvent) {
    var shown = page.offset + page.items.length;
    box.innerHTML = '<p class="muted small">Log 只會新增，系統不提供刪除功能。共 ' + page.total + ' 筆，目前顯示第 ' +
      (page.items.length ? (page.offset + 1) + '～' + shown : '0') + ' 筆（新到舊）。</p>' +
      logsTable(page.items, showEvent) +
      '<div class="pager">' +
      (page.offset > 0 ? '<button class="btn btn-small" data-off="' + Math.max(0, page.offset - page.pageSize) + '">← 較新</button>' : '') +
      (shown < page.total ? '<button class="btn btn-small" data-off="' + shown + '">較舊 →</button>' : '') + '</div>';
    box.querySelectorAll('[data-off]').forEach(function (b) {
      b.onclick = function () {
        api('logs.list', { eventId: eventId, offset: Number(b.dataset.off) }).then(function (pg) {
          renderLogsBlock(box, pg, eventId, showEvent);
        }).catch(function (e) { if (!/^AUTH_/.test(e.code)) toast(e.message, true); });
      };
    });
  }

  function logsTable(logs, showEvent) {
    return '<table class="table logs"><thead><tr><th>時間</th><th>操作者</th>' + (showEvent ? '<th>活動</th>' : '') + '<th>動作</th><th>內容</th></tr></thead><tbody>' +
      (logs.length ? logs.map(function (l) {
        return '<tr><td class="sub">' + esc(fmtTime(l.time)) + '</td>' +
          '<td>' + esc(l.actorName) + '<div class="sub">ID ' + esc(l.actorId) + '</div></td>' +
          (showEvent ? '<td class="sub">' + esc(l.eventId ? l.eventId.slice(0, 8) : '（全域）') + '</td>' : '') +
          '<td>' + esc(ACTION_LABELS[l.action] || l.action) + '</td>' +
          '<td><details><summary>查看</summary><pre>' + esc(prettyJson(l.detail)) + '</pre></details></td></tr>';
      }).join('') : '<tr><td colspan="5" class="muted">沒有紀錄</td></tr>') +
      '</tbody></table>';
  }

  function prettyJson(s) {
    try { return JSON.stringify(JSON.parse(s), null, 2); } catch (e) { return s; }
  }

  function panelLogs(panel, d) {
    renderLogsBlock(panel, d.logs, d.event.id, false);
  }

  /* ================= 系統設定（擁有者） ================= */

  function loadSettings() {
    showView('loading');
    api('owner.data').then(function (d) {
      state.owner = d;
      renderSettings();
      showView('settings');
    }).catch(function (e) {
      if (/^AUTH_/.test(e.code)) return;
      toast(e.message, true);
      location.hash = '#/';
    });
  }

  function renderSettings() {
    var d = state.owner;
    var tabs = [['create', '建立活動'], ['defaults', '預設管理員'], ['sessionAdmins', '登入管理員'], ['logs', '全部 Log']];
    $('view-settings').innerHTML =
      '<p><a href="#/" class="back">← 回到活動列表</a></p>' +
      '<div class="card"><h2>系統設定</h2><nav class="tabs">' + tabs.map(function (t) {
        return '<button class="tab' + (t[0] === state.settingsTab ? ' active' : '') + '" data-tab="' + t[0] + '">' + t[1] + '</button>';
      }).join('') + '</nav><div id="settings-panel"></div></div>';
    $('view-settings').querySelectorAll('.tab').forEach(function (b) {
      b.onclick = function () { state.settingsTab = b.dataset.tab; renderSettings(); };
    });

    var panel = $('settings-panel');
    if (state.settingsTab === 'create') {
      panel.innerHTML = '<p class="muted small">建立後會自動帶入「預設管理員」，之後可在活動的權限管理裡調整。時間以你的電腦時區為準。<br>新活動預設為<b>手動關閉</b>，設定好獎品與可參加身分組後，再到「權限管理」重新開放。</p>' + eventFormHtml(null);
      $('event-form').onsubmit = function (e) {
        e.preventDefault();
        api('event.create', readEventForm(e.target)).then(function (r) {
          toast('已建立活動（預設為關閉狀態，設定好獎品與身分組後請到「權限管理」重新開放）');
          location.hash = '#/event/' + r.eventId;
        }).catch(function (err) { if (!/^AUTH_/.test(err.code)) toast(err.message, true); });
      };
    } else if (state.settingsTab === 'defaults') {
      panel.innerHTML = '<p class="muted small">建立新活動時，這些人會自動成為該活動的管理員（只影響之後建立的活動）。</p><div id="default-editor"></div>';
      renderAdminEditor($('default-editor'), d.defaultAdmins, d.users, function (row) {
        return api('defaultAdmin.save', row).then(function (nd) {
          state.owner = nd;
          renderSettings();
          toast('已更新預設管理員');
        }).catch(function (e) { if (!/^AUTH_/.test(e.code)) toast(e.message, true); throw e; });
      });
    } else if (state.settingsTab === 'sessionAdmins') {
      var listed = d.sessionAdmins.map(function (a) { return a.discordId; });
      var cands = d.users.filter(function (u) { return listed.indexOf(u.discordId) < 0 && u.discordId !== state.me.id; });
      panel.innerHTML =
        '<p class="muted small">登入管理員可以查看與撤銷<b>擁有者以外</b>所有人的登入憑證。只有擁有者能指派；擁有者本身永遠有這個權限，無法被移除。</p>' +
        '<ul class="role-list">' + (d.sessionAdmins.length ? d.sessionAdmins.map(function (a) {
          return '<li><span>' + esc(a.name || a.discordId) + ' <span class="muted">' + esc(a.discordId) + '</span></span>' +
            '<button class="btn btn-small btn-danger" data-rm="' + esc(a.discordId) + '">移除</button></li>';
        }).join('') : '<li class="muted">（目前只有擁有者）</li>') + '</ul>' +
        '<form class="form-row" id="sa-form"><label class="grow">新增成員（需登入過一次）<select name="discordId" required>' +
        (cands.length ? '<option value="">— 選擇成員 —</option>' + cands.map(function (u) {
          return '<option value="' + esc(u.discordId) + '">' + esc(u.name) + ' (@' + esc(u.username) + ')</option>';
        }).join('') : '<option value="">沒有可新增的成員</option>') +
        '</select></label><div class="form-actions"><button class="btn btn-primary" type="submit">新增</button></div></form>';
      var saveSa = function (id, enabled) {
        api('sessionAdmin.save', { discordId: id, enabled: enabled }).then(function (nd) {
          state.owner = nd;
          renderSettings();
          toast('已更新登入管理員');
        }).catch(function (e) { if (!/^AUTH_/.test(e.code)) toast(e.message, true); });
      };
      $('sa-form').onsubmit = function (e) {
        e.preventDefault();
        var id = e.target.elements['discordId'].value;
        if (id) saveSa(id, true);
      };
      panel.querySelectorAll('[data-rm]').forEach(function (b) {
        b.onclick = function () {
          ask('確定移除這位登入管理員？', [{ label: '移除', value: true, cls: 'btn-danger' }]).then(function (ok) { if (ok) saveSa(b.dataset.rm, false); });
        };
      });
    } else {
      renderLogsBlock(panel, d.logs, '', true);
    }
  }

  /* ================= 登入憑證管理 ================= */

  function loadSessions() {
    showView('loading');
    api('sessions.list').then(function (list) {
      renderSessions(list);
      showView('sessions');
    }).catch(function (e) {
      if (/^AUTH_/.test(e.code)) return;
      toast(e.message, true);
      location.hash = '#/';
    });
  }

  function renderSessions(list) {
    $('view-sessions').innerHTML =
      '<p><a href="#/" class="back">← 回到活動列表</a></p>' +
      '<div class="card"><h2>登入憑證管理</h2>' +
      '<p class="muted small">目前所有有效的登入。撤銷後該裝置會立刻被登出，需要重新用 Discord 登入（被移除身分組或踢出伺服器的人就登不回來）。擁有者的登入只有擁有者自己能撤銷。所有撤銷都會記錄在 Log。</p>' +
      '<table class="table"><thead><tr><th>成員</th><th>登入時間</th><th>到期時間</th><th></th></tr></thead><tbody>' +
      (list.length ? list.map(function (s) {
        return '<tr><td>' + esc(s.name) +
          (s.isOwner ? ' <span class="badge b-owner">擁有者</span>' : '') +
          (s.isMine ? ' <span class="muted">（目前這個裝置）</span>' : '') +
          '<div class="sub">ID ' + esc(s.discordId) + '</div></td>' +
          '<td class="sub">' + esc(fmtTime(s.createdAt)) + '</td>' +
          '<td class="sub">' + esc(fmtTime(s.expiresAt)) + '</td>' +
          '<td class="actions">' + (s.canRevoke
            ? '<button class="btn btn-small btn-danger" data-jti="' + esc(s.jti) + '">撤銷</button>' +
              '<button class="btn btn-small btn-danger" data-user="' + esc(s.discordId) + '" data-name="' + esc(s.name) + '">撤銷此人全部</button>'
            : '<span class="muted small">不可撤銷</span>') + '</td></tr>';
      }).join('') : '<tr><td colspan="4" class="muted">沒有有效的登入</td></tr>') +
      '</tbody></table></div>';

    var after = function (p, msg) {
      return p.then(function (nl) { toast(msg); renderSessions(nl); })
        .catch(function (e) { if (!/^AUTH_/.test(e.code)) toast(e.message, true); });
    };
    $('view-sessions').querySelectorAll('[data-jti]').forEach(function (b) {
      b.onclick = function () {
        ask('確定撤銷這個登入？', [{ label: '撤銷', value: true, cls: 'btn-danger' }]).then(function (ok) {
          if (ok) after(api('sessions.revoke', { jti: b.dataset.jti }), '已撤銷');
        });
      };
    });
    $('view-sessions').querySelectorAll('[data-user]').forEach(function (b) {
      b.onclick = function () {
        ask('確定撤銷「' + b.dataset.name + '」的所有登入？', [{ label: '全部撤銷', value: true, cls: 'btn-danger' }]).then(function (ok) {
          if (ok) after(api('sessions.revokeUser', { discordId: b.dataset.user }), '已撤銷');
        });
      };
    });
  }

  /* ================= 啟動 ================= */

  // 防止被其他網站用 iframe 嵌入誘騙點擊（GitHub Pages 無法設定 X-Frame-Options）
  if (window.top !== window.self) {
    document.body.innerHTML = '';
    return;
  }

  $('btn-logout').onclick = function () {
    // 通知後端作廢這個登入憑證（失敗也照樣清掉本機的）
    var t = getToken();
    if (t) post({ action: 'logout', payload: {}, token: t }).catch(function () {});
    logout();
  };
  $('btn-login').onclick = function () { startLogin(false); };

  if (/PASTE_/.test(CFG.DISCORD_CLIENT_ID + CFG.API_URL)) {
    showLogin('⚠️ 尚未設定 config.js（DISCORD_CLIENT_ID / API_URL）');
    $('btn-login').disabled = true;
  } else if (!handleOAuthCallback()) {
    if (getToken()) boot(); else showLogin();
  }
})();
