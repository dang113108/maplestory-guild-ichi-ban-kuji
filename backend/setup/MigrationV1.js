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
/** 呼叫端需已持有 withLock_ */
function fixLegacyIdsInLock_(realId) {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('HAS_LEGACY_IDS')) return;
  var legacy = 'legacy:' + String(Number(realId));
  (function () {
    var remaining = 0;
    [SHEETS.DRAWS, SHEETS.EVENT_ADMINS].forEach(function (def) {
      readRows_(def).forEach(function (r) {
        if (r.discordId === legacy) setCell_(def, r._row, 'discordId', realId);
        else if (r.discordId.indexOf('legacy:') === 0) remaining++;
      });
    });
    if (!remaining) props.deleteProperty('HAS_LEGACY_IDS');
  })();
}
