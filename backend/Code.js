/**
 * 公會一番賞 — 後端 API（多活動版）
 *
 * 部署成 Web App（以擁有者身分執行、任何人皆可存取），前端用 POST 呼叫。
 * 使用者用 Discord OAuth2 登入，登入成功後由本程式簽發 session token（HMAC 簽章），
 * 之後每個請求都驗這個 token，不相信前端傳來的任何身分或權限資訊。
 *
 * 權限模型：
 *   擁有者（CONFIG.OWNER_DISCORD_ID）：建立活動、設定預設管理員、看全部 log；所有活動擁有全部權限
 *   活動管理員（每個活動各自設定，兩種權限互相獨立）：
 *     canPrize  獎項權限：編輯活動資訊、獎品、刪除抽獎紀錄
 *     canAccess 權限管理：設定可參加身分組、指派／移除管理員、手動開關活動、查看 log
 *
 * Log（AuditLog 表）只會新增，本程式不提供任何修改或刪除 log 的功能。
 */

var SHEETS = {
  USERS: { name: 'Users', headers: ['discordId', 'name', 'username', 'avatar', 'lastLogin'] },
  EVENTS: { name: 'Events', headers: ['id', 'name', 'description', 'coverUrl', 'startAt', 'endAt', 'closed', 'allowedRoles', 'createdBy', 'createdAt'] },
  EVENT_ADMINS: { name: 'EventAdmins', headers: ['eventId', 'discordId', 'name', 'canPrize', 'canAccess', 'addedBy', 'addedAt'] },
  DEFAULT_ADMINS: { name: 'DefaultAdmins', headers: ['discordId', 'name', 'canPrize', 'canAccess', 'addedBy', 'addedAt'] },
  PRIZES: { name: 'Prizes', headers: ['id', 'eventId', 'tier', 'name', 'remaining', 'imageUrl'] },
  DRAWS: { name: 'Draws', headers: ['id', 'eventId', 'time', 'discordId', 'name', 'prizeId', 'tier', 'prizeName'] },
  LOGS: { name: 'AuditLog', headers: ['time', 'actorId', 'actorName', 'eventId', 'action', 'detail'] },
  SESSIONS: { name: 'Sessions', headers: ['jti', 'discordId', 'name', 'createdAt', 'expiresAt', 'revokedAt', 'revokedBy'] },
  // 全站「登入管理員」：只有擁有者能指派，可管理擁有者以外的登入憑證
  SESSION_ADMINS: { name: 'SessionAdmins', headers: ['discordId', 'name', 'addedBy', 'addedAt'] },
};

var DISCORD_API = 'https://discord.com/api/v10';
var RATE = { loginPerMinute: 60, userPerMinute: 60, drawCooldownSec: 3 };

// 會改變資料的管理操作：執行前會確認操作者仍是 Discord 伺服器成員
var ADMIN_MUTATIONS = [
  'event.update', 'prize.save', 'prize.delete', 'draw.delete', 'draws.reset',
  'event.setClosed', 'event.setRoles', 'eventAdmin.save', 'event.create', 'defaultAdmin.save',
  'sessions.revoke', 'sessions.revokeUser', 'sessionAdmin.save',
];

// 公開給所有參加者看的「公平性相關」變更紀錄
var PUBLIC_LOG_ACTIONS = [
  'event.update', 'event.close', 'event.reopen', 'event.setRoles',
  'prize.create', 'prize.update', 'prize.delete', 'draw.delete', 'draws.reset', 'draws.reset.item',
];

// 需要確認操作者仍是伺服器成員的唯讀管理端點
var ADMIN_READS = ['event.adminData', 'logs.list', 'sessions.list', 'owner.data'];
var DISCORD_ID_RE = /^\d{15,21}$/;
var LIMITS = { name: 60, tier: 20, prizeName: 100, description: 1000, url: 500, roleLabel: 40, maxRoles: 20, maxPrizes: 100, maxRemaining: 100000 };

/* ------------------------------------------------------------------ */
/* 初次設定：在 Apps Script 編輯器手動執行（重複執行也安全）               */
/* ------------------------------------------------------------------ */

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  props.setProperty('SPREADSHEET_ID', ss.getId());
  fixSpreadsheetTimeZone_(ss);

  var stamp = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMdd-HHmm');
  var v1 = props.getProperty('MIGRATED_V1') ? null : readV1Data_(ss);

  Object.keys(SHEETS).forEach(function (key) {
    var def = SHEETS[key];
    var sh = ss.getSheetByName(def.name);
    // 舊版（欄位不同）的表先改名保留，不刪資料
    if (sh) {
      var cur = sh.getRange(1, 1, 1, sh.getLastColumn() || 1).getValues()[0].join('|');
      if (cur !== def.headers.join('|') && sh.getLastRow() > 0) {
        sh.setName(def.name + '_old_' + stamp);
        sh = null;
      }
    }
    if (!sh) sh = ss.insertSheet(def.name);
    sh.getRange(1, 1, 1, def.headers.length).setValues([def.headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  ['工作表1', 'Sheet1', 'Admins'].forEach(function (n) {
    var s = ss.getSheetByName(n);
    if (s && s.getLastRow() <= 1 && ss.getSheets().length > 1) ss.deleteSheet(s);
  });
  var oldAdmins = ss.getSheetByName('Admins');
  if (oldAdmins) oldAdmins.setName('Admins_old_' + stamp);

  if (!props.getProperty('SESSION_SECRET')) {
    props.setProperty('SESSION_SECRET', randomHex_(32) + randomHex_(32));
  }

  // 舊版 Users 表裡被存成數字（精度已遺失）的 ID 直接移除，等本人下次登入會重新建立
  var usersSheet = ss.getSheetByName(SHEETS.USERS.name);
  if (usersSheet && usersSheet.getLastRow() > 1) {
    var uvals = usersSheet.getRange(2, 1, usersSheet.getLastRow() - 1, 1).getValues();
    for (var i = uvals.length - 1; i >= 0; i--) if (typeof uvals[i][0] === 'number') usersSheet.deleteRow(i + 2);
  }

  if (v1) {
    migrateV1_(v1);
    props.setProperty('MIGRATED_V1', new Date().toISOString());
  }

  var missing = [];
  if (!props.getProperty('DISCORD_CLIENT_SECRET')) missing.push('指令碼屬性 DISCORD_CLIENT_SECRET');
  Logger.log(missing.length ? '試算表已建立，但還缺：' + missing.join('、') : '設定完成 ✅');
}

/**
 * 試算表時區必須和程式時區（appsscript.json 的 Asia/Taipei）一致，
 * 否則寫進去的時間讀回來會整個偏移（例如美西時區會差 8 小時，導致登入被當成已過期、活動時間錯亂）。
 * 改時區時，試算表裡的「時鐘數字」不會變，所以要把既有的時間用舊時區重新解讀後寫回正確的瞬間。
 */
function fixSpreadsheetTimeZone_(ss) {
  var target = Session.getScriptTimeZone();
  var oldTz = ss.getSpreadsheetTimeZone();
  if (oldTz === target) return;
  var FMT = 'yyyy-MM-dd HH:mm:ss';
  // 先切時區（時區一致後讀出來的時鐘數字才可靠），再把每個時間格的數字當成「舊時區的當地時間」換算回真正的瞬間
  ss.setSpreadsheetTimeZone(target);
  SpreadsheetApp.flush();
  var fixed = 0;
  Object.keys(SHEETS).forEach(function (key) {
    var sh = ss.getSheetByName(SHEETS[key].name);
    if (!sh || sh.getLastRow() < 2 || sh.getLastColumn() < 1) return;
    var range = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn());
    var values = range.getValues();
    var changed = false;
    var out = values.map(function (r) {
      return r.map(function (v) {
        if (v instanceof Date) {
          changed = true; fixed++;
          return Utilities.parseDate(Utilities.formatDate(v, target, FMT), oldTz, FMT);
        }
        return typeof v === 'string' ? toCell_(v) : v; // 原本的字串保持純文字
      });
    });
    if (changed) range.setValues(out);
  });
  SpreadsheetApp.flush();
  Logger.log('試算表時區已由 ' + oldTz + ' 改為 ' + target + '，並修正 ' + fixed + ' 個時間欄位');
}

/* ------------------------------------------------------------------ */
/* 舊版（單一活動）資料搬移：只在 setup() 執行一次                         */
/* ------------------------------------------------------------------ */

var V1_HEADERS = {
  Prizes: 'id|tier|name|remaining|imageUrl',
  Draws: 'id|time|discordId|name|prizeId|tier|prizeName',
  Admins: 'discordId|name|addedBy|addedAt',
};
var V1_ROLE_IDS = ['1579532678007365763']; // 舊版 Config 的 REQUIRED_ROLE_IDS

/** 讀出舊版三張表的資料（欄位符合舊版格式才算），沒有舊資料回傳 null */
function readV1Data_(ss) {
  var read = function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh || sh.getLastRow() < 1) return null;
    var cols = V1_HEADERS[name].split('|');
    var header = sh.getRange(1, 1, 1, cols.length).getValues()[0].join('|');
    if (header !== V1_HEADERS[name]) return null;
    if (sh.getLastRow() < 2) return [];
    return sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).getValues()
      .filter(function (r) { return r.join('') !== ''; })
      .map(function (r) { var o = {}; cols.forEach(function (c, i) { o[c] = r[i]; }); return o; });
  };
  var data = { prizes: read('Prizes'), draws: read('Draws'), admins: read('Admins') };
  if (!data.prizes && !data.draws) return null;
  data.prizes = data.prizes || [];
  data.draws = data.draws || [];
  data.admins = data.admins || [];
  return data;
}

/**
 * 舊版的 Discord ID 若被試算表存成數字（精度已遺失），先記成 legacy:<數字>，
 * 等本人下次登入時用真正的 ID 比對修正（見 fixLegacyIds_）。
 */
function v1Id_(v) {
  if (typeof v === 'number') return 'legacy:' + String(v);
  return String(v);
}

function migrateV1_(v1) {
  var now = new Date();
  var firstDraw = v1.draws.reduce(function (min, d) {
    return d.time instanceof Date && (!min || d.time < min) ? d.time : min;
  }, null);
  var eventId = Utilities.getUuid();
  var hasLegacy = false;

  appendObject_(SHEETS.EVENTS, {
    id: eventId,
    name: '公會一番賞（第一屆）',
    description: '由舊版（單一活動）資料自動轉換。請到「活動設定」修改名稱、封面與時間。',
    coverUrl: '',
    startAt: firstDraw || now,
    endAt: new Date(now.getTime() + 30 * 24 * 3600 * 1000),
    closed: false,
    allowedRoles: JSON.stringify(V1_ROLE_IDS.map(function (id) { return { id: id, label: '原設定身分組' }; })),
    createdBy: String(CONFIG.OWNER_DISCORD_ID),
    createdAt: now,
  });

  v1.prizes.forEach(function (p) {
    appendObject_(SHEETS.PRIZES, {
      id: String(p.id), eventId: eventId, tier: String(p.tier), name: String(p.name),
      remaining: Math.max(0, Math.floor(Number(p.remaining) || 0)), imageUrl: String(p.imageUrl || ''),
    });
  });

  v1.draws.forEach(function (d) {
    var id = v1Id_(d.discordId);
    if (id.indexOf('legacy:') === 0) hasLegacy = true;
    appendObject_(SHEETS.DRAWS, {
      id: String(d.id), eventId: eventId, time: d.time, discordId: id, name: String(d.name),
      prizeId: String(d.prizeId), tier: String(d.tier), prizeName: String(d.prizeName),
    });
  });

  // 舊版管理員 → 這個活動的管理員（兩種權限都給，和舊版權限相同）
  var owner = String(CONFIG.OWNER_DISCORD_ID);
  v1.admins.forEach(function (a) {
    var id = v1Id_(a.discordId);
    if (id === owner || id === 'legacy:' + String(Number(owner))) return;
    if (id.indexOf('legacy:') === 0) hasLegacy = true;
    appendObject_(SHEETS.EVENT_ADMINS, {
      eventId: eventId, discordId: id, name: String(a.name || ''), canPrize: true, canAccess: true, addedBy: 'migration', addedAt: now,
    });
  });

  if (hasLegacy) PropertiesService.getScriptProperties().setProperty('HAS_LEGACY_IDS', '1');

  appendObject_(SHEETS.LOGS, {
    time: now, actorId: owner, actorName: 'setup()', eventId: eventId, action: 'event.migrate',
    detail: JSON.stringify({ prizes: v1.prizes.length, draws: v1.draws.length, admins: v1.admins.length, legacyIds: hasLegacy }),
  });
  Logger.log('已把舊資料轉成活動「公會一番賞（第一屆）」：獎品 ' + v1.prizes.length + ' 項、抽獎紀錄 ' + v1.draws.length +
    ' 筆、管理員 ' + v1.admins.length + ' 位' + (hasLegacy ? '（部分 Discord ID 精度遺失，會在本人下次登入時自動修正）' : ''));
}

/** 登入時：把 legacy:<數字> 修正為真正的 Discord ID（只在還有舊資料待修正時執行） */
function fixLegacyIds_(realId) {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('HAS_LEGACY_IDS')) return;
  var legacy = 'legacy:' + String(Number(realId));
  withLock_(function () {
    var remaining = 0;
    [SHEETS.DRAWS, SHEETS.EVENT_ADMINS].forEach(function (def) {
      readRows_(def).forEach(function (r) {
        if (r.discordId === legacy) setCell_(def, r._row, 'discordId', realId);
        else if (r.discordId.indexOf('legacy:') === 0) remaining++;
      });
    });
    if (!remaining) props.deleteProperty('HAS_LEGACY_IDS');
  });
}

/* ------------------------------------------------------------------ */
/* HTTP 入口                                                           */
/* ------------------------------------------------------------------ */

function doGet() {
  return json_({ ok: true, message: '公會一番賞 API 運作中' });
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) || '{}';
    if (raw.length > 20000) throw apiError_('BAD_REQUEST', '請求過大');
    var req = JSON.parse(raw);
    if (!req || typeof req !== 'object') throw apiError_('BAD_REQUEST', '格式錯誤');
    var p = req.payload && typeof req.payload === 'object' ? req.payload : {};

    var data;
    if (req.action === 'login') {
      // 未登入端點：全站每分鐘上限，避免被灌爆 UrlFetch 配額或讓 Discord 限流
      rateLimit_('login', RATE.loginPerMinute, 60, '登入人數過多，請稍後再試');
      data = login_(p);
    } else {
      var user = verifySession_(req.token);
      rateLimit_('u:' + user.id, RATE.userPerMinute, 60, '操作太頻繁，請稍後再試');
      var action = String(req.action || '');
      if (ADMIN_MUTATIONS.indexOf(action) >= 0 || ADMIN_READS.indexOf(action) >= 0) ensureStillMember_(user);
      data = route_(action, p, user);
    }
    return json_({ ok: true, data: data });
  } catch (err) {
    var code = err && err.code ? err.code : 'ERROR';
    if (code === 'ERROR') {
      console.error(err && err.stack ? err.stack : err);
      return json_({ ok: false, code: code, error: '系統錯誤，請稍後再試' });
    }
    return json_({ ok: false, code: code, error: String(err.message) });
  }
}

function route_(action, p, user) {
  switch (action) {
    // 一般使用者
    case 'me': return { user: publicUser_(user), isOwner: isOwner_(user), canManageSessions: canManageSessions_(user) };
    case 'logout': return logoutSession_(user);

    // 登入憑證管理（擁有者；或任一活動的權限管理員，但不能動擁有者的憑證）
    case 'sessions.list': return listSessions_(user);
    case 'sessions.revoke': return revokeSessionById_(user, p.jti);
    case 'sessions.revokeUser': return revokeUserSessions_(user, p.discordId);
    case 'events.list': return listEvents_(user);
    case 'event.get': return getEvent_(user, p.eventId);
    case 'event.draw': return drawEvent_(user, p.eventId);
    case 'event.publicLog': return getPublicLogPage_(user, p.eventId, p.offset);

    // 活動管理（權限在各函式內檢查）
    case 'event.adminData': return getEventAdminData_(user, p.eventId);
    case 'event.update': return updateEvent_(user, p);
    case 'prize.save': return savePrize_(user, p);
    case 'prize.delete': return deletePrize_(user, p.eventId, p.prizeId);
    case 'draw.delete': return deleteDraw_(user, p.eventId, p.drawId, p.restock === true);
    case 'draws.reset': return resetDraws_(user, p.eventId, p.restock === true);
    case 'event.setClosed': return setEventClosed_(user, p.eventId, p.closed === true);
    case 'event.setRoles': return setEventRoles_(user, p.eventId, p.roles);
    case 'eventAdmin.save': return saveEventAdmin_(user, p);
    case 'logs.list': return listLogs_(user, p.eventId, p.offset);

    // 擁有者
    case 'owner.data': return getOwnerData_(user);
    case 'event.create': return createEvent_(user, p);
    case 'defaultAdmin.save': return saveDefaultAdmin_(user, p);
    case 'sessionAdmin.save': return saveSessionAdmin_(user, p.discordId, p.enabled === true);
  }
  throw apiError_('BAD_REQUEST', '未知的動作');
}

/* ------------------------------------------------------------------ */
/* Discord 登入                                                         */
/* ------------------------------------------------------------------ */

function login_(p) {
  var code = String(p.code || '');
  var redirectUri = String(p.redirectUri || '');
  if (!code || code.length > 200) throw apiError_('BAD_REQUEST', '缺少授權碼');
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
  if (tokenRes.status !== 200 || !tokenRes.body.access_token) throw apiError_('AUTH_INVALID', 'Discord 登入失敗，請再試一次');
  var scopes = String(tokenRes.body.scope || '').split(' ');
  if (scopes.indexOf('guilds.members.read') < 0) throw apiError_('AUTH_INVALID', '請允許讀取伺服器成員資訊');
  var accessToken = tokenRes.body.access_token;

  // 2. 取得使用者資料
  var meRes = discordFetch_(DISCORD_API + '/users/@me', bearer_(accessToken));
  if (meRes.status !== 200 || !DISCORD_ID_RE.test(String(meRes.body.id))) throw apiError_('AUTH_INVALID', '無法取得 Discord 帳號資料');
  var du = meRes.body;

  // 3. 必須是伺服器成員
  var member = fetchMember_(accessToken);
  if (member.status === 'not_member') throw apiError_('NOT_MEMBER', '你不是公會 Discord 伺服器的成員');
  if (member.status !== 'ok') throw apiError_('BUSY', '無法確認公會成員資格，請稍後再試');

  var user = {
    id: String(du.id),
    name: clip_(cleanText_(member.nick || du.global_name || du.username), 64) || String(du.id),
    username: clip_(cleanText_(du.username), 64),
    avatar: avatarUrl_(du),
    roles: member.roles,
    jti: randomHex_(16),
  };
  upsertUser_(user);
  fixLegacyIds_(user.id);
  var expiresAt = new Date(Date.now() + CONFIG.SESSION_HOURS * 3600 * 1000);
  user.exp = expiresAt.getTime();
  withLock_(function () {
    appendObject_(SHEETS.SESSIONS, { jti: user.jti, discordId: user.id, name: user.name, createdAt: new Date(), expiresAt: expiresAt });
    // 清掉開頭一段過期超過 1 天的舊紀錄，避免表越來越大（只刪最前面連續的一段）
    var cutoff = Date.now() - 24 * 3600 * 1000;
    var rows = readRows_(SHEETS.SESSIONS);
    var n = 0;
    while (n < rows.length && rows[n]._row === n + 2 && rows[n].expiresAt instanceof Date && rows[n].expiresAt.getTime() < cutoff) n++;
    if (n > 0) { getSheet_(SHEETS.SESSIONS).deleteRows(2, n); invalidateCache_(); }
  });

  // 暫存 Discord access token（每次登入各自一份），抽獎與管理操作時用來即時重新檢查
  CacheService.getScriptCache().put('dtok:' + user.jti, accessToken, Math.min(CONFIG.SESSION_HOURS, 6) * 3600);

  return { token: signSession_(user), user: publicUser_(user) };
}

/** 讀取登入者在公會伺服器中的成員資料 → {status: ok|not_member|unavailable, roles, nick} */
function fetchMember_(accessToken) {
  var res = discordFetch_(DISCORD_API + '/users/@me/guilds/' + CONFIG.GUILD_ID + '/member', bearer_(accessToken));
  if (res.status === 200) {
    return {
      status: 'ok',
      nick: res.body.nick || '',
      roles: (res.body.roles || []).map(String).filter(function (r) { return DISCORD_ID_RE.test(r); }),
    };
  }
  if (res.status === 404) return { status: 'not_member' };
  if (res.status === 401) return { status: 'token_invalid' };
  return { status: 'unavailable' };
}

function bearer_(token) {
  return { headers: { Authorization: 'Bearer ' + token } };
}

/** 呼叫 Discord API；遇到 429 會依 retry_after 重試一次 */
function discordFetch_(url, opts) {
  var options = Object.assign({ muteHttpExceptions: true, followRedirects: false }, opts);
  for (var attempt = 0; attempt < 2; attempt++) {
    var res = UrlFetchApp.fetch(url, options);
    var status = res.getResponseCode();
    var body = {};
    try { body = JSON.parse(res.getContentText()) || {}; } catch (e) { /* 非 JSON（例如 Cloudflare 錯誤頁） */ }
    if (status === 429 && attempt === 0) {
      Utilities.sleep(Math.max(0.2, Math.min(Number(body.retry_after) || 1, 2)) * 1000);
      continue;
    }
    return { status: status, body: body };
  }
}

function avatarUrl_(du) {
  if (du.avatar && /^[a-zA-Z0-9_]+$/.test(du.avatar)) {
    return 'https://cdn.discordapp.com/avatars/' + du.id + '/' + du.avatar + '.png?size=64';
  }
  return 'https://cdn.discordapp.com/embed/avatars/0.png';
}

function upsertUser_(user) {
  withLock_(function () {
    var row = findRow_(SHEETS.USERS, function (r) { return r.discordId === user.id; });
    var values = [user.id, user.name, user.username, user.avatar, new Date()];
    if (row) writeRow_(SHEETS.USERS, row._row, values);
    else appendRow_(SHEETS.USERS, values);
  });
}

/* ------------------------------------------------------------------ */
/* Session token：base64url(payload) + "." + base64url(HMAC-SHA256)    */
/* ------------------------------------------------------------------ */

/**
 * 用登入時暫存的 Discord token 重新確認身分 → 回傳最新的 roles。
 * cacheSec > 0 時，成功結果會快取幾秒（管理操作用），抽獎時傳 0 一律即時查詢。
 */
function recheckMember_(user, cacheSec) {
  var cache = CacheService.getScriptCache();
  var okKey = 'mok:' + user.jti;
  if (cacheSec > 0) {
    var hit = cache.get(okKey);
    if (hit) return JSON.parse(hit);
  }
  var token = cache.get('dtok:' + user.jti);
  if (!token) throw apiError_('AUTH_EXPIRED', '為了確認你的身分，請重新登入');
  var member = fetchMember_(token);
  if (member.status === 'token_invalid') throw apiError_('AUTH_EXPIRED', '為了確認你的身分，請重新登入');
  if (member.status === 'not_member') throw apiError_('FORBIDDEN', '你已不是公會 Discord 伺服器的成員');
  if (member.status !== 'ok') throw apiError_('BUSY', '暫時無法向 Discord 確認身分，請稍後再試');
  if (cacheSec > 0) cache.put(okKey, JSON.stringify(member.roles), cacheSec);
  return member.roles;
}

function ensureStillMember_(user) {
  recheckMember_(user, 300);
}

/** 以 CacheService 做近似的固定視窗計數限流（非原子，但足以擋掉大量濫用） */
function rateLimit_(key, max, windowSec, message) {
  var cache = CacheService.getScriptCache();
  var bucket = 'rl:' + key + ':' + Math.floor(Date.now() / 1000 / windowSec);
  var n = Number(cache.get(bucket) || 0) + 1;
  cache.put(bucket, String(n), windowSec + 5);
  if (n > max) throw apiError_('BUSY', message);
}

function signSession_(user) {
  var payload = {
    v: 3,
    jti: user.jti,
    id: user.id,
    name: user.name,
    avatar: user.avatar,
    roles: user.roles,
    exp: user.exp,
  };
  var body = Utilities.base64EncodeWebSafe(JSON.stringify(payload), Utilities.Charset.UTF_8);
  return body + '.' + hmac_(body);
}

function verifySession_(token) {
  if (!token || typeof token !== 'string' || token.length > 4000) throw apiError_('AUTH_REQUIRED', '請先登入');
  var parts = token.split('.');
  if (parts.length !== 2 || !safeEqual_(hmac_(parts[0]), parts[1])) throw apiError_('AUTH_INVALID', '登入憑證無效，請重新登入');
  var payload;
  try {
    payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8'));
  } catch (e) {
    throw apiError_('AUTH_INVALID', '登入憑證無效，請重新登入');
  }
  if (payload.v !== 3) throw apiError_('AUTH_EXPIRED', '系統已更新，請重新登入');
  if (!(payload.exp > Date.now())) throw apiError_('AUTH_EXPIRED', '登入已過期，請重新登入');
  if (!/^[0-9a-f]{32}$/.test(String(payload.jti))) throw apiError_('AUTH_INVALID', '登入憑證無效，請重新登入');
  if (isRevoked_(payload.jti) || CacheService.getScriptCache().get('lo:' + payload.jti)) {
    throw apiError_('AUTH_REVOKED', '你的登入已被撤銷，請重新登入');
  }
  return { id: String(payload.id), jti: String(payload.jti), name: payload.name, avatar: payload.avatar, roles: payload.roles || [] };
}

function hmac_(s) {
  var secret = PropertiesService.getScriptProperties().getProperty('SESSION_SECRET');
  if (!secret) throw apiError_('NOT_SETUP', '系統尚未初始化，請管理員先執行 setup()');
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(s, secret));
}

function safeEqual_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function publicUser_(user) {
  return { id: user.id, name: user.name, avatar: user.avatar };
}

/* ------------------------------------------------------------------ */
/* 權限                                                                 */
/* ------------------------------------------------------------------ */

function isOwner_(user) {
  return user.id === String(CONFIG.OWNER_DISCORD_ID);
}

function permsFor_(user, eventId) {
  if (isOwner_(user)) return { owner: true, prize: true, access: true, any: true };
  var row = findRow_(SHEETS.EVENT_ADMINS, function (r) { return r.eventId === eventId && r.discordId === user.id; });
  var prize = !!(row && row.canPrize === true);
  var access = !!(row && row.canAccess === true);
  return { owner: false, prize: prize, access: access, any: prize || access };
}

function requirePerm_(user, eventId, kind) {
  var ev = requireEvent_(eventId);
  var perms = permsFor_(user, ev.id);
  if (kind === 'any' ? !perms.any : !perms[kind]) throw apiError_('FORBIDDEN', '你沒有這個活動的此項權限');
  return { ev: ev, perms: perms };
}

/** 能管理登入憑證的人：擁有者，或擁有者指派的全站「登入管理員」 */
function canManageSessions_(user) {
  if (isOwner_(user)) return true;
  return !!findRow_(SHEETS.SESSION_ADMINS, function (r) { return r.discordId === user.id; });
}

function requireOwner_(user) {
  if (!isOwner_(user)) throw apiError_('FORBIDDEN', '只有擁有者可以執行');
}

function hasEventRole_(roles, ev) {
  var allowed = parseRoles_(ev.allowedRoles);
  if (!allowed.length) return true; // 未設定身分組 = 伺服器成員都可以參加
  return allowed.some(function (r) { return roles.indexOf(r.id) >= 0; });
}

/* ------------------------------------------------------------------ */
/* 活動（一般使用者）                                                    */
/* ------------------------------------------------------------------ */

function eventStatus_(ev, now) {
  if (ev.closed === true) return 'closed';
  if (!(ev.startAt instanceof Date) || !(ev.endAt instanceof Date)) return 'closed';
  if (now < ev.startAt.getTime()) return 'upcoming';
  if (now >= ev.endAt.getTime()) return 'ended';
  return 'open';
}

function listEvents_(user) {
  var now = Date.now();
  var myDraws = {};
  readRows_(SHEETS.DRAWS).forEach(function (d) { if (d.discordId === user.id) myDraws[d.eventId] = d; });

  return readRows_(SHEETS.EVENTS)
    .map(function (ev) {
      var perms = permsFor_(user, ev.id);
      var hasRole = hasEventRole_(user.roles, ev);
      if (!hasRole && !perms.any) return null; // 沒資格的活動不顯示
      var status = eventStatus_(ev, now);
      var d = myDraws[ev.id];
      return {
        id: ev.id,
        name: ev.name,
        description: ev.description,
        coverUrl: ev.coverUrl,
        startAt: iso_(ev.startAt),
        endAt: iso_(ev.endAt),
        status: status,
        canEnter: (status !== 'upcoming' && hasRole) || perms.any,
        hasRole: hasRole,
        isAdmin: perms.any,
        admins: listEventAdmins_(ev.id),
        myDraw: d ? { tier: d.tier, prizeName: d.prizeName } : null,
      };
    })
    .filter(Boolean)
    .sort(function (a, b) { return String(b.startAt).localeCompare(String(a.startAt)); });
}

function getEvent_(user, eventId) {
  var ev = requireEvent_(eventId);
  var perms = permsFor_(user, ev.id);
  var status = eventStatus_(ev, Date.now());
  var hasRole = hasEventRole_(user.roles, ev);
  if (!perms.any) {
    if (!hasRole) throw apiError_('FORBIDDEN', '你沒有參加這個活動的資格');
    // 尚未開始：不能進入。已結束／已關閉：可唯讀查看結果與公開紀錄（不能抽，抽獎另有檢查）
    if (status === 'upcoming') throw apiError_('EVENT_CLOSED', statusMessage_(status));
  }
  var myDraw = findRow_(SHEETS.DRAWS, function (d) { return d.eventId === ev.id && d.discordId === user.id; });
  return {
    event: publicEvent_(ev, status),
    prizes: prizeSummary_(ev.id),
    admins: listEventAdmins_(ev.id),
    myDraw: myDraw ? serializeDraw_(myDraw) : null,
    canDraw: status === 'open' && hasRole && !myDraw,
    hasRole: hasRole,
    perms: { prize: perms.prize, access: perms.access },
    publicLog: publicLog_(ev.id, 0),
    // 公開每個人的抽獎結果（不含 Discord ID）
    publicDraws: readRows_(SHEETS.DRAWS)
      .filter(function (d) { return d.eventId === ev.id; })
      .map(function (d) { return { time: iso_(d.time), name: d.name, tier: d.tier, prizeName: d.prizeName }; })
      .reverse(),
  };
}

/** 公開的公平性變更紀錄（所有參加者可見）：分頁、可翻到最舊，detail 會移除 Discord ID 與身分組 ID */
function publicLog_(eventId, offset) {
  var page = readLogs_(function (l) { return l.eventId === eventId && PUBLIC_LOG_ACTIONS.indexOf(l.action) >= 0; }, offset || 0);
  page.items = page.items.map(function (l) {
    return { time: l.time, actorName: l.actorName, action: l.action, detail: sanitizePublicDetail_(l.detail) };
  });
  return page;
}

function getPublicLogPage_(user, eventId, offset) {
  getEvent_(user, eventId); // 套用和進入活動相同的權限檢查
  return publicLog_(String(eventId), Math.max(0, Math.floor(Number(offset) || 0)));
}

/** 公開前移除 detail 裡的 ID 類欄位；身分組只留名稱 */
function sanitizePublicDetail_(json) {
  var d;
  try { d = JSON.parse(json || '{}'); } catch (e) { return '{}'; }
  var strip = function (o) {
    if (Array.isArray(o)) return o.map(strip);
    if (o && typeof o === 'object') {
      var out = {};
      Object.keys(o).forEach(function (k) {
        if (/^(discordId|actorId|target|drawId|prizeId|jti|eventId|id)$/.test(k)) return;
        out[k] = strip(o[k]);
      });
      return out;
    }
    return o;
  };
  return JSON.stringify(strip(d));
}

function drawEvent_(user, eventId) {
  var ev = requireEvent_(eventId);
  if (eventStatus_(ev, Date.now()) !== 'open') throw apiError_('EVENT_CLOSED', statusMessage_(eventStatus_(ev, Date.now())));
  if (!hasEventRole_(user.roles, ev)) throw apiError_('FORBIDDEN', '你沒有參加這個活動的資格');

  // 不需要鎖的便宜檢查先做，避免無效請求去打 Discord 或搶鎖
  if (findRow_(SHEETS.DRAWS, function (d) { return d.eventId === ev.id && d.discordId === user.id; })) {
    throw apiError_('ALREADY_DRAWN', '你已經抽過這個活動了');
  }
  var left = 0;
  readRows_(SHEETS.PRIZES).forEach(function (p) { if (p.eventId === ev.id) left += Math.max(0, Number(p.remaining) || 0); });
  if (left <= 0) throw apiError_('SOLD_OUT', '獎品已全部抽完');
  rateLimit_('draw:' + user.id, 1, RATE.drawCooldownSec, '請稍等幾秒再試');

  // 用 Discord 即時重新檢查身分組（避免登入後被移除身分組仍能抽）
  if (!hasEventRole_(recheckMember_(user, 0), ev)) throw apiError_('FORBIDDEN', '你目前沒有參加這個活動所需的身分組');

  return withLock_(function () {
    // 取得鎖之後重新讀取，確保活動狀態與庫存是最新的
    invalidateCache_();
    var fresh = requireEvent_(eventId);
    var status = eventStatus_(fresh, Date.now());
    if (status !== 'open') throw apiError_('EVENT_CLOSED', statusMessage_(status));
    if (findRow_(SHEETS.DRAWS, function (d) { return d.eventId === fresh.id && d.discordId === user.id; })) {
      throw apiError_('ALREADY_DRAWN', '你已經抽過這個活動了');
    }

    var prizes = readRows_(SHEETS.PRIZES).filter(function (p) { return p.eventId === fresh.id; });
    var pool = 0;
    prizes.forEach(function (p) { pool += Math.max(0, Number(p.remaining) || 0); });
    if (pool <= 0) throw apiError_('SOLD_OUT', '獎品已全部抽完');

    // 一番賞：每張剩下的籤機率相同 → 從籤池中均勻抽一張
    var ticket = secureRandomInt_(pool);
    var picked = null;
    for (var i = 0; i < prizes.length; i++) {
      ticket -= Math.max(0, Number(prizes[i].remaining) || 0);
      if (ticket < 0) { picked = prizes[i]; break; }
    }

    var newRemaining = Number(picked.remaining) - 1;
    setCell_(SHEETS.PRIZES, picked._row, 'remaining', newRemaining);
    var record = {
      id: Utilities.getUuid(),
      eventId: fresh.id,
      time: new Date(),
      discordId: user.id,
      name: user.name,
      prizeId: picked.id,
      tier: picked.tier,
      prizeName: picked.name,
    };
    appendObject_(SHEETS.DRAWS, record);
    log_(user, fresh.id, 'draw', { drawId: record.id, prizeId: picked.id, tier: picked.tier, prizeName: picked.name, poolBefore: pool });

    // 用鎖內已讀到的獎品資料算回傳值（Draws 因剛寫入需要重讀一次）
    var drawn = {};
    readRows_(SHEETS.DRAWS).forEach(function (d) { if (d.eventId === fresh.id) drawn[d.prizeId] = (drawn[d.prizeId] || 0) + 1; });
    return {
      draw: serializeDraw_(record),
      imageUrl: picked.imageUrl || '',
      prizes: prizes.map(function (p) {
        var rem = p === picked ? newRemaining : Math.max(0, Number(p.remaining) || 0);
        return { id: p.id, tier: p.tier, name: p.name, remaining: rem, total: rem + (drawn[p.id] || 0), imageUrl: p.imageUrl || '' };
      }),
    };
  }, '抽獎人數眾多，請稍後再試');
}

function statusMessage_(status) {
  return { upcoming: '活動尚未開始', ended: '活動已結束', closed: '活動已關閉' }[status] || '活動目前不開放';
}

/* ------------------------------------------------------------------ */
/* 活動管理                                                             */
/* ------------------------------------------------------------------ */

function getEventAdminData_(user, eventId) {
  var ctx = requirePerm_(user, eventId, 'any');
  var ev = ctx.ev, perms = ctx.perms;
  var data = {
    event: Object.assign(publicEvent_(ev, eventStatus_(ev, Date.now())), {
      allowedRoles: parseRoles_(ev.allowedRoles),
      closed: ev.closed === true,
    }),
    perms: { prize: perms.prize, access: perms.access },
    prizes: prizeSummary_(ev.id),
    draws: readRows_(SHEETS.DRAWS).filter(function (d) { return d.eventId === ev.id; }).map(serializeDraw_).reverse(),
    admins: listEventAdmins_(ev.id),
  };
  if (perms.access) {
    data.users = listUsers_();
    data.logs = readLogs_(function (l) { return l.eventId === ev.id; }, 0);
  }
  return data;
}

/** 分頁讀取 log：活動的 log 需要該活動的權限管理；全域（eventId 空）需要擁有者 */
function listLogs_(user, eventId, offset) {
  offset = Math.max(0, Math.floor(Number(offset) || 0));
  if (!eventId) {
    requireOwner_(user);
    return readLogs_(function () { return true; }, offset);
  }
  var ev = requirePerm_(user, eventId, 'access').ev;
  return readLogs_(function (l) { return l.eventId === ev.id; }, offset);
}

function updateEvent_(user, p) {
  var fields = validateEventFields_(p);
  return withLock_(function () {
    var ev = requirePerm_(user, p.eventId, 'prize').ev;
    var before = { name: ev.name, description: ev.description, coverUrl: ev.coverUrl, startAt: iso_(ev.startAt), endAt: iso_(ev.endAt) };
    setCells_(SHEETS.EVENTS, ev._row, {
      name: fields.name, description: fields.description, coverUrl: fields.coverUrl, startAt: fields.startAt, endAt: fields.endAt,
    });
    log_(user, ev.id, 'event.update', {
      before: before,
      after: { name: fields.name, description: fields.description, coverUrl: fields.coverUrl, startAt: iso_(fields.startAt), endAt: iso_(fields.endAt) },
    });
    return getEventAdminData_(user, ev.id);
  });
}

function savePrize_(user, p) {
  var tier = str_(p.tier, LIMITS.tier, '賞別');
  var name = str_(p.name, LIMITS.prizeName, '獎品名稱');
  var remaining = int_(p.remaining, 0, LIMITS.maxRemaining, '剩餘數量');
  var imageUrl = url_(p.imageUrl, '圖片網址');

  return withLock_(function () {
    var ev = requirePerm_(user, p.eventId, 'prize').ev;
    if (p.prizeId) {
      var row = findRow_(SHEETS.PRIZES, function (r) { return r.id === String(p.prizeId) && r.eventId === ev.id; });
      if (!row) throw apiError_('NOT_FOUND', '找不到這個獎品');
      setCells_(SHEETS.PRIZES, row._row, { tier: tier, name: name, remaining: remaining, imageUrl: imageUrl });
      log_(user, ev.id, 'prize.update', {
        prizeId: row.id,
        before: { tier: row.tier, name: row.name, remaining: row.remaining, imageUrl: row.imageUrl },
        after: { tier: tier, name: name, remaining: remaining, imageUrl: imageUrl },
      });
    } else {
      var count = readRows_(SHEETS.PRIZES).filter(function (r) { return r.eventId === ev.id; }).length;
      if (count >= LIMITS.maxPrizes) throw apiError_('BAD_REQUEST', '獎品種類太多了');
      var id = Utilities.getUuid();
      appendObject_(SHEETS.PRIZES, { id: id, eventId: ev.id, tier: tier, name: name, remaining: remaining, imageUrl: imageUrl });
      log_(user, ev.id, 'prize.create', { prizeId: id, tier: tier, name: name, remaining: remaining, imageUrl: imageUrl });
    }
    return getEventAdminData_(user, ev.id);
  });
}

function deletePrize_(user, eventId, prizeId) {
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'prize').ev;
    var row = findRow_(SHEETS.PRIZES, function (r) { return r.id === String(prizeId) && r.eventId === ev.id; });
    if (!row) throw apiError_('NOT_FOUND', '找不到這個獎品');
    getSheet_(SHEETS.PRIZES).deleteRow(row._row);
    invalidateCache_();
    log_(user, ev.id, 'prize.delete', { prizeId: row.id, tier: row.tier, name: row.name, remaining: row.remaining });
    return getEventAdminData_(user, ev.id);
  });
}

/** 刪除一筆抽獎紀錄，讓這個人可以重抽；restock = true 時把獎品放回籤池 */
function deleteDraw_(user, eventId, drawId, restock) {
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'prize').ev;
    var row = findRow_(SHEETS.DRAWS, function (r) { return r.id === String(drawId) && r.eventId === ev.id; });
    if (!row) throw apiError_('NOT_FOUND', '找不到這筆紀錄');
    // 防止管理員刪掉自己的紀錄重抽（擁有者也一樣）
    if (row.discordId === user.id) throw apiError_('FORBIDDEN', '不能刪除自己的抽獎紀錄，請由其他管理員處理');
    var restocked = false;
    if (restock) {
      var prize = findRow_(SHEETS.PRIZES, function (r) { return r.id === row.prizeId && r.eventId === ev.id; });
      if (prize) {
        setCell_(SHEETS.PRIZES, prize._row, 'remaining', (Number(prize.remaining) || 0) + 1);
        restocked = true;
      }
    }
    getSheet_(SHEETS.DRAWS).deleteRow(row._row);
    invalidateCache_();
    log_(user, ev.id, 'draw.delete', { draw: serializeDraw_(row), restocked: restocked });
    return getEventAdminData_(user, ev.id);
  });
}

/** 清空活動所有抽獎紀錄；restock = true 時把抽出的獎品全部放回籤池 */
function resetDraws_(user, eventId, restock) {
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'prize').ev;
    // 操作者自己的紀錄不會被清掉（避免藉全部重來洗掉自己的結果），要刪只能請其他管理員
    var draws = readRows_(SHEETS.DRAWS).filter(function (d) { return d.eventId === ev.id && d.discordId !== user.id; });
    if (restock) {
      var back = {};
      draws.forEach(function (d) { back[d.prizeId] = (back[d.prizeId] || 0) + 1; });
      readRows_(SHEETS.PRIZES).forEach(function (p) {
        if (p.eventId === ev.id && back[p.id]) setCell_(SHEETS.PRIZES, p._row, 'remaining', (Number(p.remaining) || 0) + back[p.id]);
      });
    }
    var sh = getSheet_(SHEETS.DRAWS);
    draws.slice().sort(function (a, b) { return b._row - a._row; }).forEach(function (d) { sh.deleteRow(d._row); });
    invalidateCache_();
    // 每筆被清掉的紀錄各寫一行 log，避免單格字數上限截斷證據
    log_(user, ev.id, 'draws.reset', { count: draws.length, restock: restock });
    draws.forEach(function (d) { log_(user, ev.id, 'draws.reset.item', { draw: serializeDraw_(d), restock: restock }); });
    return getEventAdminData_(user, ev.id);
  });
}

function setEventClosed_(user, eventId, closed) {
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'access').ev;
    setCell_(SHEETS.EVENTS, ev._row, 'closed', closed);
    log_(user, ev.id, closed ? 'event.close' : 'event.reopen', {});
    return getEventAdminData_(user, ev.id);
  });
}

function setEventRoles_(user, eventId, roles) {
  if (!Array.isArray(roles) || roles.length > LIMITS.maxRoles) throw apiError_('BAD_REQUEST', '身分組格式錯誤');
  var clean = [];
  roles.forEach(function (r) {
    var id = String(r && r.id || '').trim();
    if (!DISCORD_ID_RE.test(id)) throw apiError_('BAD_REQUEST', '身分組 ID 格式不正確：' + clip_(id, 30));
    if (clean.some(function (c) { return c.id === id; })) return;
    clean.push({ id: id, label: clip_(cleanText_(r.label), LIMITS.roleLabel) || id });
  });
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'access').ev;
    var before = parseRoles_(ev.allowedRoles);
    setCell_(SHEETS.EVENTS, ev._row, 'allowedRoles', JSON.stringify(clean));
    log_(user, ev.id, 'event.setRoles', { before: before, after: clean });
    return getEventAdminData_(user, ev.id);
  });
}

/** 新增／修改／移除活動管理員（兩種權限都取消 = 移除） */
function saveEventAdmin_(user, p) {
  var target = String(p.discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw apiError_('BAD_REQUEST', 'Discord user ID 格式不正確');
  if (target === String(CONFIG.OWNER_DISCORD_ID)) throw apiError_('BAD_REQUEST', '擁有者的權限不能修改');
  if (target === user.id && !isOwner_(user)) throw apiError_('BAD_REQUEST', '不能修改自己的權限');
  var canPrize = p.canPrize === true, canAccess = p.canAccess === true;

  return withLock_(function () {
    var ctx = requirePerm_(user, p.eventId, 'access');
    var ev = ctx.ev;
    var row = findRow_(SHEETS.EVENT_ADMINS, function (r) { return r.eventId === ev.id && r.discordId === target; });
    var before = row ? { canPrize: row.canPrize === true, canAccess: row.canAccess === true } : null;
    // 只能給予／拿掉「自己也擁有」的權限：只有權限管理的人不能動別人的獎項權限，
    // 避免透過分身或同夥把獎項權限拿到手
    var prevPrize = !!(before && before.canPrize);
    if (prevPrize !== canPrize && !ctx.perms.prize) {
      throw apiError_('FORBIDDEN', '你沒有獎項權限，不能給予或移除別人的獎項權限');
    }
    var sh = getSheet_(SHEETS.EVENT_ADMINS);
    if (!canPrize && !canAccess) {
      if (row) { sh.deleteRow(row._row); invalidateCache_(); }
    } else if (row) {
      setCells_(SHEETS.EVENT_ADMINS, row._row, { canPrize: canPrize, canAccess: canAccess });
    } else {
      appendObject_(SHEETS.EVENT_ADMINS, {
        eventId: ev.id, discordId: target, name: userName_(target), canPrize: canPrize, canAccess: canAccess, addedBy: user.id, addedAt: new Date(),
      });
    }
    log_(user, ev.id, 'eventAdmin.save', { target: target, targetName: userName_(target), before: before, after: { canPrize: canPrize, canAccess: canAccess } });
    return getEventAdminData_(user, ev.id);
  });
}

/* ------------------------------------------------------------------ */
/* 擁有者                                                               */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 登入憑證管理                                                          */
/*   擁有者寫死在 Config，任何 API 都不能新增／修改／移除這個權限。          */
/*   權限管理員可以撤銷擁有者以外的人的登入憑證。                            */
/* ------------------------------------------------------------------ */

/**
 * 撤銷清單存在指令碼屬性，依 jti 第一個字元分成 16 份（每份 9KB 上限），
 * 內容是 {jti 前 16 碼: 過期時間}，過期後自動清除。每個請求只讀一份。
 */
function revokedShard_(jti) {
  return 'REVOKED_' + String(jti).charAt(0);
}

function readRevokedShard_(key) {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || '{}') || {};
  } catch (e) {
    return {};
  }
}

function isRevoked_(jti) {
  return !!readRevokedShard_(revokedShard_(jti))[String(jti).slice(0, 16)];
}

function listSessions_(user) {
  if (!canManageSessions_(user)) throw apiError_('FORBIDDEN', '你沒有管理登入憑證的權限');
  var now = Date.now();
  var owner = String(CONFIG.OWNER_DISCORD_ID);
  return readRows_(SHEETS.SESSIONS)
    .filter(function (s) {
      return !s.revokedAt && s.expiresAt instanceof Date && s.expiresAt.getTime() > now;
    })
    .map(function (s) {
      var isOwnerSession = s.discordId === owner;
      return {
        jti: s.jti,
        discordId: s.discordId,
        name: userName_(s.discordId) || s.name,
        createdAt: iso_(s.createdAt),
        expiresAt: iso_(s.expiresAt),
        isOwner: isOwnerSession,
        isMine: s.jti === user.jti,
        canRevoke: !isOwnerSession || isOwner_(user),
      };
    })
    .reverse();
}

function revokeSessionById_(user, jti) {
  if (!canManageSessions_(user)) throw apiError_('FORBIDDEN', '你沒有管理登入憑證的權限');
  jti = String(jti || '');
  var row = jti && findRow_(SHEETS.SESSIONS, function (s) { return s.jti === jti; });
  if (!row) throw apiError_('NOT_FOUND', '找不到這個登入憑證');
  if (row.discordId === String(CONFIG.OWNER_DISCORD_ID) && !isOwner_(user)) throw apiError_('FORBIDDEN', '不能撤銷擁有者的登入');
  revokeSessions_(user, [jti], 'session.revoke');
  return listSessions_(user);
}

function revokeUserSessions_(user, discordId) {
  if (!canManageSessions_(user)) throw apiError_('FORBIDDEN', '你沒有管理登入憑證的權限');
  discordId = String(discordId || '');
  if (!DISCORD_ID_RE.test(discordId)) throw apiError_('BAD_REQUEST', 'Discord user ID 格式不正確');
  if (discordId === String(CONFIG.OWNER_DISCORD_ID) && !isOwner_(user)) throw apiError_('FORBIDDEN', '不能撤銷擁有者的登入');
  var now = Date.now();
  var jtis = readRows_(SHEETS.SESSIONS)
    .filter(function (s) { return s.discordId === discordId && !s.revokedAt && s.expiresAt instanceof Date && s.expiresAt.getTime() > now; })
    .map(function (s) { return s.jti; });
  revokeSessions_(user, jtis, 'session.revokeUser', { target: discordId, targetName: userName_(discordId) });
  return listSessions_(user);
}

/**
 * 登出：撤銷記錄放在快取（盡力而為，不佔用指令碼屬性，避免被「登入→登出」循環灌爆），
 * 同時清掉暫存的 Discord token 並在 Sessions 表標記。
 */
function logoutSession_(user) {
  var cache = CacheService.getScriptCache();
  cache.put('lo:' + user.jti, '1', Math.min(CONFIG.SESSION_HOURS, 6) * 3600);
  cache.remove('dtok:' + user.jti);
  cache.remove('mok:' + user.jti);
  withLock_(function () {
    var row = findRow_(SHEETS.SESSIONS, function (s) { return s.jti === user.jti; });
    if (row && !row.revokedAt) setCells_(SHEETS.SESSIONS, row._row, { revokedAt: new Date(), revokedBy: user.id });
  });
  return { ok: true };
}

/** 管理員撤銷一組 jti：寫入撤銷清單（指令碼屬性）、標記 Sessions 表、清掉暫存的 Discord token、寫 log */
function revokeSessions_(user, jtis, reason, extra) {
  var now0 = Date.now();
  var valid = readRows_(SHEETS.SESSIONS).filter(function (s) {
    return jtis.indexOf(s.jti) >= 0 && !s.revokedAt && s.expiresAt instanceof Date && s.expiresAt.getTime() > now0;
  }).map(function (s) { return s.jti; });
  if (!valid.length) throw apiError_('NOT_FOUND', '沒有可撤銷的有效登入（可能已過期或已撤銷）');
  jtis = valid;
  withLock_(function () {
    var props = PropertiesService.getScriptProperties();
    var now = Date.now();
    var shards = {};
    var cache = CacheService.getScriptCache();
    var rows = readRows_(SHEETS.SESSIONS);
    var affected = [];
    jtis.forEach(function (jti) {
      jti = String(jti);
      var row = null;
      for (var i = 0; i < rows.length; i++) if (rows[i].jti === jti) { row = rows[i]; break; }
      var exp = row && row.expiresAt instanceof Date ? row.expiresAt.getTime() : now + CONFIG.SESSION_HOURS * 3600 * 1000;
      var key = revokedShard_(jti);
      if (!shards[key]) {
        shards[key] = readRevokedShard_(key);
        Object.keys(shards[key]).forEach(function (k) { if (!(shards[key][k] > now)) delete shards[key][k]; }); // 清掉已過期的
      }
      shards[key][jti.slice(0, 16)] = exp;
      cache.remove('dtok:' + jti);
      cache.remove('mok:' + jti);
      if (row && !row.revokedAt) {
        setCells_(SHEETS.SESSIONS, row._row, { revokedAt: new Date(), revokedBy: user.id });
        affected.push({ jti: jti.slice(0, 8), discordId: row.discordId, name: row.name });
      }
    });
    Object.keys(shards).forEach(function (key) { props.setProperty(key, JSON.stringify(shards[key])); });
    log_(user, '', reason, Object.assign({ sessions: affected }, extra || {}));
  });
}

function getOwnerData_(user) {
  requireOwner_(user);
  return {
    defaultAdmins: readRows_(SHEETS.DEFAULT_ADMINS).map(function (r) {
      return { discordId: r.discordId, name: userName_(r.discordId) || r.name, canPrize: r.canPrize === true, canAccess: r.canAccess === true };
    }),
    sessionAdmins: readRows_(SHEETS.SESSION_ADMINS).map(function (r) {
      return { discordId: r.discordId, name: userName_(r.discordId) || r.name };
    }),
    users: listUsers_(),
    logs: readLogs_(function () { return true; }, 0),
  };
}

/** 擁有者指派／移除全站登入管理員（擁有者本身寫死在 Config，不在這張表裡，也無法被移除） */
function saveSessionAdmin_(user, discordId, enabled) {
  requireOwner_(user);
  var target = String(discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw apiError_('BAD_REQUEST', 'Discord user ID 格式不正確');
  if (target === String(CONFIG.OWNER_DISCORD_ID)) throw apiError_('BAD_REQUEST', '擁有者本來就有這個權限，且不能被移除');
  return withLock_(function () {
    var row = findRow_(SHEETS.SESSION_ADMINS, function (r) { return r.discordId === target; });
    if (enabled && !row) {
      appendObject_(SHEETS.SESSION_ADMINS, { discordId: target, name: userName_(target), addedBy: user.id, addedAt: new Date() });
    } else if (!enabled && row) {
      getSheet_(SHEETS.SESSION_ADMINS).deleteRow(row._row);
      invalidateCache_();
    }
    log_(user, '', 'sessionAdmin.save', { target: target, targetName: userName_(target), enabled: enabled });
    return getOwnerData_(user);
  });
}

function createEvent_(user, p) {
  requireOwner_(user);
  var fields = validateEventFields_(p);
  return withLock_(function () {
    var id = Utilities.getUuid();
    appendObject_(SHEETS.EVENTS, {
      id: id, name: fields.name, description: fields.description, coverUrl: fields.coverUrl,
      // 新活動預設「手動關閉」：避免還沒設定身分組前就對全伺服器開放
      startAt: fields.startAt, endAt: fields.endAt, closed: true, allowedRoles: '[]', createdBy: user.id, createdAt: new Date(),
    });
    var copied = [];
    readRows_(SHEETS.DEFAULT_ADMINS).forEach(function (d) {
      if (d.discordId === String(CONFIG.OWNER_DISCORD_ID)) return;
      appendObject_(SHEETS.EVENT_ADMINS, {
        eventId: id, discordId: d.discordId, name: userName_(d.discordId) || d.name,
        canPrize: d.canPrize === true, canAccess: d.canAccess === true, addedBy: user.id, addedAt: new Date(),
      });
      copied.push({ discordId: d.discordId, canPrize: d.canPrize === true, canAccess: d.canAccess === true });
    });
    log_(user, id, 'event.create', {
      name: fields.name, startAt: iso_(fields.startAt), endAt: iso_(fields.endAt), coverUrl: fields.coverUrl, defaultAdmins: copied,
    });
    return { eventId: id };
  });
}

function saveDefaultAdmin_(user, p) {
  requireOwner_(user);
  var target = String(p.discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw apiError_('BAD_REQUEST', 'Discord user ID 格式不正確');
  if (target === String(CONFIG.OWNER_DISCORD_ID)) throw apiError_('BAD_REQUEST', '擁有者本來就有全部權限');
  var canPrize = p.canPrize === true, canAccess = p.canAccess === true;

  return withLock_(function () {
    var row = findRow_(SHEETS.DEFAULT_ADMINS, function (r) { return r.discordId === target; });
    var before = row ? { canPrize: row.canPrize === true, canAccess: row.canAccess === true } : null;
    if (!canPrize && !canAccess) {
      if (row) { getSheet_(SHEETS.DEFAULT_ADMINS).deleteRow(row._row); invalidateCache_(); }
    } else if (row) {
      setCells_(SHEETS.DEFAULT_ADMINS, row._row, { canPrize: canPrize, canAccess: canAccess });
    } else {
      appendObject_(SHEETS.DEFAULT_ADMINS, { discordId: target, name: userName_(target), canPrize: canPrize, canAccess: canAccess, addedBy: user.id, addedAt: new Date() });
    }
    log_(user, '', 'defaultAdmin.save', { target: target, targetName: userName_(target), before: before, after: { canPrize: canPrize, canAccess: canAccess } });
    return getOwnerData_(user);
  });
}

/* ------------------------------------------------------------------ */
/* 資料組裝                                                             */
/* ------------------------------------------------------------------ */

function requireEvent_(eventId) {
  var id = String(eventId || '');
  var ev = id && findRow_(SHEETS.EVENTS, function (r) { return r.id === id; });
  if (!ev) throw apiError_('NOT_FOUND', '找不到這個活動');
  return ev;
}

function validateEventFields_(p) {
  var name = str_(p.name, LIMITS.name, '活動名稱');
  var description = str_(p.description, LIMITS.description, '活動說明', true);
  var coverUrl = url_(p.coverUrl, '封面圖網址');
  var startAt = date_(p.startAt, '開始時間');
  var endAt = date_(p.endAt, '結束時間');
  if (endAt.getTime() <= startAt.getTime()) throw apiError_('BAD_REQUEST', '結束時間必須晚於開始時間');
  return { name: name, description: description, coverUrl: coverUrl, startAt: startAt, endAt: endAt };
}

function publicEvent_(ev, status) {
  return {
    id: ev.id,
    name: ev.name,
    description: ev.description,
    coverUrl: ev.coverUrl,
    startAt: iso_(ev.startAt),
    endAt: iso_(ev.endAt),
    status: status,
  };
}

function listEventAdmins_(eventId) {
  var owner = { discordId: String(CONFIG.OWNER_DISCORD_ID), name: userName_(String(CONFIG.OWNER_DISCORD_ID)) || '擁有者', canPrize: true, canAccess: true, isOwner: true };
  return [owner].concat(readRows_(SHEETS.EVENT_ADMINS)
    .filter(function (r) { return r.eventId === eventId; })
    .map(function (r) {
      return { discordId: r.discordId, name: userName_(r.discordId) || r.name, canPrize: r.canPrize === true, canAccess: r.canAccess === true, isOwner: false };
    }));
}

function prizeSummary_(eventId) {
  var drawnCount = {};
  readRows_(SHEETS.DRAWS).forEach(function (d) {
    if (d.eventId === eventId) drawnCount[d.prizeId] = (drawnCount[d.prizeId] || 0) + 1;
  });
  return readRows_(SHEETS.PRIZES)
    .filter(function (p) { return p.eventId === eventId; })
    .map(function (p) {
      var remaining = Number(p.remaining) || 0;
      var drawn = drawnCount[p.id] || 0;
      return { id: p.id, tier: p.tier, name: p.name, remaining: remaining, total: remaining + drawn, imageUrl: p.imageUrl || '' };
    });
}

function serializeDraw_(d) {
  return {
    id: d.id,
    eventId: d.eventId,
    time: iso_(d.time),
    discordId: d.discordId,
    name: d.name,
    prizeId: d.prizeId,
    tier: d.tier,
    prizeName: d.prizeName,
  };
}

function listUsers_() {
  return readRows_(SHEETS.USERS).map(function (u) {
    return { discordId: u.discordId, name: u.name, username: u.username };
  });
}

function userName_(discordId) {
  var u = findRow_(SHEETS.USERS, function (r) { return r.discordId === discordId; });
  return u ? u.name : '';
}

function parseRoles_(json) {
  try {
    var arr = JSON.parse(json || '[]');
    return Array.isArray(arr) ? arr.filter(function (r) { return r && DISCORD_ID_RE.test(String(r.id)); }) : [];
  } catch (e) {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* Log（只新增，不提供修改或刪除）                                        */
/* ------------------------------------------------------------------ */

function log_(user, eventId, action, detail) {
  appendObject_(SHEETS.LOGS, {
    time: new Date(),
    actorId: user.id,
    actorName: user.name,
    eventId: eventId || '',
    action: action,
    // 試算表單格上限 50,000 字元
    detail: clip_(JSON.stringify(detail || {}), 45000),
  });
}

var LOG_PAGE_SIZE = 100;

/** 由新到舊分頁；回傳 {items, total, offset, pageSize}，所有紀錄都能翻到，不會被新 log 擠掉 */
function readLogs_(filter, offset) {
  var all = readRows_(SHEETS.LOGS).filter(filter);
  var total = all.length;
  var end = total - offset;
  var start = Math.max(0, end - LOG_PAGE_SIZE);
  var items = end > 0 ? all.slice(start, end).reverse().map(function (l) {
    return { time: iso_(l.time), actorId: l.actorId, actorName: l.actorName, eventId: l.eventId, action: l.action, detail: l.detail };
  }) : [];
  return { items: items, total: total, offset: offset, pageSize: LOG_PAGE_SIZE };
}

/* ------------------------------------------------------------------ */
/* 輸入驗證                                                             */
/* ------------------------------------------------------------------ */

/** 移除控制字元、零寬字元與雙向文字控制字元（避免名稱偽裝） */
function cleanText_(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F؜​-‏‪-‮⁠-⁩﻿]/g, '')
    .trim();
}

function str_(v, max, label, optional) {
  var s = cleanText_(v);
  if (!s && !optional) throw apiError_('BAD_REQUEST', '請填寫' + label);
  if (s.length > max) throw apiError_('BAD_REQUEST', label + '太長了（最多 ' + max + ' 字）');
  return s;
}

function int_(v, min, max, label) {
  var n = Number(v);
  if (typeof v === 'boolean' || v === '' || v == null || !isFinite(n) || Math.floor(n) !== n || n < min || n > max) {
    throw apiError_('BAD_REQUEST', label + '必須是 ' + min + '～' + max + ' 的整數');
  }
  return n;
}

function url_(v, label) {
  var s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (s.length > LIMITS.url || !/^https:\/\/[^\s"'<>\\]+$/i.test(s)) throw apiError_('BAD_REQUEST', label + '必須是 https 開頭的網址');
  return s;
}

function date_(v, label) {
  var d = new Date(String(v || ''));
  if (isNaN(d.getTime())) throw apiError_('BAD_REQUEST', '請填寫正確的' + label);
  return d;
}

function clip_(s, max) {
  return String(s == null ? '' : s).slice(0, max);
}

/* ------------------------------------------------------------------ */
/* 試算表存取（每次請求內快取讀取結果）                                    */
/* ------------------------------------------------------------------ */

var READ_CACHE_ = {};
var SS_ = null;

function invalidateCache_() {
  READ_CACHE_ = {};
}

function getSpreadsheet_() {
  if (SS_) return SS_;
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw apiError_('NOT_SETUP', '系統尚未初始化，請管理員先執行 setup()');
  SS_ = SpreadsheetApp.openById(id);
  return SS_;
}

function getSheet_(def) {
  var sh = getSpreadsheet_().getSheetByName(def.name);
  if (!sh) throw apiError_('NOT_SETUP', '系統尚未初始化，請管理員先執行 setup()');
  return sh;
}

/**
 * 讀取整張表，回傳物件陣列，每筆附上 _row（實際列號）。
 * 字串欄位一律轉成字串（ID 不會被當成數字），布林與日期保持原型別。
 */
function readRows_(def) {
  if (READ_CACHE_[def.name]) return READ_CACHE_[def.name];
  var sh = getSheet_(def);
  var last = sh.getLastRow();
  var out = [];
  if (last >= 2) {
    var values = sh.getRange(2, 1, last - 1, def.headers.length).getValues();
    values.forEach(function (r, i) {
      if (r.join('') === '') return;
      var obj = { _row: i + 2 };
      def.headers.forEach(function (h, j) {
        var v = r[j];
        obj[h] = (v instanceof Date || typeof v === 'boolean' || typeof v === 'number') ? v : String(v);
      });
      // ID 類欄位一律字串
      ['id', 'eventId', 'discordId', 'prizeId', 'actorId'].forEach(function (k) { if (k in obj) obj[k] = String(obj[k]); });
      out.push(obj);
    });
  }
  READ_CACHE_[def.name] = out;
  return out;
}

function findRow_(def, predicate) {
  var rows = readRows_(def);
  for (var i = 0; i < rows.length; i++) if (predicate(rows[i])) return rows[i];
  return null;
}

/**
 * 寫入前處理：字串一律加上 ' 前綴，讓試算表當成純文字。
 * 防止公式注入（例如暱稱取成 =IMPORTXML(...)），也避免長數字 ID 被轉成數字而失去精度。
 */
function toCell_(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date || typeof v === 'boolean' || typeof v === 'number') return v;
  var s = String(v);
  return s === '' ? '' : "'" + s;
}

function appendRow_(def, values) {
  getSheet_(def).appendRow(values.map(toCell_));
  delete READ_CACHE_[def.name];
}

function appendObject_(def, obj) {
  appendRow_(def, def.headers.map(function (h) { return obj[h]; }));
}

function writeRow_(def, row, values) {
  getSheet_(def).getRange(row, 1, 1, values.length).setValues([values.map(toCell_)]);
  delete READ_CACHE_[def.name];
}

function setCell_(def, row, header, value) {
  var col = def.headers.indexOf(header) + 1;
  if (col < 1) throw new Error('Unknown column ' + header);
  getSheet_(def).getRange(row, col).setValue(toCell_(value));
  delete READ_CACHE_[def.name];
}

/** 多欄更新：讀出整列、合併後一次寫回，避免只寫到一半 */
function setCells_(def, row, obj) {
  var sh = getSheet_(def);
  var current = sh.getRange(row, 1, 1, def.headers.length).getValues()[0];
  var values = def.headers.map(function (h, i) {
    if (h in obj) return toCell_(obj[h]);
    var v = current[i];
    return (typeof v === 'string') ? toCell_(v) : v; // 原本的字串也要保持純文字
  });
  sh.getRange(row, 1, 1, values.length).setValues([values]);
  delete READ_CACHE_[def.name];
}

/* ------------------------------------------------------------------ */
/* 其他工具                                                             */
/* ------------------------------------------------------------------ */

function withLock_(fn, busyMessage) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw apiError_('BUSY', busyMessage || '系統忙碌中，請稍後再試');
  try {
    invalidateCache_();
    var result = fn();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

/** 密碼學等級的隨機整數 [0, n)：以 UUID（SecureRandom）經 SHA-256 取 48 bits，並以拒絕取樣避免取餘數偏差 */
function secureRandomInt_(n) {
  if (!(n >= 1) || n > 0xFFFFFFFF) throw new Error('bad range');
  var RANGE = 281474976710656; // 2^48
  var limit = RANGE - (RANGE % n);
  for (;;) {
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid());
    var x = 0;
    for (var i = 0; i < 6; i++) x = x * 256 + (bytes[i] & 0xff);
    if (x < limit) return x % n;
  }
}

function randomHex_(nBytes) {
  var out = '';
  while (out.length < nBytes * 2) {
    out += Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid())
      .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
  }
  return out.slice(0, nBytes * 2);
}

function iso_(d) {
  return d instanceof Date ? d.toISOString() : (d ? String(d) : '');
}

function apiError_(code, message) {
  var err = new Error(message);
  err.code = code;
  return err;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
