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

  /* ---------------- 登入 ---------------- */

  function getToken() {
    var t = sessionStorage.getItem(TOKEN_KEY);
    if (!t) return null;
    try {
      var payload = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (payload.exp * 1000 < Date.now() + 60000) return null; // 一分鐘內過期就當作過期
    } catch (e) { return null; }
    return t;
  }

  function initGoogle() {
    if (!window.google || !google.accounts || !google.accounts.id) {
      setTimeout(initGoogle, 200);
      return;
    }
    google.accounts.id.initialize({
      client_id: CFG.GOOGLE_CLIENT_ID,
      callback: function (resp) {
        sessionStorage.setItem(TOKEN_KEY, resp.credential);
        loadMe();
      },
    });
    google.accounts.id.renderButton($('google-btn'), { theme: 'filled_blue', size: 'large', text: 'signin_with', locale: 'zh-TW' });
    if (getToken()) loadMe(); else showLogin();
  }

  function showLogin() {
    state.me = null;
    $('userbox').classList.add('hidden');
    showView('login');
  }

  function logout() {
    sessionStorage.removeItem(TOKEN_KEY);
    if (window.google && google.accounts) google.accounts.id.disableAutoSelect();
    showLogin();
  }

  /* ---------------- API ---------------- */

  function api(action, payload) {
    var token = getToken();
    if (!token) { showLogin(); return Promise.reject(new Error('請重新登入')); }
    return fetch(CFG.API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // 避免 CORS 預檢
      body: JSON.stringify({ action: action, payload: payload || {}, idToken: token }),
    })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (j.ok) return j.data;
        if (/^AUTH_/.test(j.code)) { logout(); toast(j.error, true); }
        var err = new Error(j.error || '發生錯誤');
        err.code = j.code;
        throw err;
      });
  }

  /* ---------------- 玩家頁 ---------------- */

  function loadMe() {
    showView('loading');
    return api('me').then(function (me) {
      state.me = me;
      $('user-pic').src = safeImg(me.user.picture);
      $('user-name').textContent = me.user.name;
      $('userbox').classList.remove('hidden');
      $('btn-toggle-admin').classList.toggle('hidden', !me.isAdmin);
      renderPlayer();
      showView('player');
      state.view = 'player';
      $('btn-toggle-admin').textContent = '管理後台';
    }).catch(function (e) {
      if (!/^AUTH_/.test(e.code)) { toast(e.message, true); showLogin(); }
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
        '<td>' + esc(r.name) + '<div class="sub">' + esc(r.email) + '</div></td>' +
        '<td><b>' + esc(r.tier) + '</b> ' + esc(r.prizeName) + '</td>' +
        '<td class="actions"><button class="btn btn-small btn-danger" data-del-draw="' + esc(r.id) + '">刪除</button></td>' +
        '</tr>';
    }).join('') : '<tr><td colspan="4" class="muted">還沒有人抽獎</td></tr>';

    $('admin-list').innerHTML = [d.owner].concat(d.admins.filter(function (a) { return a !== d.owner; }))
      .filter(Boolean)
      .map(function (a) {
        return '<li><span>' + esc(a) + (a === d.owner ? ' <span class="muted">（擁有者）</span>' : '') + '</span>' +
          (a === d.owner ? '' : '<button class="btn btn-small btn-danger" data-del-admin="' + esc(a) + '">移除</button>') +
          '</li>';
      }).join('');
  }

  function resetPrizeForm() {
    var f = $('prize-form');
    f.reset();
    f.id.value = '';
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
      var f = e.target;
      var btn = $('prize-submit');
      btn.disabled = true;
      adminCall('admin.savePrize', {
        id: f.id.value,
        tier: f.tier.value,
        name: f.name.value,
        remaining: Number(f.remaining.value),
        imageUrl: f.imageUrl.value,
      }, '已儲存').then(resetPrizeForm).catch(function () {}).then(function () { btn.disabled = false; });
    };
    $('prize-cancel').onclick = resetPrizeForm;

    $('admin-form').onsubmit = function (e) {
      e.preventDefault();
      var f = e.target;
      adminCall('admin.addAdmin', { email: f.email.value }, '已新增管理員').then(function () { f.reset(); }).catch(function () {});
    };

    $('view-admin').addEventListener('click', function (e) {
      var t = e.target.closest('button');
      if (!t) return;
      var d = state.admin;

      if (t.dataset.editPrize) {
        var p = d.prizes.filter(function (x) { return x.id === t.dataset.editPrize; })[0];
        if (!p) return;
        var f = $('prize-form');
        f.id.value = p.id;
        f.tier.value = p.tier;
        f.name.value = p.name;
        f.remaining.value = p.remaining;
        f.imageUrl.value = p.imageUrl;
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
        ask('確定移除管理員 ' + t.dataset.delAdmin + '？', [{ label: '移除', value: true, cls: 'btn-danger' }]).then(function (ok) {
          if (ok) adminCall('admin.removeAdmin', { email: t.dataset.delAdmin }, '已移除').catch(function () {});
        });
      }
    });
  }

  /* ---------------- 啟動 ---------------- */

  $('btn-logout').onclick = logout;
  $('btn-draw').onclick = doDraw;
  $('btn-toggle-admin').onclick = toggleAdmin;
  bindAdmin();

  if (/PASTE_/.test(CFG.GOOGLE_CLIENT_ID + CFG.API_URL)) {
    showView('login');
    $('google-btn').textContent = '⚠️ 尚未設定 config.js（GOOGLE_CLIENT_ID / API_URL）';
  } else {
    initGoogle();
  }
})();
