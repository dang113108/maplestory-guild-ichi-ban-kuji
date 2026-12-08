/* ------------------------------------------------------------------ */
/* 登入憑證管理
/*   擁有者寫死在 Config，任何 API 都不能新增／修改／移除這個權限。
/*   登入管理員（擁有者指派）可以撤銷擁有者以外的人的登入憑證。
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
  cache.remove('mokd:' + user.jti);
  cache.remove('mokl:' + user.jti);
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
      cache.remove('mokd:' + jti);
      cache.remove('mokl:' + jti);
      if (row && !row.revokedAt) {
        setCells_(SHEETS.SESSIONS, row._row, { revokedAt: new Date(), revokedBy: user.id });
        affected.push({ jti: jti.slice(0, 8), discordId: row.discordId, name: row.name });
      }
    });
    Object.keys(shards).forEach(function (key) { props.setProperty(key, JSON.stringify(shards[key])); });
    log_(user, '', reason, Object.assign({ sessions: affected }, extra || {}));
  });
}
