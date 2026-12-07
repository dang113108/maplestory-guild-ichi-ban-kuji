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

  // 系統設定 Log 篩選用的分類
  var LOG_GROUPS = [
    ['draw', '抽獎', ['draw']],
    ['event', '活動設定', ['event.create', 'event.migrate', 'event.update', 'event.close', 'event.reopen']],
    ['prize', '獎品', ['prize.create', 'prize.update', 'prize.delete']],
    ['draws', '抽獎紀錄變更', ['draw.delete', 'draws.reset', 'draws.reset.item']],
    ['perm', '權限', ['event.setRoles', 'eventAdmin.save', 'defaultAdmin.save', 'sessionAdmin.save']],
    ['session', '登入憑證', ['session.revoke', 'session.revokeUser']],
  ];

  var state = {
    me: null, isOwner: false, route: null, ev: null, admin: null, owner: null,
    adminTab: null, settingsTab: 'create', preview: false, logFilter: {},
  };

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
  function ask(msg, buttons, cancelLabel) {
    return new Promise(function (resolve) {
      $('modal-msg').textContent = msg;
      var box = $('modal-actions');
      box.innerHTML = '';
      buttons.concat([{ label: cancelLabel || '取消', value: null, cls: 'btn-ghost' }]).forEach(function (b) {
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

  /** 按鈕執行中：停用並顯示轉圈，完成後恢復 */
  function busy(btn, p) {
    if (!btn) return p;
    btn.disabled = true;
    btn.classList.add('is-busy');
    btn.setAttribute('aria-busy', 'true');
    var done = function () {
      btn.disabled = false;
      btn.classList.remove('is-busy');
      btn.removeAttribute('aria-busy');
    };
    return p.then(function (v) { done(); return v; }, function (e) { done(); throw e; });
  }

  function submitBtn(e) {
    return e.submitter || e.target.querySelector('[type=submit]');
  }

  /** 顯示錯誤；登入失效（會自動導去登入）與使用者自己取消的不顯示 */
  function showErr(e) {
    if (!e || /^AUTH_/.test(e.code) || e.code === 'CANCELLED') return;
    toast(e.message, true);
  }

  /* ---------- 未儲存的變更 ---------- */

  var dirty = null; // { key, label }

  function markDirty(key, label) {
    dirty = { key: key, label: label };
    document.querySelectorAll('[data-unsaved="' + key + '"]').forEach(function (el) { el.classList.remove('hidden'); });
    document.querySelectorAll('.tabs .tab.active').forEach(function (el) { el.classList.add('dirty'); });
  }

  function clearDirty() { dirty = null; }

  /** 有未儲存的變更時先確認；回傳 Promise<是否可以繼續> */
  function confirmLeave(exceptKey) {
    if (!dirty || dirty.key === exceptKey) return Promise.resolve(true);
    return ask('「' + dirty.label + '」有尚未儲存的變更，要捨棄嗎？', [
      { label: '捨棄變更', value: true, cls: 'btn-danger' },
    ], '繼續編輯').then(function (ok) {
      if (ok) clearDirty();
      return !!ok;
    });
  }

  /** 讓表單內的任何輸入都標記為未儲存 */
  function trackDirty(el, key, label) {
    var h = function () { markDirty(key, label); };
    el.addEventListener('input', h);
    el.addEventListener('change', h);
  }

  function unsavedTag(key) {
    return '<span class="unsaved hidden" data-unsaved="' + key + '">尚未儲存</span>';
  }

  /** 「可見對象」標示 */
  function visibleTo(html) {
    return '<span class="visible-to">可見：' + html + '</span>';
  }
  var B_OWNER = '<span class="badge b-owner">擁有者</span>';
  var B_PRIZE = '<span class="badge b-prize">獎項</span>';
  var B_ACCESS = '<span class="badge b-access">權限</span>';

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
    clearDirty();
    currentHash = location.hash;
    if ((m = h.match(/^#\/event\/([A-Za-z0-9-]{1,64})$/))) {
      if (state.route !== 'event:' + m[1]) { state.adminTab = null; state.preview = false; }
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

  // 換頁前檢查未儲存的變更：先把網址改回來，確認捨棄後再真的換頁
  var currentHash = location.hash;
  var suppressHash = false;
  window.addEventListener('hashchange', function () {
    if (suppressHash) { suppressHash = false; currentHash = location.hash; return; }
    if (dirty) {
      var target = location.hash;
      suppressHash = true;
      location.hash = currentHash;
      confirmLeave().then(function (ok) { if (ok) location.hash = target; });
      return;
    }
    currentHash = location.hash;
    route();
  });
  window.addEventListener('beforeunload', function (e) {
    if (dirty) { e.preventDefault(); e.returnValue = ''; }
  });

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
      '<p class="muted small">' + esc(fmtTime(ev.startAt)) + ' ～ ' + esc(fmtTime(ev.endAt)) + '</p>' +
      (ev.description ? '<p class="desc">' + esc(ev.description) + '</p>' : '') +
      (ev.myDraw ? '<p class="my-draw">你抽到：<b>' + esc(ev.myDraw.tier) + '</b> ' + esc(ev.myDraw.prizeName) + '</p>' : '') +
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
      if ((d.perms.prize || d.perms.access) && !state.preview) loadAdmin();
    }).catch(function (e) {
      if (/^AUTH_/.test(e.code)) return;
      toast(e.message, true);
      location.hash = '#/';
    });
  }

  function renderEvent() {
    var d = state.ev, ev = d.event;
    var cover = safeImg(ev.coverUrl);
    var isAdmin = d.perms.prize || d.perms.access;
    var html = '<p><a href="#/" class="back">← 回到活動列表</a></p>' +
      (state.preview
        ? '<div class="preview-banner"><span>預覽模式：一般成員看到的畫面</span>' +
          '<button class="btn btn-small" id="btn-preview-off">結束預覽</button></div>' +
          (ev.status === 'upcoming' ? '<div class="card notice">活動尚未開始，一般成員目前無法進入這個頁面。</div>' : '')
        : '') +
      '<div class="card event-hero">' +
      (cover ? '<img class="hero-cover" src="' + esc(cover) + '" alt="" />' : '') +
      '<div><div class="event-title">' + statusBadge(ev.status) + ' <h2>' + esc(ev.name) + '</h2></div>' +
      '<p class="muted">' + esc(fmtTime(ev.startAt)) + ' ～ ' + esc(fmtTime(ev.endAt)) + '</p>' +
      (ev.description ? '<p class="desc">' + esc(ev.description) + '</p>' : '') +
      '<div class="admins"><span class="muted">管理員：</span>' + adminsInline(d.admins) + '</div></div></div>' +
      '<div class="card"><h2>獎品一覽</h2><p class="muted" id="pool-summary"></p><div id="prize-board" class="prize-board"></div></div>' +
      '<div class="card center" id="draw-area"></div>' +
      '<div class="card"><h2>抽獎結果 <span class="muted" id="public-draw-count"></span></h2><div id="public-draws"></div></div>' +
      '<div class="card"><h2>公開變更紀錄</h2><div id="public-log"></div></div>' +
      (state.preview || !isAdmin ? '' : '<div id="admin-area"></div>');
    $('view-event').innerHTML = html;
    if (state.preview) $('btn-preview-off').onclick = function () { setPreview(false); };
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
      ? '<ul class="public-log">' + list.map(function (l) {
          return '<li><span class="sub">' + esc(fmtTime(l.time)) + '</span> <b>' + esc(l.actorName) + '</b> ' +
            esc(ACTION_LABELS[l.action] || l.action) + (summarizeLog(l) ? '：' + esc(summarizeLog(l)) : '') + '</li>';
        }).join('') + '</ul>'
      : '<p class="muted">目前沒有任何變更</p>') +
      '<div class="pager">' +
      (page.total > list.length ? '<span class="muted small">' + (page.offset + 1) + '–' + shown + ' / ' + page.total + ' 筆</span>' : '') +
      (page.offset > 0 ? '<button class="btn btn-small" data-poff="' + Math.max(0, page.offset - page.pageSize) + '">← 較新</button>' : '') +
      (shown < page.total ? '<button class="btn btn-small" data-poff="' + shown + '">較舊 →</button>' : '') + '</div>';
    $('public-log').querySelectorAll('[data-poff]').forEach(function (b) {
      b.onclick = function () {
        busy(b, api('event.publicLog', { eventId: state.ev.event.id, offset: Number(b.dataset.poff) })).then(renderPublicLog).catch(showErr);
      };
    });
  }

  /** 切換「以一般成員身分預覽」 */
  function setPreview(on) {
    confirmLeave().then(function (ok) {
      if (!ok) return;
      state.preview = on;
      renderEvent();
      if (!on) { if (state.admin) renderAdmin(state.admin); else loadAdmin(); }
      window.scrollTo(0, 0);
    });
  }

  function permText(x) {
    if (!x || (!x.canPrize && !x.canAccess)) return '無';
    return [x.canPrize ? '獎項' : '', x.canAccess ? '權限' : ''].filter(Boolean).join('＋');
  }

  /** 把 log detail 轉成一句白話摘要 */
  function summarizeLog(l) {
    var d;
    try { d = JSON.parse(l.detail || '{}'); } catch (e) { return ''; }
    var p = function (x) { return x ? (x.tier || '') + ' ' + (x.name || x.prizeName || '') : ''; };
    var who = function () { return d.targetName || d.target || ''; };
    switch (l.action) {
      case 'draw': return '抽到 ' + (d.tier || '') + ' ' + (d.prizeName || '');
      case 'event.create': return '「' + (d.name || '') + '」' + fmtTime(d.startAt) + ' ～ ' + fmtTime(d.endAt);
      case 'event.migrate': return '獎品 ' + d.prizes + ' 項、抽獎紀錄 ' + d.draws + ' 筆、管理員 ' + d.admins + ' 位';
      case 'eventAdmin.save':
      case 'defaultAdmin.save':
        return who() + '：' + (d.before ? permText(d.before) : '新增') + ' → ' + permText(d.after);
      case 'sessionAdmin.save': return who() + (d.enabled ? ' 設為登入管理員' : ' 移除登入管理員');
      case 'session.revoke':
      case 'session.revokeUser': {
        var names = (d.sessions || []).map(function (s) { return s.name; }).filter(function (n, i, a) { return a.indexOf(n) === i; });
        return (d.targetName || names.join('、')) + '，共 ' + (d.sessions || []).length + ' 個登入';
      }
      case 'event.update': {
        var parts = [];
        if (d.before && d.after) {
          if (d.before.name !== d.after.name) parts.push('名稱「' + d.before.name + '」→「' + d.after.name + '」');
          var sameTime = function (a, b) { return fmtTime(a) === fmtTime(b); }; // 只比到分鐘，忽略秒與毫秒
          if (!sameTime(d.before.startAt, d.after.startAt)) parts.push('開始 ' + fmtTime(d.before.startAt) + ' → ' + fmtTime(d.after.startAt));
          if (!sameTime(d.before.endAt, d.after.endAt)) parts.push('結束 ' + fmtTime(d.before.endAt) + ' → ' + fmtTime(d.after.endAt));
          if (d.before.description !== d.after.description) parts.push('說明已修改');
          if (d.before.coverUrl !== d.after.coverUrl) parts.push('封面已修改');
        }
        return parts.join('、');
      }
      case 'event.setRoles': {
        var lbl = function (arr) { return (arr || []).map(function (r) { return r.label; }).join('、') || '不限身分組'; };
        return d.before ? lbl(d.before) + ' → ' + lbl(d.after) : lbl(d.after);
      }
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
    if (d.myDraw && !state.preview) { // 預覽時顯示「還沒抽過的成員」看到的畫面
      var prize = d.prizes.filter(function (p) { return p.id === d.myDraw.prizeId; })[0];
      area.innerHTML = resultHtml(d.myDraw, prize && prize.imageUrl);
    } else if (d.event.status !== 'open') {
      area.innerHTML = '<h2>' + esc((STATUS[d.event.status] || STATUS.closed).label) + '</h2><p class="muted">目前不開放抽獎</p>';
    } else if (state.preview) {
      area.innerHTML = left > 0
        ? '<div class="ticket"><div class="ticket-inner"><div class="ticket-front">籤</div></div></div>' +
          '<button class="btn btn-primary btn-big" disabled>抽一張！</button><p class="muted small">預覽中無法抽獎</p>'
        : (d.prizes.length ? '<h2>獎品已全部抽完</h2>' : '<p class="muted">尚未設定獎品</p>');
    } else if (!d.hasRole) {
      area.innerHTML = '<h2>你沒有參加這個活動的資格</h2>';
    } else if (left <= 0) {
      area.innerHTML = d.prizes.length ? '<h2>獎品已全部抽完</h2>' : '<p class="muted">尚未設定獎品</p>';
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
          if (state.admin && !dirty) loadAdmin();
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

  /**
   * 呼叫管理 API 並重畫後台。opts: { ok: 成功訊息, btn: 執行中的按鈕, key: 這個動作負責儲存的「未儲存變更」}
   * 會重畫面板，所以若有別處的未儲存變更，先確認是否捨棄。
   */
  function adminCall(action, payload, opts) {
    opts = opts || {};
    return confirmLeave(opts.key).then(function (ok) {
      if (!ok) throw Object.assign(new Error('cancelled'), { code: 'CANCELLED' });
      payload.eventId = state.ev.event.id;
      return busy(opts.btn, api(action, payload));
    }).then(function (d) {
      clearDirty();
      var okMsg = opts.ok;
      renderAdmin(d);
      // 同步更新上方的玩家區塊
      state.ev.prizes = d.prizes;
      state.ev.admins = d.admins;
      state.ev.event = Object.assign(state.ev.event, { name: d.event.name, description: d.event.description, coverUrl: d.event.coverUrl, startAt: d.event.startAt, endAt: d.event.endAt, status: d.event.status });
      if (okMsg) toast(okMsg);
      refreshPublicLog();
      return d;
    }).catch(function (e) { showErr(e); throw e; });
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

  // 每個分頁的可見對象（擁有者永遠可見）
  var TAB_VISIBLE = {
    info: B_PRIZE, prizes: B_PRIZE,
    draws: B_PRIZE + ' ' + B_ACCESS + '（刪除需要 ' + B_PRIZE + '）',
    access: B_ACCESS, logs: B_ACCESS,
  };

  function renderAdmin(d) {
    state.admin = d;
    if (state.preview || !$('admin-area')) { renderPrizeBoard(d.prizes); return; }
    var tabs = [];
    if (d.perms.prize) tabs.push(['info', '活動設定'], ['prizes', '獎品']);
    tabs.push(['draws', '抽獎紀錄']);
    if (d.perms.access) tabs.push(['access', '權限管理'], ['logs', 'Log']);
    if (!state.adminTab || !tabs.some(function (t) { return t[0] === state.adminTab; })) state.adminTab = tabs[0][0];

    var html = '<div class="card admin-card"><div class="panel-head"><h2>管理後台 ' +
      (d.perms.prize ? B_PRIZE : '') + (d.perms.access ? ' ' + B_ACCESS : '') + '</h2>' +
      '<button class="btn btn-ghost btn-small" id="btn-preview">以一般成員身分預覽</button></div>' +
      '<nav class="tabs">' + tabs.map(function (t) {
        return '<button class="tab' + (t[0] === state.adminTab ? ' active' : '') + '" data-tab="' + t[0] + '">' + t[1] + '</button>';
      }).join('') + '</nav>' +
      '<p class="tab-meta">' + visibleTo(B_OWNER + ' ' + TAB_VISIBLE[state.adminTab] + ' 管理員') + '</p>' +
      '<div id="admin-panel"></div></div>';
    $('admin-area').innerHTML = html;
    $('btn-preview').onclick = function () { setPreview(true); };
    $('admin-area').querySelectorAll('.tab').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.tab === state.adminTab) return;
        confirmLeave().then(function (ok) {
          if (!ok) return;
          state.adminTab = b.dataset.tab;
          renderAdmin(state.admin);
        });
      };
    });

    var panel = $('admin-panel');
    ({ info: panelInfo, prizes: panelPrizes, draws: panelDraws, access: panelAccess, logs: panelLogs })[state.adminTab](panel, d);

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
      '<div class="full form-actions"><button type="submit" class="btn btn-primary">' + (ev.id ? '儲存活動設定' : '建立活動') + '</button>' +
      unsavedTag(ev.id ? 'info' : 'create') + '</div>' +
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
    panel.innerHTML = eventFormHtml(d.event);
    trackDirty($('event-form'), 'info', '活動設定');
    $('event-form').onsubmit = function (e) {
      e.preventDefault();
      adminCall('event.update', readEventForm(e.target), { ok: '已儲存活動設定', btn: submitBtn(e), key: 'info' })
        .then(function () { renderEvent(); renderAdmin(state.admin); }).catch(function () {});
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
      '<button type="button" class="btn btn-ghost hidden" id="prize-cancel">取消編輯</button>' + unsavedTag('prize') + '</div></form>' +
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
    trackDirty(f, 'prize', '獎品');
    var reset = function () {
      f.reset();
      f.elements['prizeId'].value = '';
      $('prize-submit').textContent = '新增獎品';
      $('prize-cancel').classList.add('hidden');
      clearDirty();
      panel.querySelectorAll('[data-unsaved="prize"]').forEach(function (x) { x.classList.add('hidden'); });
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
      }, { ok: '已儲存', btn: submitBtn(e), key: 'prize' }).catch(function () {});
    };
    $('prize-cancel').onclick = reset;
    panel.querySelectorAll('[data-edit]').forEach(function (b) {
      b.onclick = function () {
        confirmLeave().then(function (ok) {
          if (!ok) return;
          reset();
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
        });
      };
    });
    panel.querySelectorAll('[data-del]').forEach(function (b) {
      b.onclick = function () {
        ask('確定刪除這個獎品？已抽出的紀錄會保留。', [{ label: '刪除', value: true, cls: 'btn-danger' }]).then(function (ok) {
          if (ok) adminCall('prize.delete', { prizeId: b.dataset.del }, { ok: '已刪除', btn: b }).catch(function () {});
        });
      };
    });
  }

  function panelDraws(panel, d) {
    var canEdit = d.perms.prize;
    var myId = state.me.id;
    panel.innerHTML =
      '<div class="panel-head"><p class="muted">共 ' + d.draws.length + ' 筆</p>' +
      (canEdit && d.draws.length ? '<button class="btn btn-danger" id="btn-reset">全部重來</button>' : '') + '</div>' +
      '<table class="table"><thead><tr><th>時間</th><th>成員</th><th>獎品</th>' + (canEdit ? '<th></th>' : '') + '</tr></thead><tbody>' +
      (d.draws.length ? d.draws.map(function (r) {
        var own = r.discordId === myId;
        return '<tr><td class="sub">' + esc(fmtTime(r.time)) + '</td>' +
          '<td>' + esc(r.name) + (own ? ' <span class="muted">（你）</span>' : '') + '<div class="sub">ID ' + esc(r.discordId) + '</div></td>' +
          '<td><b>' + esc(r.tier) + '</b> ' + esc(r.prizeName) + '</td>' +
          (canEdit ? '<td class="actions">' + (own
            ? '<span class="muted small" title="自己的紀錄需由其他管理員刪除">—</span>'
            : '<button class="btn btn-small btn-danger" data-del="' + esc(r.id) + '">刪除</button>') + '</td>' : '') + '</tr>';
      }).join('') : '<tr><td colspan="4" class="muted">還沒有人抽獎</td></tr>') +
      '</tbody></table>';

    if (!canEdit) return;
    panel.querySelectorAll('[data-del]').forEach(function (b) {
      b.onclick = function () {
        ask('刪除後該成員可以重新抽獎。要把獎品放回籤池嗎？', [
          { label: '刪除並放回獎品', value: 'restock', cls: 'btn-primary' },
          { label: '只刪除紀錄', value: 'only', cls: 'btn-danger' },
        ]).then(function (v) {
          if (v) adminCall('draw.delete', { drawId: b.dataset.del, restock: v === 'restock' }, { ok: '已刪除', btn: b }).catch(function () {});
        });
      };
    });
    var resetBtn = $('btn-reset');
    if (!resetBtn) return;
    resetBtn.onclick = function () {
      ask('清空其他人的抽獎紀錄，讓大家重新抽（你自己的紀錄會保留）。獎品要放回籤池嗎？', [
        { label: '清空並放回獎品', value: 'restock', cls: 'btn-primary' },
        { label: '只清空紀錄', value: 'only', cls: 'btn-danger' },
      ]).then(function (v) {
        if (!v) return null;
        return ask('確定全部重來？此操作無法復原。', [{ label: '確定全部重來', value: v, cls: 'btn-danger' }]);
      }).then(function (v) {
        if (v) adminCall('draws.reset', { restock: v === 'restock' }, { ok: '已全部重來', btn: resetBtn }).catch(function () {});
      });
    };
  }

  function panelAccess(panel, d) {
    var ev = d.event;
    var roles = ev.allowedRoles.map(function (r) { return { id: r.id, label: r.label }; });
    var guildRoles = d.guildRoles || null; // null：後端沒有設定 Bot，只能手動輸入身分組 ID

    panel.innerHTML =
      '<section class="admin-section"><h3>活動開關</h3><div class="row-between"><span>' + statusBadge(ev.status) +
      (ev.closed ? ' <span class="muted small">手動關閉中</span>' : '') + '</span>' +
      (ev.closed
        ? '<button class="btn btn-primary" id="btn-toggle">重新開放</button>'
        : '<button class="btn btn-danger" id="btn-toggle">手動關閉活動</button>') + '</div></section>' +
      '<section class="admin-section"><h3>可參加的身分組</h3><div id="role-box"></div>' +
      '<div class="form-actions"><button class="btn btn-primary" id="btn-save-roles">儲存身分組設定</button>' + unsavedTag('roles') + '</div></section>' +
      '<section class="admin-section"><h3>活動管理員</h3><div id="admin-editor"></div></section>';

    var roleBox = $('role-box');
    var touchRoles = function () { markDirty('roles', '可參加的身分組'); };

    var renderRoles = function () {
      if (guildRoles) {
        // 有 Bot：直接勾選伺服器上的身分組
        var known = guildRoles.map(function (g) { return g.id; });
        var gone = roles.filter(function (r) { return known.indexOf(r.id) < 0; });
        roleBox.innerHTML = '<p class="muted small" id="role-empty"></p><ul class="role-pick">' +
          guildRoles.map(function (g) {
            var on = roles.some(function (r) { return r.id === g.id; });
            return '<li><label><input type="checkbox" data-rid="' + esc(g.id) + '"' + (on ? ' checked' : '') + ' />' +
              '<span class="role-dot" data-color="' + g.color + '"></span>' + esc(g.name) + '</label></li>';
          }).join('') +
          gone.map(function (r) {
            return '<li><label><input type="checkbox" data-rid="' + esc(r.id) + '" checked /><span class="role-dot"></span>' +
              esc(r.label) + ' <span class="muted small">（伺服器上已不存在）</span></label></li>';
          }).join('') + '</ul>';
        roleBox.querySelectorAll('.role-dot[data-color]').forEach(function (dot) {
          var c = Number(dot.dataset.color);
          if (c) dot.style.backgroundColor = '#' + ('00000' + c.toString(16)).slice(-6);
        });
        var syncEmpty = function () {
          var any = roleBox.querySelector('[data-rid]:checked');
          $('role-empty').textContent = any ? '' : '未選擇：伺服器所有成員都可以參加';
        };
        syncEmpty();
        roleBox.querySelectorAll('[data-rid]').forEach(function (cb) {
          cb.onchange = function () {
            var id = cb.dataset.rid;
            roles = roles.filter(function (r) { return r.id !== id; });
            if (cb.checked) {
              var g = guildRoles.filter(function (x) { return x.id === id; })[0];
              roles.push({ id: id, label: g ? g.name : id });
            }
            syncEmpty();
            touchRoles();
          };
        });
        return;
      }
      // 沒有 Bot：手動輸入身分組 ID，名稱自己取
      roleBox.innerHTML = '<ul class="role-list">' + (roles.length ? roles.map(function (r, i) {
        return '<li><input class="role-label" data-i="' + i + '" value="' + esc(r.label) + '" maxlength="40" aria-label="身分組名稱" />' +
          '<span class="muted small">' + esc(r.id) + '</span>' +
          '<button class="btn btn-small btn-danger" data-rm="' + i + '">移除</button></li>';
      }).join('') : '<li class="muted">未設定：伺服器所有成員都可以參加</li>') + '</ul>' +
        '<form id="role-form" class="form-row">' +
        '<label>名稱<input name="label" maxlength="40" required /></label>' +
        '<label class="grow">身分組 ID<input name="id" pattern="\\d{15,21}" required placeholder="在 Discord 對身分組按右鍵 → 複製 ID" /></label>' +
        '<div class="form-actions"><button type="submit" class="btn">加入</button></div></form>';
      roleBox.querySelectorAll('.role-label').forEach(function (inp) {
        inp.oninput = function () { roles[Number(inp.dataset.i)].label = inp.value; touchRoles(); };
      });
      roleBox.querySelectorAll('[data-rm]').forEach(function (b) {
        b.onclick = function () { roles.splice(Number(b.dataset.rm), 1); renderRoles(); touchRoles(); };
      });
      $('role-form').onsubmit = function (e) {
        e.preventDefault();
        var el = e.target.elements;
        var id = el['id'].value.trim();
        if (roles.some(function (r) { return r.id === id; })) { toast('這個身分組已在清單中', true); return; }
        roles.push({ id: id, label: el['label'].value.trim() });
        renderRoles();
        touchRoles();
      };
    };
    renderRoles();

    $('btn-save-roles').onclick = function () {
      adminCall('event.setRoles', { roles: roles }, { ok: '已儲存身分組設定', btn: this, key: 'roles' }).catch(function () {});
    };

    var toggle = $('btn-toggle');
    toggle.onclick = function () {
      var closing = !ev.closed;
      ask(closing
        ? '關閉後成員仍可查看抽獎結果，但無法抽獎。確定關閉？'
        : '重新開放後，成員可以在活動時間內抽獎。確定開放？', [
        { label: closing ? '關閉活動' : '重新開放', value: true, cls: closing ? 'btn-danger' : 'btn-primary' },
      ]).then(function (ok) {
        if (ok) adminCall('event.setClosed', { closed: closing }, { ok: closing ? '已關閉活動' : '已重新開放', btn: toggle }).catch(function () {});
      });
    };

    renderAdminEditor($('admin-editor'), d.admins, d.users || [], function (row, btn) {
      return adminCall('eventAdmin.save', row, { ok: '已更新管理員', btn: btn, key: 'admins' });
    }, { canGrantPrize: d.perms.prize });
  }

  /**
   * 管理員權限編輯器（活動管理員與預設管理員共用）
   * list: [{discordId, name, canPrize, canAccess, isOwner}]；save(row, btn) 回傳 Promise
   */
  function renderAdminEditor(box, list, users, save, opts) {
    opts = opts || {};
    var noPrize = opts.canGrantPrize === false;
    var lockPrize = noPrize ? ' disabled title="你沒有獎項權限，無法變更"' : '';
    var myId = state.me.id;
    var listed = list.map(function (a) { return a.discordId; });
    var candidates = users.filter(function (u) { return listed.indexOf(u.discordId) < 0; });

    box.innerHTML =
      '<table class="table"><thead><tr><th>成員</th>' +
      '<th title="活動設定、獎品、抽獎紀錄">獎項</th><th title="活動開關、身分組、管理員、Log">權限</th><th></th></tr></thead><tbody>' +
      (list.length ? list.map(function (a) {
        var self = a.discordId === myId && !state.isOwner;
        var locked = a.isOwner || self;
        var lockAttr = locked ? ' disabled title="' + (a.isOwner ? '擁有者的權限無法變更' : '不能修改自己的權限') + '"' : '';
        return '<tr data-id="' + esc(a.discordId) + '"><td>' + esc(a.name || a.discordId) + (a.isOwner ? ' ' + B_OWNER : '') +
          (a.discordId === myId ? ' <span class="muted">（你）</span>' : '') + '<div class="sub">ID ' + esc(a.discordId) + '</div></td>' +
          '<td><input type="checkbox" class="cb-prize"' + (a.canPrize ? ' checked' : '') + (locked ? lockAttr : lockPrize) + ' /></td>' +
          '<td><input type="checkbox" class="cb-access"' + (a.canAccess ? ' checked' : '') + lockAttr + ' /></td>' +
          '<td class="actions">' + (locked ? '' : '<button class="btn btn-small" data-save>儲存</button>' +
            (noPrize && a.canPrize ? '' : '<button class="btn btn-small btn-danger" data-remove>移除</button>')) + '</td></tr>';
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
      tr.querySelectorAll('input[type=checkbox]').forEach(function (cb) {
        cb.addEventListener('change', function () {
          markDirty('admins', '管理員權限');
          if (s) s.classList.add('btn-primary');
        });
      });
      if (s) s.onclick = function () {
        save({ discordId: id, canPrize: tr.querySelector('.cb-prize').checked, canAccess: tr.querySelector('.cb-access').checked }, s).catch(function () {});
      };
      if (r) r.onclick = function () {
        ask('確定移除這位管理員？', [{ label: '移除', value: true, cls: 'btn-danger' }]).then(function (ok) {
          if (ok) save({ discordId: id, canPrize: false, canAccess: false }, r).catch(function () {});
        });
      };
    });
    box.querySelector('.add-admin').onsubmit = function (e) {
      e.preventDefault();
      var el = e.target.elements;
      if (!el['discordId'].value) return;
      if (!el['canPrize'].checked && !el['canAccess'].checked) { toast('請至少勾選一種權限', true); return; }
      save({ discordId: el['discordId'].value, canPrize: el['canPrize'].checked, canAccess: el['canAccess'].checked }, submitBtn(e)).catch(function () {});
    };
  }

  /** 分頁 log 區塊：page = {items, total, offset, pageSize}；eventId 為空代表全域 */
  /**
   * 分頁 log 區塊。page = {items, total, offset, pageSize}
   * opts: { eventId: 活動 ID（空 = 系統設定的全部 Log）, filter: 全部 Log 的篩選條件, eventNames: {id: 名稱} }
   */
  function renderLogsBlock(box, page, opts) {
    var shown = page.offset + page.items.length;
    var showEvent = !opts.eventId;
    box.innerHTML =
      '<table class="table logs"><thead><tr><th>時間</th><th>操作者</th>' + (showEvent ? '<th>活動</th>' : '') +
      '<th>內容</th></tr></thead><tbody>' +
      (page.items.length ? page.items.map(function (l) {
        var summary = summarizeLog(l);
        return '<tr><td class="sub nowrap">' + esc(fmtTime(l.time)) + '</td>' +
          '<td>' + esc(l.actorName) + '</td>' +
          (showEvent ? '<td class="sub">' + esc(l.eventId ? ((opts.eventNames || {})[l.eventId] || '（已不存在的活動）') : '—') + '</td>' : '') +
          '<td><b>' + esc(ACTION_LABELS[l.action] || l.action) + '</b>' + (summary ? '　' + esc(summary) : '') +
          '<details class="raw"><summary>原始資料</summary><pre>' + esc(prettyJson(l.detail)) + '</pre></details></td></tr>';
      }).join('') : '<tr><td colspan="4" class="muted">沒有紀錄</td></tr>') +
      '</tbody></table>' +
      '<div class="pager"><span class="muted small">' + (page.items.length ? (page.offset + 1) + '–' + shown + ' / ' : '') + page.total + ' 筆</span>' +
      (page.offset > 0 ? '<button class="btn btn-small" data-off="' + Math.max(0, page.offset - page.pageSize) + '">← 較新</button>' : '') +
      (shown < page.total ? '<button class="btn btn-small" data-off="' + shown + '">較舊 →</button>' : '') + '</div>';
    box.querySelectorAll('[data-off]').forEach(function (b) {
      b.onclick = function () {
        busy(b, api('logs.list', { eventId: opts.eventId || '', filter: opts.filter, offset: Number(b.dataset.off) })).then(function (pg) {
          renderLogsBlock(box, pg, opts);
        }).catch(showErr);
      };
    });
  }

  function prettyJson(s) {
    try { return JSON.stringify(JSON.parse(s), null, 2); } catch (e) { return s; }
  }

  function panelLogs(panel, d) {
    renderLogsBlock(panel, d.logs, { eventId: d.event.id });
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
      '<div class="card"><div class="panel-head"><h2>系統設定</h2>' + visibleTo(B_OWNER) + '</div>' +
      '<nav class="tabs">' + tabs.map(function (t) {
        return '<button class="tab' + (t[0] === state.settingsTab ? ' active' : '') + '" data-tab="' + t[0] + '">' + t[1] + '</button>';
      }).join('') + '</nav><div id="settings-panel"></div></div>';
    $('view-settings').querySelectorAll('.tab').forEach(function (b) {
      b.onclick = function () {
        if (b.dataset.tab === state.settingsTab) return;
        confirmLeave().then(function (ok) {
          if (!ok) return;
          state.settingsTab = b.dataset.tab;
          renderSettings();
        });
      };
    });

    var panel = $('settings-panel');
    var userOptions = function (list) {
      return list.length ? '<option value="">— 選擇成員 —</option>' + list.map(function (u) {
        return '<option value="' + esc(u.discordId) + '">' + esc(u.name) + ' (@' + esc(u.username) + ')</option>';
      }).join('') : '<option value="">沒有可新增的成員</option>';
    };

    if (state.settingsTab === 'create') {
      panel.innerHTML = '<p class="muted small">新活動建立後為關閉狀態，並自動加入預設管理員。</p>' + eventFormHtml(null);
      trackDirty($('event-form'), 'create', '建立活動');
      $('event-form').onsubmit = function (e) {
        e.preventDefault();
        busy(submitBtn(e), api('event.create', readEventForm(e.target))).then(function (r) {
          clearDirty();
          toast('已建立活動');
          location.hash = '#/event/' + r.eventId;
        }).catch(showErr);
      };
    } else if (state.settingsTab === 'defaults') {
      panel.innerHTML = '<h3>建立活動時自動加入的管理員</h3><div id="default-editor"></div>';
      renderAdminEditor($('default-editor'), d.defaultAdmins, d.users, function (row, btn) {
        return busy(btn, api('defaultAdmin.save', row)).then(function (nd) {
          clearDirty();
          state.owner = nd;
          renderSettings();
          toast('已更新預設管理員');
        }).catch(function (e) { showErr(e); throw e; });
      });
    } else if (state.settingsTab === 'sessionAdmins') {
      var listed = d.sessionAdmins.map(function (a) { return a.discordId; });
      var cands = d.users.filter(function (u) { return listed.indexOf(u.discordId) < 0 && u.discordId !== state.me.id; });
      panel.innerHTML =
        '<h3>可以撤銷他人登入的成員</h3>' +
        '<ul class="role-list"><li><span>' + esc(state.me.name) + ' ' + B_OWNER + '</span><span class="muted small">固定</span></li>' +
        d.sessionAdmins.map(function (a) {
          return '<li><span>' + esc(a.name || a.discordId) + ' <span class="muted small">' + esc(a.discordId) + '</span></span>' +
            '<button class="btn btn-small btn-danger" data-rm="' + esc(a.discordId) + '">移除</button></li>';
        }).join('') + '</ul>' +
        '<form class="form-row" id="sa-form"><label class="grow">新增成員（需登入過一次）<select name="discordId" required>' +
        userOptions(cands) + '</select></label><div class="form-actions"><button class="btn btn-primary" type="submit">新增</button></div></form>';
      var saveSa = function (id, enabled, btn) {
        busy(btn, api('sessionAdmin.save', { discordId: id, enabled: enabled })).then(function (nd) {
          state.owner = nd;
          renderSettings();
          toast('已更新登入管理員');
        }).catch(showErr);
      };
      $('sa-form').onsubmit = function (e) {
        e.preventDefault();
        var id = e.target.elements['discordId'].value;
        if (id) saveSa(id, true, submitBtn(e));
      };
      panel.querySelectorAll('[data-rm]').forEach(function (b) {
        b.onclick = function () {
          ask('確定移除這位登入管理員？', [{ label: '移除', value: true, cls: 'btn-danger' }]).then(function (ok) { if (ok) saveSa(b.dataset.rm, false, b); });
        };
      });
    } else {
      renderOwnerLogs(panel, d);
    }
  }

  /** 系統設定的全部 Log，可依活動、類型、操作者篩選 */
  function renderOwnerLogs(panel, d) {
    var f = state.logFilter;
    var eventNames = {};
    d.events.forEach(function (e) { eventNames[e.id] = e.name; });
    var opt = function (value, label, cur) {
      return '<option value="' + esc(value) + '"' + (value === (cur || '') ? ' selected' : '') + '>' + esc(label) + '</option>';
    };
    panel.innerHTML =
      '<form class="form-row log-filter" id="log-filter">' +
      '<label>活動<select name="eventId">' + opt('', '全部', f.eventId) + opt('-', '不屬於活動（全站設定、登入）', f.eventId) +
        d.events.map(function (e) { return opt(e.id, e.name, f.eventId); }).join('') + '</select></label>' +
      '<label>類型<select name="group">' + opt('', '全部', f.group) +
        LOG_GROUPS.map(function (g) { return opt(g[0], g[1], f.group); }).join('') + '</select></label>' +
      '<label>操作者<select name="actorId">' + opt('', '全部', f.actorId) +
        d.users.map(function (u) { return opt(u.discordId, u.name, f.actorId); }).join('') + '</select></label>' +
      '</form><div id="owner-logs"></div>';

    var toApi = function (flt) {
      var g = LOG_GROUPS.filter(function (x) { return x[0] === flt.group; })[0];
      return { eventId: flt.eventId || '', actorId: flt.actorId || '', actions: g ? g[2] : [] };
    };
    var box = $('owner-logs');
    var hasFilter = f.eventId || f.group || f.actorId;
    var show = function (page) { renderLogsBlock(box, page, { filter: toApi(state.logFilter), eventNames: eventNames }); };

    var form = $('log-filter');
    form.onchange = function () {
      var el = form.elements;
      state.logFilter = { eventId: el['eventId'].value, group: el['group'].value, actorId: el['actorId'].value };
      box.classList.add('is-loading');
      api('logs.list', { eventId: '', filter: toApi(state.logFilter), offset: 0 }).then(show).catch(showErr)
        .then(function () { box.classList.remove('is-loading'); });
    };
    if (hasFilter) form.onchange(); else show(d.logs);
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
      '<div class="card"><div class="panel-head"><h2>登入憑證管理</h2>' + visibleTo(B_OWNER + ' 登入管理員') + '</div>' +
      '<table class="table"><thead><tr><th>成員</th><th>登入時間</th><th>到期時間</th><th></th></tr></thead><tbody>' +
      (list.length ? list.map(function (s) {
        return '<tr><td>' + esc(s.name) +
          (s.isOwner ? ' ' + B_OWNER : '') +
          (s.isMine ? ' <span class="muted">（目前這個裝置）</span>' : '') +
          '<div class="sub">ID ' + esc(s.discordId) + '</div></td>' +
          '<td class="sub">' + esc(fmtTime(s.createdAt)) + '</td>' +
          '<td class="sub">' + esc(fmtTime(s.expiresAt)) + '</td>' +
          '<td class="actions">' + (s.canRevoke
            ? '<button class="btn btn-small btn-danger" data-jti="' + esc(s.jti) + '">撤銷</button>' +
              '<button class="btn btn-small btn-danger" data-user="' + esc(s.discordId) + '" data-name="' + esc(s.name) + '">撤銷此人全部</button>'
            : '<span class="muted small" title="擁有者的登入只有擁有者能撤銷">—</span>') + '</td></tr>';
      }).join('') : '<tr><td colspan="4" class="muted">沒有有效的登入</td></tr>') +
      '</tbody></table></div>';

    var after = function (btn, p, msg) {
      return busy(btn, p).then(function (nl) { toast(msg); renderSessions(nl); }).catch(showErr);
    };
    $('view-sessions').querySelectorAll('[data-jti]').forEach(function (b) {
      b.onclick = function () {
        ask('撤銷後該裝置會立刻被登出。確定撤銷？', [{ label: '撤銷', value: true, cls: 'btn-danger' }]).then(function (ok) {
          if (ok) after(b, api('sessions.revoke', { jti: b.dataset.jti }), '已撤銷');
        });
      };
    });
    $('view-sessions').querySelectorAll('[data-user]').forEach(function (b) {
      b.onclick = function () {
        ask('確定撤銷「' + b.dataset.name + '」的所有登入？', [{ label: '全部撤銷', value: true, cls: 'btn-danger' }]).then(function (ok) {
          if (ok) after(b, api('sessions.revokeUser', { discordId: b.dataset.user }), '已撤銷');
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
