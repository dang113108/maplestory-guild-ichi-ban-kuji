(function () {
  'use strict';

  var CFG = window.APP_CONFIG || {};
  var TOKEN_KEY = 'kuji_id_token';
  var state = { me: null, admin: null, view: 'player' };

  /* ---------------- 小工具 ---------------- */

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function safeImg(url) {
    return /^https:\/\//i.test(url || '') ? url : '';
  }

  function fmtTime(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return esc(iso);
    return d.toLocaleString('zh-TW', { hour12: false });
  }

  function showView(name) {
    ['loading', 'login', 'player', 'admin'].forEach(function (v) {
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
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 3000);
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

  /* ---------------- 登入（Discord OAuth2 authorization code） ---------------- */

  var STATE_KEY = 'kuji_oauth_state';
  // 導回網址：目前頁面去掉 query 與 index.html，需與 Discord 後台登記的一致
  var REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, '');

  function getToken() {
    var t = localStorage.getItem(TOKEN_KEY);
    if (!t) return null;
    try {
      var b64 = t.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
      var payload = JSON.parse(decodeURIComponent(escape(atob(b64))));
      if (payload.exp < Date.now() + 60000) return null; // 一分鐘內過期就當作過期
    } catch (e) { return null; }
    return t;
  }

  function startLogin() {
    var arr = new Uint8Array(16);
    crypto.getRandomValues(arr);
    var st = Array.prototype.map.call(arr, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    sessionStorage.setItem(STATE_KEY, st);
    var params = new URLSearchParams({
      client_id: CFG.DISCORD_CLIENT_ID,
      response_type: 'code',
      redirect_uri: REDIRECT_URI,
      scope: 'identify guilds.members.read',
      state: st,
      prompt: 'none',
    });
    location.href = 'https://discord.com/oauth2/authorize?' + params.toString();
  }

  /** 處理 Discord 導回來的 ?code=...&state=... */
  function handleOAuthCallback() {
    var q = new URLSearchParams(location.search);
    if (!q.has('code') && !q.has('error')) return false;

    history.replaceState(null, '', REDIRECT_URI); // 清掉網址上的 code
    var expected = sessionStorage.getItem(STATE_KEY);
    sessionStorage.removeItem(STATE_KEY);

    if (q.has('error')) {
      showLogin('已取消 Discord 授權');
      return true;
    }
    if (!expected || q.get('state') !== expected) {
      showLogin('登入驗證失敗，請重新登入');
      return true;
    }

    showView('loading');
    post({ action: 'login', payload: { code: q.get('code'), redirectUri: REDIRECT_URI } })
      .then(function (data) {
        localStorage.setItem(TOKEN_KEY, data.token);
        loadMe();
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

  /* ---------------- API ---------------- */

  function post(body) {
    return fetch(CFG.API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // 避免 CORS 預檢
      body: JSON.stringify(body),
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
    if (!token) { logout('請重新登入'); return Promise.reject(Object.assign(new Error('請重新登入'), { code: 'AUTH_REQUIRED' })); }
    return post({ action: action, payload: payload || {}, token: token })
      .catch(function (e) {
        if (/^AUTH_/.test(e.code)) logout(e.message);
        throw e;
      });
  }

  /* ---------------- 玩家頁 ---------------- */

  function loadMe() {
    showView('loading');
    return api('me').then(function (me) {
      state.me = me;
      $('user-pic').src = safeImg(me.user.avatar);
      $('user-name').textContent = me.user.name;
      $('userbox').classList.remove('hidden');
      $('btn-toggle-admin').classList.toggle('hidden', !me.isAdmin);
      renderPlayer();
      showView('player');
      state.view = 'player';
      $('btn-toggle-admin').textContent = '管理後台';
    }).catch(function (e) {
      if (!/^AUTH_/.test(e.code)) showLogin(e.message);
    });
  }

  function renderPrizeBoard(prizes) {
    var left = 0, total = 0;
    prizes.forEach(function (p) { left += p.remaining; total += p.total; });
    $('pool-summary').textContent = prizes.length ? '剩餘 ' + left + ' / ' + total + ' 張籤' : '管理員還沒有設定獎品';
    $('prize-board').innerHTML = prizes.map(function (p) {
      var img = safeImg(p.imageUrl);
      return '<div class="prize' + (p.remaining ? '' : ' empty') + '">' +
        (img ? '<img src="' + esc(img) + '" alt="" loading="lazy" />' : '') +
        '<span class="tier">' + esc(p.tier) + '</span>' +
        '<div class="name">' + esc(p.name) + '</div>' +
        '<div class="count">剩 ' + p.remaining + ' / ' + p.total + '</div>' +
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
      '<p class="muted">抽獎時間：' + fmtTime(draw.time) + '</p>' +
      '</div>';
  }

  function renderPlayer() {
    var me = state.me;
    var left = renderPrizeBoard(me.prizes);
    $('draw-ready').classList.add('hidden');
    $('draw-done').classList.add('hidden');
    $('draw-soldout').classList.add('hidden');

    if (me.myDraw) {
      var prize = me.prizes.filter(function (p) { return p.id === me.myDraw.prizeId; })[0];
      $('draw-done').innerHTML = resultHtml(me.myDraw, prize && prize.imageUrl);
      $('draw-done').classList.remove('hidden');
    } else if (left <= 0) {
      $('draw-soldout').classList.toggle('hidden', me.prizes.length === 0);
    } else {
      $('ticket').className = 'ticket';
      $('btn-draw').disabled = false;
      $('draw-ready').classList.remove('hidden');
    }
  }

  function doDraw() {
    ask('每人只能抽一次，確定要抽嗎？', [{ label: '抽！', value: true, cls: 'btn-primary' }]).then(function (ok) {
      if (!ok) return;
      var btn = $('btn-draw');
      var ticket = $('ticket');
      btn.disabled = true;
      ticket.classList.add('shaking');

      Promise.all([api('draw'), sleep(1500)]).then(function (res) {
        var r = res[0];
        var img = safeImg(r.imageUrl);
        $('ticket-back').innerHTML =
          '<div class="tier">' + esc(r.draw.tier) + '</div>' +
          (img ? '<img src="' + esc(img) + '" alt="" />' : '') +
          '<div class="name">' + esc(r.draw.prizeName) + '</div>';
        ticket.classList.remove('shaking');
        ticket.classList.add('flipped');
        btn.classList.add('hidden');
        state.me.myDraw = r.draw;
        state.me.prizes = r.prizes;
        renderPrizeBoard(r.prizes);
        return sleep(2500).then(function () {
          btn.classList.remove('hidden');
          renderPlayer();
        });
      }).catch(function (e) {
        ticket.classList.remove('shaking');
        toast(e.message, true);
        if (e.code === 'ALREADY_DRAWN' || e.code === 'SOLD_OUT') loadMe();
        else btn.disabled = false;
      });
    });
  }

  /* ---------------- 管理後台 ---------------- */

  function toggleAdmin() {
    if (state.view === 'admin') {
      loadMe();
      return;
    }
    state.view = 'admin';
    $('btn-toggle-admin').textContent = '回到抽獎';
    showView('loading');
    api('admin.data').then(function (d) {
      renderAdmin(d);
      showView('admin');
    }).catch(function (e) { toast(e.message, true); loadMe(); });
  }

  function adminCall(action, payload, okMsg) {
    return api(action, payload).then(function (d) {
      renderAdmin(d);
      if (okMsg) toast(okMsg);
      return d;
    }).catch(function (e) { toast(e.message, true); throw e; });
  }

  function renderAdmin(d) {
    state.admin = d;

    $('prize-tbody').innerHTML = d.prizes.length ? d.prizes.map(function (p) {
      return '<tr>' +
        '<td><b>' + esc(p.tier) + '</b></td>' +
        '<td>' + esc(p.name) + '</td>' +
        '<td>' + p.remaining + ' / ' + p.total + '</td>' +
        '<td class="actions">' +
        '<button class="btn btn-small" data-edit-prize="' + esc(p.id) + '">編輯</button>' +
        '<button class="btn btn-small btn-danger" data-del-prize="' + esc(p.id) + '">刪除</button>' +
        '</td></tr>';
    }).join('') : '<tr><td colspan="4" class="muted">尚未設定獎品</td></tr>';

    $('draw-count').textContent = '（' + d.draws.length + ' 筆）';
    $('draw-tbody').innerHTML = d.draws.length ? d.draws.map(function (r) {
      return '<tr>' +
        '<td class="sub">' + fmtTime(r.time) + '</td>' +
        '<td>' + esc(r.name) + '<div class="sub">ID ' + esc(r.discordId) + '</div></td>' +
        '<td><b>' + esc(r.tier) + '</b> ' + esc(r.prizeName) + '</td>' +
        '<td class="actions"><button class="btn btn-small btn-danger" data-del-draw="' + esc(r.id) + '">刪除</button></td>' +
        '</tr>';
    }).join('') : '<tr><td colspan="4" class="muted">還沒有人抽獎</td></tr>';

    $('admin-list').innerHTML = d.admins.map(function (a) {
      return '<li><span>' + esc(a.name) +
        (a.username ? ' <span class="muted">@' + esc(a.username) + '</span>' : '') +
        (a.isOwner ? ' <span class="muted">（擁有者）</span>' : '') + '</span>' +
        (a.isOwner ? '' : '<button class="btn btn-small btn-danger" data-del-admin="' + esc(a.discordId) + '" data-name="' + esc(a.name) + '">移除</button>') +
        '</li>';
    }).join('');

    var adminIds = d.admins.map(function (a) { return a.discordId; });
    var candidates = d.users.filter(function (u) { return adminIds.indexOf(u.discordId) < 0; });
    $('admin-form').elements['discordId'].innerHTML = candidates.length
      ? '<option value="">— 選擇成員 —</option>' + candidates.map(function (u) {
        return '<option value="' + esc(u.discordId) + '">' + esc(u.name) + ' (@' + esc(u.username) + ')</option>';
      }).join('')
      : '<option value="">沒有可新增的成員</option>';
  }

  function resetPrizeForm() {
    var f = $('prize-form');
    f.reset();
    f.elements['id'].value = '';
    $('prize-submit').textContent = '新增獎品';
    $('prize-cancel').classList.add('hidden');
  }

  function bindAdmin() {
    document.querySelectorAll('.tab').forEach(function (tab) {
      tab.onclick = function () {
        document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t === tab); });
        document.querySelectorAll('.tab-panel').forEach(function (p) {
          p.classList.toggle('hidden', p.dataset.panel !== tab.dataset.tab);
        });
      };
    });

    $('prize-form').onsubmit = function (e) {
      e.preventDefault();
      var el = e.target.elements;
      var btn = $('prize-submit');
      btn.disabled = true;
      adminCall('admin.savePrize', {
        id: el['id'].value,
        tier: el['tier'].value,
        name: el['name'].value,
        remaining: Number(el['remaining'].value),
        imageUrl: el['imageUrl'].value,
      }, '已儲存').then(resetPrizeForm).catch(function () {}).then(function () { btn.disabled = false; });
    };
    $('prize-cancel').onclick = resetPrizeForm;

    $('btn-reset-draws').onclick = function () {
      var n = state.admin ? state.admin.draws.length : 0;
      if (!n) { toast('目前沒有抽獎紀錄'); return; }
      ask('要清空全部 ' + n + ' 筆抽獎紀錄，讓所有人重新抽獎嗎？抽出的獎品要放回籤池嗎？', [
        { label: '清空並放回獎品', value: 'restock', cls: 'btn-primary' },
        { label: '只清空紀錄', value: 'only', cls: 'btn-danger' },
      ]).then(function (v) {
        if (!v) return null;
        return ask('最後確認：刪除 ' + n + ' 筆紀錄' + (v === 'restock' ? '並放回獎品' : '（獎品不放回）') + '，此操作無法復原。', [
          { label: '確定全部重來', value: v, cls: 'btn-danger' },
        ]);
      }).then(function (v) {
        if (v) adminCall('admin.resetDraws', { restock: v === 'restock' }, '已全部重來').catch(function () {});
      });
    };

    $('admin-form').onsubmit = function (e) {
      e.preventDefault();
      var id = e.target.elements['discordId'].value;
      if (!id) return;
      adminCall('admin.addAdmin', { discordId: id }, '已新增管理員').catch(function () {});
    };

    $('view-admin').addEventListener('click', function (e) {
      var t = e.target.closest('button');
      if (!t) return;
      var d = state.admin;

      if (t.dataset.editPrize) {
        var p = d.prizes.filter(function (x) { return x.id === t.dataset.editPrize; })[0];
        if (!p) return;
        var f = $('prize-form');
        var el = f.elements;
        el['id'].value = p.id;
        el['tier'].value = p.tier;
        el['name'].value = p.name;
        el['remaining'].value = p.remaining;
        el['imageUrl'].value = p.imageUrl;
        $('prize-submit').textContent = '儲存變更';
        $('prize-cancel').classList.remove('hidden');
        f.scrollIntoView({ behavior: 'smooth' });
      } else if (t.dataset.delPrize) {
        ask('確定刪除這個獎品？（已抽出的紀錄會保留）', [{ label: '刪除', value: true, cls: 'btn-danger' }]).then(function (ok) {
          if (ok) adminCall('admin.deletePrize', { id: t.dataset.delPrize }, '已刪除').catch(function () {});
        });
      } else if (t.dataset.delDraw) {
        ask('刪除這筆紀錄後，該成員可以重新抽獎。要把抽到的獎品放回籤池嗎？', [
          { label: '刪除並放回獎品', value: 'restock', cls: 'btn-primary' },
          { label: '只刪除紀錄', value: 'only', cls: 'btn-danger' },
        ]).then(function (v) {
          if (v) adminCall('admin.deleteDraw', { id: t.dataset.delDraw, restock: v === 'restock' }, '已刪除').catch(function () {});
        });
      } else if (t.dataset.delAdmin) {
        ask('確定移除管理員 ' + t.dataset.name + '？', [{ label: '移除', value: true, cls: 'btn-danger' }]).then(function (ok) {
          if (ok) adminCall('admin.removeAdmin', { discordId: t.dataset.delAdmin }, '已移除').catch(function () {});
        });
      }
    });
  }

  /* ---------------- 啟動 ---------------- */

  $('btn-logout').onclick = function () { logout(); };
  $('btn-login').onclick = startLogin;
  $('btn-draw').onclick = doDraw;
  $('btn-toggle-admin').onclick = toggleAdmin;
  bindAdmin();

  if (/PASTE_/.test(CFG.DISCORD_CLIENT_ID + CFG.API_URL)) {
    showLogin('⚠️ 尚未設定 config.js（DISCORD_CLIENT_ID / API_URL）');
    $('btn-login').disabled = true;
  } else if (!handleOAuthCallback()) {
    if (getToken()) loadMe(); else showLogin();
  }
})();
