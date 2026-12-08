/* ------------------------------------------------------------------ */
/* Session token：base64url(payload) + "." + base64url(HMAC-SHA256)    */
/* ------------------------------------------------------------------ */

/**
 * 用登入時暫存的 Discord token 重新確認身分 → 回傳最新的 roles。
 * cacheSec > 0 時，成功結果會快取幾秒（管理操作用），抽獎時傳 0 一律即時查詢。
 */
function recheckMember_(user, cacheSec) {
  var cache = CacheService.getScriptCache();
  // 短快取（抽獎用，≤ 60 秒）與長快取（管理頁用）分開存，抽獎不會吃到幾分鐘前的身分組
  var okKey = (cacheSec > 0 && cacheSec <= 60 ? 'mokd:' : 'mok:') + user.jti;
  if (cacheSec > 0) {
    var hit = cache.get(okKey);
    if (hit) return JSON.parse(hit);
  }
  var token = cache.get('dtok:' + user.jti);
  if (!token) throw apiError_('AUTH_EXPIRED', '為了確認你的身分，請重新登入');
  // Discord 叫我們等一下（被限流）時，等待期間不再去問，直接用上次確認到的身分組
  var member = discordCoolingDown_(user.jti) ? { status: 'unavailable' } : fetchMember_(token, user.jti);
  if (member.status === 'token_invalid') throw apiError_('AUTH_EXPIRED', '為了確認你的身分，請重新登入');
  if (member.status === 'not_member') throw apiError_('FORBIDDEN', '你已不是公會 Discord 伺服器的成員');
  if (member.status !== 'ok') {
    // Discord 限流或暫時連不上：用最近一次成功確認的身分組（1 小時內，登入時也會記一次）
    var last = cache.get('mokl:' + user.jti);
    if (last) return JSON.parse(last);
    throw apiError_('BUSY', '暫時無法向 Discord 確認身分，請稍後再試', 'discord');
  }
  if (cacheSec > 0) cache.put(okKey, JSON.stringify(member.roles), cacheSec);
  rememberRoles4Fallback_(user.jti, member.roles);
  return member.roles;
}

/** 最近一次成功確認的身分組：Discord 限流時的備援 */
var LAST_ROLES_SEC = 3600;
function rememberRoles4Fallback_(jti, roles) {
  CacheService.getScriptCache().put('mokl:' + jti, JSON.stringify(roles || []), LAST_ROLES_SEC);
}

/** Discord 回 429 時記下要等多久（個人 / 全域），等待期間不再呼叫 */
function discordCoolingDown_(jti) {
  var cache = CacheService.getScriptCache();
  return !!(cache.get('dcool:all') || (jti && cache.get('dcool:' + jti)));
}
function noteDiscordLimit_(jti, body, headers) {
  var sec = Math.ceil(Math.min(Math.max(Number(body && body.retry_after) || 5, 1), 600));
  var global = !!(body && body.global) || String((headers || {})['x-ratelimit-global'] || (headers || {})['X-RateLimit-Global'] || '') === 'true';
  CacheService.getScriptCache().put(global || !jti ? 'dcool:all' : 'dcool:' + jti, '1', Math.max(1, sec));
}

function ensureStillMember_(user) {
  recheckMember_(user, 300);
}

/** 以 CacheService 做近似的固定視窗計數限流（非原子，但足以擋掉大量濫用） */
function rateLimit_(key, max, windowSec, message, reason) {
  var cache = CacheService.getScriptCache();
  var bucket = 'rl:' + key + ':' + Math.floor(Date.now() / 1000 / windowSec);
  var n = Number(cache.get(bucket) || 0) + 1;
  cache.put(bucket, String(n), windowSec + 5);
  if (n > max) throw apiError_('BUSY', message, reason || 'limit');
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
