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

/** 能建立活動的人：擁有者，或擁有者指派的「活動建立者」（存在指令碼屬性 EVENT_CREATORS） */
var EVENT_CREATORS_KEY = 'EVENT_CREATORS';

function eventCreators_() {
  try {
    var a = JSON.parse(PropertiesService.getScriptProperties().getProperty(EVENT_CREATORS_KEY) || '[]');
    return Array.isArray(a) ? a.filter(function (r) { return r && DISCORD_ID_RE.test(String(r.discordId)); }) : [];
  } catch (e) {
    return [];
  }
}

function canCreateEvents_(user) {
  if (isOwner_(user)) return true;
  return eventCreators_().some(function (r) { return r.discordId === user.id; });
}

function requireCreator_(user) {
  if (!canCreateEvents_(user)) throw apiError_('FORBIDDEN', '你沒有建立活動的權限');
}

function requireOwner_(user) {
  if (!isOwner_(user)) throw apiError_('FORBIDDEN', '只有擁有者可以執行');
}

/** 看不看得到活動：建立者永遠看得到；其他人（含管理員）看身分組，或活動設定為「沒身分組也看得到」 */
function canSeeEvent_(user, ev, hasRole) {
  if (isOwner_(user) || String(ev.createdBy) === user.id) return true;
  return hasRole || ev.showToAll === true;
}

/**
 * 目前的身分組。登入憑證裡的身分組是登入當下的快照，登入後才拿到的身分組不會在裡面，
 * 所以憑證不符合時再向 Discord 即時確認一次（快取 60 秒）；Discord 查不到時用最近一次確認到的，再不行才退回憑證內容。
 */
function currentRoles_(user) {
  if (user._liveRoles) return user._liveRoles;
  try {
    user._liveRoles = recheckMember_(user, 60);
  } catch (e) {
    if (e && e.code === 'FORBIDDEN') throw e; // 已不是伺服器成員
    user._liveRoles = user.roles;
  }
  return user._liveRoles;
}

/** 先用憑證裡的身分組判斷，不符合再即時確認 */
function hasEventRoleLive_(user, ev) {
  if (hasEventRole_(user.roles, ev)) return true;
  return hasEventRole_(currentRoles_(user), ev);
}

function hasEventRole_(roles, ev) {
  var allowed = parseRoles_(ev.allowedRoles);
  if (!allowed.length) return true; // 未設定身分組 = 伺服器成員都可以參加
  return allowed.some(function (r) { return roles.indexOf(r.id) >= 0; });
}
