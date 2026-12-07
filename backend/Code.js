/**
 * 公會一番賞 — 後端 API
 *
 * 部署成 Web App（以擁有者身分執行、任何人皆可存取），前端用 POST 呼叫。
 * 使用者身分一律由 Google ID token 驗證，不相信前端傳來的 email。
 */

var SHEETS = {
  ADMINS: { name: 'Admins', headers: ['email', 'addedBy', 'addedAt'] },
  PRIZES: { name: 'Prizes', headers: ['id', 'tier', 'name', 'remaining', 'imageUrl'] },
  DRAWS: { name: 'Draws', headers: ['id', 'time', 'email', 'name', 'prizeId', 'tier', 'prizeName'] },
};

/* ------------------------------------------------------------------ */
/* 初次設定：在 Apps Script 編輯器手動執行一次                            */
/* ------------------------------------------------------------------ */

function setup() {
  var ss = getSpreadsheet_();
  Object.keys(SHEETS).forEach(function (key) {
    var def = SHEETS[key];
    var sh = ss.getSheetByName(def.name) || ss.insertSheet(def.name);
    sh.getRange(1, 1, 1, def.headers.length).setValues([def.headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  var defaultSheet = ss.getSheetByName('工作表1') || ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 1) ss.deleteSheet(defaultSheet);

  var owner = Session.getEffectiveUser().getEmail().toLowerCase();
  PropertiesService.getScriptProperties().setProperty('OWNER_EMAIL', owner);
  if (!isAdmin_(owner)) {
    getSheet_(SHEETS.ADMINS).appendRow([owner, 'setup', new Date()]);
  }
  Logger.log('設定完成，擁有者／第一位管理員：' + owner);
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
    var user = verifyIdToken_(req.idToken);
    var data = route_(req.action, req.payload || {}, user);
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
  if (!isAdmin_(user.email)) throw apiError_('FORBIDDEN', '你不是管理員');
  switch (action) {
    case 'admin.data': return getAdminData_();
    case 'admin.savePrize': return savePrize_(p);
    case 'admin.deletePrize': return deletePrize_(p.id);
    case 'admin.deleteDraw': return deleteDraw_(p.id, !!p.restock);
    case 'admin.addAdmin': return addAdmin_(p.email, user);
    case 'admin.removeAdmin': return removeAdmin_(p.email);
  }
  throw apiError_('BAD_REQUEST', '未知的動作：' + action);
}

/* ------------------------------------------------------------------ */
/* 身分驗證                                                             */
/* ------------------------------------------------------------------ */

function verifyIdToken_(idToken) {
  if (!idToken) throw apiError_('AUTH_REQUIRED', '請先登入');

  var cache = CacheService.getScriptCache();
  var cacheKey = 'tok:' + sha256Hex_(idToken);
  var cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);

  var res = UrlFetchApp.fetch(
    'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken),
    { muteHttpExceptions: true }
  );
  if (res.getResponseCode() !== 200) throw apiError_('AUTH_EXPIRED', '登入已過期，請重新登入');

  var info = JSON.parse(res.getContentText());
  var validIss = info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com';
  if (info.aud !== CONFIG.GOOGLE_CLIENT_ID || !validIss) throw apiError_('AUTH_INVALID', '登入憑證無效');
  if (String(info.email_verified) !== 'true') throw apiError_('AUTH_INVALID', 'Email 尚未驗證');

  var nowSec = Math.floor(Date.now() / 1000);
  var ttl = Number(info.exp) - nowSec;
  if (ttl <= 0) throw apiError_('AUTH_EXPIRED', '登入已過期，請重新登入');

  var user = {
    email: String(info.email).toLowerCase(),
    name: info.name || info.email,
    picture: info.picture || '',
  };
  cache.put(cacheKey, JSON.stringify(user), Math.min(ttl, 3600));
  return user;
}

/* ------------------------------------------------------------------ */
/* 一般使用者                                                           */
/* ------------------------------------------------------------------ */

function getMe_(user) {
  return {
    user: user,
    isAdmin: isAdmin_(user.email),
    myDraw: findDrawByEmail_(user.email),
    prizes: getPrizeSummary_(),
  };
}

function draw_(user) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw apiError_('BUSY', '抽獎人數眾多，請稍後再試');
  try {
    if (findDrawByEmail_(user.email)) throw apiError_('ALREADY_DRAWN', '你已經抽過了');

    var sh = getSheet_(SHEETS.PRIZES);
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

    sh.getRange(picked._row, 4).setValue(Number(picked.remaining) - 1);
    var record = {
      id: Utilities.getUuid(),
      time: new Date(),
      email: user.email,
      name: user.name,
      prizeId: picked.id,
      tier: picked.tier,
      prizeName: picked.name,
    };
    appendObject_(SHEETS.DRAWS, record);
    SpreadsheetApp.flush();

    return {
      draw: serializeDraw_(record),
      imageUrl: picked.imageUrl || '',
      prizes: getPrizeSummary_(),
    };
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* 管理員                                                               */
/* ------------------------------------------------------------------ */

function getAdminData_() {
  return {
    prizes: getPrizeSummary_(),
    draws: readRows_(SHEETS.DRAWS).map(serializeDraw_).reverse(),
    admins: readRows_(SHEETS.ADMINS).map(function (a) { return String(a.email).toLowerCase(); }),
    owner: getOwner_(),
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
      var row = findRowById_(SHEETS.PRIZES, p.id);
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
    var row = findRowById_(SHEETS.PRIZES, id);
    if (!row) throw apiError_('NOT_FOUND', '找不到這個獎品');
    getSheet_(SHEETS.PRIZES).deleteRow(row._row);
    return getAdminData_();
  });
}

/** 刪除一筆抽獎紀錄，讓這個人可以重抽；restock = true 時把獎品放回籤池 */
function deleteDraw_(id, restock) {
  return withLock_(function () {
    var row = findRowById_(SHEETS.DRAWS, id);
    if (!row) throw apiError_('NOT_FOUND', '找不到這筆紀錄');
    if (restock) {
      var prize = findRowById_(SHEETS.PRIZES, row.prizeId);
      if (prize) getSheet_(SHEETS.PRIZES).getRange(prize._row, 4).setValue(Number(prize.remaining) + 1);
    }
    getSheet_(SHEETS.DRAWS).deleteRow(row._row);
    return getAdminData_();
  });
}

function addAdmin_(email, byUser) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw apiError_('BAD_REQUEST', 'Email 格式不正確');
  return withLock_(function () {
    if (!isAdmin_(email)) getSheet_(SHEETS.ADMINS).appendRow([email, byUser.email, new Date()]);
    return getAdminData_();
  });
}

function removeAdmin_(email) {
  email = String(email || '').trim().toLowerCase();
  if (email === getOwner_()) throw apiError_('BAD_REQUEST', '不能移除擁有者');
  return withLock_(function () {
    var sh = getSheet_(SHEETS.ADMINS);
    var rows = readRows_(SHEETS.ADMINS);
    for (var i = rows.length - 1; i >= 0; i--) {
      if (String(rows[i].email).toLowerCase() === email) sh.deleteRow(rows[i]._row);
    }
    return getAdminData_();
  });
}

/* ------------------------------------------------------------------ */
/* 資料存取工具                                                         */
/* ------------------------------------------------------------------ */

function getSpreadsheet_() {
  return SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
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

function findRowById_(def, id) {
  if (!id) return null;
  var rows = readRows_(def);
  for (var i = 0; i < rows.length; i++) if (String(rows[i].id) === String(id)) return rows[i];
  return null;
}

function findDrawByEmail_(email) {
  var rows = readRows_(SHEETS.DRAWS);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].email).toLowerCase() === email) return serializeDraw_(rows[i]);
  }
  return null;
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
    email: d.email,
    name: d.name,
    prizeId: d.prizeId,
    tier: d.tier,
    prizeName: d.prizeName,
  };
}

function isAdmin_(email) {
  email = String(email || '').toLowerCase();
  if (email && email === getOwner_()) return true;
  return readRows_(SHEETS.ADMINS).some(function (a) { return String(a.email).toLowerCase() === email; });
}

function getOwner_() {
  return (PropertiesService.getScriptProperties().getProperty('OWNER_EMAIL') || '').toLowerCase();
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw apiError_('BUSY', '系統忙碌中，請稍後再試');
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

function sha256Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s)
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); })
    .join('');
}
