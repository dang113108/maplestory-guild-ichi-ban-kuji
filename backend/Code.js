/**
 * 公會一番賞 — 後端 API
 *
 * 部署成 Web App（以擁有者身分執行、任何人皆可存取），前端用 POST 呼叫。
 * 使用者用 Discord OAuth2 登入，登入成功後由本程式簽發 session token（HMAC 簽章），
 * 之後每個請求都驗這個 token，不相信前端傳來的任何身分資訊。
 */

var SHEETS = {
  ADMINS: { name: 'Admins', headers: ['discordId', 'name', 'addedBy', 'addedAt'] },
  USERS: { name: 'Users', headers: ['discordId', 'name', 'username', 'avatar', 'lastLogin'] },
  PRIZES: { name: 'Prizes', headers: ['id', 'tier', 'name', 'remaining', 'imageUrl'] },
  DRAWS: { name: 'Draws', headers: ['id', 'time', 'discordId', 'name', 'prizeId', 'tier', 'prizeName'] },
};

var DISCORD_API = 'https://discord.com/api/v10';

/* ------------------------------------------------------------------ */
/* 初次設定：在 Apps Script 編輯器手動執行一次（重複執行也安全）            */
/* ------------------------------------------------------------------ */

function setup() {
  // 從編輯器執行時可取得綁定的試算表，記錄下來供 Web App 使用（ID 不寫進程式碼）
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());

  Object.keys(SHEETS).forEach(function (key) {
    var def = SHEETS[key];
    var sh = ss.getSheetByName(def.name) || ss.insertSheet(def.name);
    sh.getRange(1, 1, 1, def.headers.length).setValues([def.headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  ['工作表1', 'Sheet1'].forEach(function (n) {
    var s = ss.getSheetByName(n);
    if (s && ss.getSheets().length > 1) ss.deleteSheet(s);
  });

  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SESSION_SECRET')) {
    props.setProperty('SESSION_SECRET', Utilities.getUuid() + Utilities.getUuid());
  }

  var missing = [];
  if (!props.getProperty('DISCORD_CLIENT_SECRET')) missing.push('指令碼屬性 DISCORD_CLIENT_SECRET');
  if (/^PASTE_/.test(CONFIG.DISCORD_CLIENT_ID)) missing.push('Config.js 的 DISCORD_CLIENT_ID');
  if (/^PASTE_/.test(CONFIG.OWNER_DISCORD_ID)) missing.push('Config.js 的 OWNER_DISCORD_ID');
  Logger.log(missing.length ? '試算表已建立，但還缺：' + missing.join('、') : '設定完成 ✅');
}

/* ------------------------------------------------------------------ */
/* HTTP 入口                                                           */
/* ------------------------------------------------------------------ */

function doGet() {
  return json_({ ok: true, message: '公會一番賞 API 運作中' });
}

function doPost(e) {
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var data;
    if (req.action === 'login') {
      data = login_(req.payload || {});
    } else {
      var user = verifySession_(req.token);
      data = route_(req.action, req.payload || {}, user);
    }
    return json_({ ok: true, data: data });
  } catch (err) {
    var code = err && err.code ? err.code : 'ERROR';
    if (code === 'ERROR') console.error(err && err.stack ? err.stack : err);
    return json_({ ok: false, code: code, error: String(err && err.message ? err.message : err) });
  }
}

function route_(action, p, user) {
  switch (action) {
    case 'me': return getMe_(user);
    case 'draw': return draw_(user);
  }

  // 以下都需要管理員
  if (!isAdmin_(user.id)) throw apiError_('FORBIDDEN', '你不是管理員');
  switch (action) {
    case 'admin.data': return getAdminData_();
    case 'admin.savePrize': return savePrize_(p);
    case 'admin.deletePrize': return deletePrize_(p.id);
    case 'admin.deleteDraw': return deleteDraw_(p.id, !!p.restock);
    case 'admin.resetDraws': return resetDraws_(!!p.restock);
    case 'admin.addAdmin': return addAdmin_(p.discordId, user);
    case 'admin.removeAdmin': return removeAdmin_(p.discordId);
  }
  throw apiError_('BAD_REQUEST', '未知的動作：' + action);
}

/* ------------------------------------------------------------------ */
/* Discord 登入                                                         */
/* ------------------------------------------------------------------ */

function login_(p) {
  var code = String(p.code || '');
  var redirectUri = String(p.redirectUri || '');
  if (!code) throw apiError_('BAD_REQUEST', '缺少授權碼');
  if (CONFIG.ALLOWED_REDIRECT_URIS.indexOf(redirectUri) < 0) throw apiError_('BAD_REQUEST', '不允許的導回網址');

  var secret = PropertiesService.getScriptProperties().getProperty('DISCORD_CLIENT_SECRET');
  if (!secret) throw apiError_('NOT_SETUP', '伺服器尚未設定 Discord Client Secret');

  // 1. 用授權碼換 access token
  var tokenRes = discordFetch_(DISCORD_API + '/oauth2/token', {
    method: 'post',
    contentType: 'application/x-www-form-urlencoded',
    payload: {
      client_id: CONFIG.DISCORD_CLIENT_ID,
      client_secret: secret,
      grant_type: 'authorization_code',
      code: code,
      redirect_uri: redirectUri,
    },
  });
  if (tokenRes.status !== 200) throw apiError_('AUTH_INVALID', 'Discord 登入失敗，請再試一次');
  var accessToken = tokenRes.body.access_token;
  var auth = { headers: { Authorization: 'Bearer ' + accessToken } };

  // 2. 取得使用者資料
  var meRes = discordFetch_(DISCORD_API + '/users/@me', auth);
  if (meRes.status !== 200) throw apiError_('AUTH_INVALID', '無法取得 Discord 帳號資料');
  var du = meRes.body;
  var name = du.global_name || du.username;

  // 3. 檢查公會成員資格
  if (CONFIG.GUILD_ID) {
    var memRes = discordFetch_(DISCORD_API + '/users/@me/guilds/' + CONFIG.GUILD_ID + '/member', auth);
    if (memRes.status === 404) throw apiError_('NOT_MEMBER', '你不是公會 Discord 伺服器的成員');
    if (memRes.status !== 200) throw apiError_('AUTH_INVALID', '無法確認公會成員資格，請再試一次');
    var member = memRes.body;
    if (CONFIG.REQUIRED_ROLE_IDS.length) {
      var hasRole = (member.roles || []).some(function (r) { return CONFIG.REQUIRED_ROLE_IDS.indexOf(r) >= 0; });
      if (!hasRole) throw apiError_('NOT_MEMBER', '你沒有參加抽獎所需的身分組');
    }
    if (member.nick) name = member.nick;
  }

  var user = { id: String(du.id), name: name, username: du.username, avatar: avatarUrl_(du) };
  upsertUser_(user);

  return { token: signSession_(user), user: user };
}

/** 呼叫 Discord API；遇到 429 會依 retry_after 重試一次 */
function discordFetch_(url, opts) {
  var options = Object.assign({ muteHttpExceptions: true }, opts);
  for (var attempt = 0; attempt < 2; attempt++) {
    var res = UrlFetchApp.fetch(url, options);
    var status = res.getResponseCode();
    var body = {};
    try { body = JSON.parse(res.getContentText()); } catch (e) { /* 非 JSON（例如 Cloudflare 錯誤頁） */ }
    if (status === 429 && attempt === 0) {
      var wait = Math.min(Number(body.retry_after) || 1, 5);
      Utilities.sleep(wait * 1000);
      continue;
    }
    if (status === 429) throw apiError_('BUSY', 'Discord 目前限制連線，請稍後再試');
    return { status: status, body: body };
  }
}

function avatarUrl_(du) {
  if (du.avatar) return 'https://cdn.discordapp.com/avatars/' + du.id + '/' + du.avatar + '.png?size=64';
  return 'https://cdn.discordapp.com/embed/avatars/0.png';
}

function upsertUser_(user) {
  withLock_(function () {
    var row = findRow_(SHEETS.USERS, 'discordId', user.id);
    var values = [[user.id, user.name, user.username, user.avatar, new Date()]];
    if (row) getSheet_(SHEETS.USERS).getRange(row._row, 1, 1, 5).setValues(values);
    else getSheet_(SHEETS.USERS).appendRow(values[0]);
  });
}

/* ------------------------------------------------------------------ */
/* Session token：base64url(payload) + "." + base64url(HMAC-SHA256)    */
/* ------------------------------------------------------------------ */

function signSession_(user) {
  var payload = {
    id: user.id,
    name: user.name,
    avatar: user.avatar,
    exp: Date.now() + CONFIG.SESSION_HOURS * 3600 * 1000,
  };
  var body = Utilities.base64EncodeWebSafe(JSON.stringify(payload), Utilities.Charset.UTF_8);
  return body + '.' + hmac_(body);
}

function verifySession_(token) {
  if (!token) throw apiError_('AUTH_REQUIRED', '請先登入');
  var parts = String(token).split('.');
  if (parts.length !== 2 || !safeEqual_(hmac_(parts[0]), parts[1])) throw apiError_('AUTH_INVALID', '登入憑證無效，請重新登入');
  var payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8'));
  if (!(payload.exp > Date.now())) throw apiError_('AUTH_EXPIRED', '登入已過期，請重新登入');
  return { id: String(payload.id), name: payload.name, avatar: payload.avatar };
}

function hmac_(s) {
  var secret = PropertiesService.getScriptProperties().getProperty('SESSION_SECRET');
  if (!secret) throw apiError_('NOT_SETUP', '系統尚未初始化，請管理員先執行 setup()');
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(s, secret));
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* ------------------------------------------------------------------ */
/* 一般使用者                                                           */
/* ------------------------------------------------------------------ */

function getMe_(user) {
  return {
    user: user,
    isAdmin: isAdmin_(user.id),
    myDraw: findDrawByUser_(user.id),
    prizes: getPrizeSummary_(),
  };
}

function draw_(user) {
  return withLock_(function () {
    if (findDrawByUser_(user.id)) throw apiError_('ALREADY_DRAWN', '你已經抽過了');

    var prizes = readRows_(SHEETS.PRIZES);
    var pool = 0;
    prizes.forEach(function (p) { pool += Math.max(0, Number(p.remaining) || 0); });
    if (pool <= 0) throw apiError_('SOLD_OUT', '獎品已全部抽完');

    // 一番賞：把每一張剩下的籤都放進籤池，隨機抽一張
    var ticket = Math.floor(Math.random() * pool);
    var picked = null;
    for (var i = 0; i < prizes.length; i++) {
      ticket -= Math.max(0, Number(prizes[i].remaining) || 0);
      if (ticket < 0) { picked = prizes[i]; break; }
    }

    getSheet_(SHEETS.PRIZES).getRange(picked._row, 4).setValue(Number(picked.remaining) - 1);
    var record = {
      id: Utilities.getUuid(),
      time: new Date(),
      discordId: user.id,
      name: user.name,
      prizeId: picked.id,
      tier: picked.tier,
      prizeName: picked.name,
    };
    appendObject_(SHEETS.DRAWS, record);

    return {
      draw: serializeDraw_(record),
      imageUrl: picked.imageUrl || '',
      prizes: getPrizeSummary_(),
    };
  }, '抽獎人數眾多，請稍後再試');
}

/* ------------------------------------------------------------------ */
/* 管理員                                                               */
/* ------------------------------------------------------------------ */

function getAdminData_() {
  var users = readRows_(SHEETS.USERS).map(function (u) {
    return { discordId: String(u.discordId), name: u.name, username: u.username, avatar: u.avatar };
  });
  var userMap = {};
  users.forEach(function (u) { userMap[u.discordId] = u; });

  var adminIds = [CONFIG.OWNER_DISCORD_ID];
  readRows_(SHEETS.ADMINS).forEach(function (a) {
    var id = String(a.discordId);
    if (adminIds.indexOf(id) < 0) adminIds.push(id);
  });

  return {
    prizes: getPrizeSummary_(),
    draws: readRows_(SHEETS.DRAWS).map(serializeDraw_).reverse(),
    admins: adminIds.map(function (id) {
      var u = userMap[id] || {};
      return { discordId: id, name: u.name || '（尚未登入過）', username: u.username || '', isOwner: id === CONFIG.OWNER_DISCORD_ID };
    }),
    users: users,
  };
}

function savePrize_(p) {
  var tier = String(p.tier || '').trim();
  var name = String(p.name || '').trim();
  var remaining = Number(p.remaining);
  var imageUrl = String(p.imageUrl || '').trim();
  if (!tier || !name) throw apiError_('BAD_REQUEST', '請填寫賞別與獎品名稱');
  if (!(remaining >= 0) || Math.floor(remaining) !== remaining) throw apiError_('BAD_REQUEST', '剩餘數量必須是 0 以上的整數');
  if (imageUrl && !/^https:\/\//i.test(imageUrl)) throw apiError_('BAD_REQUEST', '圖片網址必須是 https 開頭');

  return withLock_(function () {
    var sh = getSheet_(SHEETS.PRIZES);
    if (p.id) {
      var row = findRow_(SHEETS.PRIZES, 'id', p.id);
      if (!row) throw apiError_('NOT_FOUND', '找不到這個獎品');
      sh.getRange(row._row, 2, 1, 4).setValues([[tier, name, remaining, imageUrl]]);
    } else {
      appendObject_(SHEETS.PRIZES, { id: Utilities.getUuid(), tier: tier, name: name, remaining: remaining, imageUrl: imageUrl });
    }
    return getAdminData_();
  });
}

function deletePrize_(id) {
  return withLock_(function () {
    var row = findRow_(SHEETS.PRIZES, 'id', id);
    if (!row) throw apiError_('NOT_FOUND', '找不到這個獎品');
    getSheet_(SHEETS.PRIZES).deleteRow(row._row);
    return getAdminData_();
  });
}

/** 刪除一筆抽獎紀錄，讓這個人可以重抽；restock = true 時把獎品放回籤池 */
function deleteDraw_(id, restock) {
  return withLock_(function () {
    var row = findRow_(SHEETS.DRAWS, 'id', id);
    if (!row) throw apiError_('NOT_FOUND', '找不到這筆紀錄');
    if (restock) {
      var prize = findRow_(SHEETS.PRIZES, 'id', row.prizeId);
      if (prize) getSheet_(SHEETS.PRIZES).getRange(prize._row, 4).setValue(Number(prize.remaining) + 1);
    }
    getSheet_(SHEETS.DRAWS).deleteRow(row._row);
    return getAdminData_();
  });
}

/** 清空所有抽獎紀錄，讓所有人都能重抽；restock = true 時把抽出的獎品全部放回籤池 */
function resetDraws_(restock) {
  return withLock_(function () {
    var draws = readRows_(SHEETS.DRAWS);
    if (restock) {
      var back = {};
      draws.forEach(function (d) { back[d.prizeId] = (back[d.prizeId] || 0) + 1; });
      var prizeSheet = getSheet_(SHEETS.PRIZES);
      readRows_(SHEETS.PRIZES).forEach(function (p) {
        if (back[p.id]) prizeSheet.getRange(p._row, 4).setValue((Number(p.remaining) || 0) + back[p.id]);
      });
    }
    var sh = getSheet_(SHEETS.DRAWS);
    if (sh.getLastRow() > 1) sh.deleteRows(2, sh.getLastRow() - 1);
    return getAdminData_();
  });
}

function addAdmin_(discordId, byUser) {
  discordId = String(discordId || '').trim();
  if (!/^\d{15,21}$/.test(discordId)) throw apiError_('BAD_REQUEST', 'Discord user ID 格式不正確');
  return withLock_(function () {
    if (!isAdmin_(discordId)) {
      var u = findRow_(SHEETS.USERS, 'discordId', discordId);
      getSheet_(SHEETS.ADMINS).appendRow([discordId, u ? u.name : '', byUser.id, new Date()]);
    }
    return getAdminData_();
  });
}

function removeAdmin_(discordId) {
  discordId = String(discordId || '').trim();
  if (discordId === CONFIG.OWNER_DISCORD_ID) throw apiError_('BAD_REQUEST', '不能移除擁有者');
  return withLock_(function () {
    var sh = getSheet_(SHEETS.ADMINS);
    var rows = readRows_(SHEETS.ADMINS);
    for (var i = rows.length - 1; i >= 0; i--) {
      if (String(rows[i].discordId) === discordId) sh.deleteRow(rows[i]._row);
    }
    return getAdminData_();
  });
}

/* ------------------------------------------------------------------ */
/* 資料存取工具                                                         */
/* ------------------------------------------------------------------ */

function getSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw apiError_('NOT_SETUP', '系統尚未初始化，請管理員先執行 setup()');
  return SpreadsheetApp.openById(id);
}

function getSheet_(def) {
  var sh = getSpreadsheet_().getSheetByName(def.name);
  if (!sh) throw apiError_('NOT_SETUP', '系統尚未初始化，請管理員先執行 setup()');
  return sh;
}

/** 讀取整張表，回傳物件陣列，每筆附上 _row（實際列號） */
function readRows_(def) {
  var sh = getSheet_(def);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var values = sh.getRange(2, 1, last - 1, def.headers.length).getValues();
  var out = [];
  values.forEach(function (r, i) {
    if (r.join('') === '') return;
    var obj = { _row: i + 2 };
    def.headers.forEach(function (h, j) { obj[h] = r[j]; });
    out.push(obj);
  });
  return out;
}

function appendObject_(def, obj) {
  getSheet_(def).appendRow(def.headers.map(function (h) { return obj[h] === undefined ? '' : obj[h]; }));
}

function findRow_(def, key, value) {
  if (value === undefined || value === null || value === '') return null;
  var rows = readRows_(def);
  for (var i = 0; i < rows.length; i++) if (String(rows[i][key]) === String(value)) return rows[i];
  return null;
}

function findDrawByUser_(discordId) {
  var row = findRow_(SHEETS.DRAWS, 'discordId', discordId);
  return row ? serializeDraw_(row) : null;
}

function getPrizeSummary_() {
  var drawnCount = {};
  readRows_(SHEETS.DRAWS).forEach(function (d) {
    drawnCount[d.prizeId] = (drawnCount[d.prizeId] || 0) + 1;
  });
  return readRows_(SHEETS.PRIZES).map(function (p) {
    var remaining = Number(p.remaining) || 0;
    var drawn = drawnCount[p.id] || 0;
    return { id: p.id, tier: p.tier, name: p.name, remaining: remaining, total: remaining + drawn, imageUrl: p.imageUrl || '' };
  });
}

function serializeDraw_(d) {
  return {
    id: d.id,
    time: d.time instanceof Date ? d.time.toISOString() : String(d.time),
    discordId: String(d.discordId),
    name: d.name,
    prizeId: d.prizeId,
    tier: d.tier,
    prizeName: d.prizeName,
  };
}

function isAdmin_(discordId) {
  discordId = String(discordId || '');
  if (!discordId) return false;
  if (discordId === CONFIG.OWNER_DISCORD_ID) return true;
  return !!findRow_(SHEETS.ADMINS, 'discordId', discordId);
}

function withLock_(fn, busyMessage) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw apiError_('BUSY', busyMessage || '系統忙碌中，請稍後再試');
  try {
    var result = fn();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

function apiError_(code, message) {
  var err = new Error(message);
  err.code = code;
  return err;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
