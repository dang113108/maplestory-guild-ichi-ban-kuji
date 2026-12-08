/* ------------------------------------------------------------------ */
/* 圖片上傳票：後端確認權限後簽一張短效票，前端拿票直接上傳到 Cloudflare Worker。 */
/* Worker 只認票、不碰登入；票用 UPLOAD_SECRET（指令碼屬性，與 Worker 的 secret 相同）簽章。 */
/* ------------------------------------------------------------------ */

var UPLOAD_KINDS = ['cover', 'prize', 'boxNet', 'ticket', 'seal', 'posterHead', 'stageBg', 'boardBg'];
var UPLOAD_TICKET_SEC = 600;

function uploadConfigured_() {
  return !!(CONFIG.UPLOAD_URL && uploadSecret_());
}

/** eventId 空白代表「建立新活動時的封面」，只有擁有者可以 */
function uploadTicket_(user, eventId, kind) {
  if (UPLOAD_KINDS.indexOf(String(kind)) < 0) throw apiError_('BAD_REQUEST', '不支援的圖片種類');
  var ev = eventId ? requirePerm_(user, eventId, 'prize').ev : null;
  if (!ev && !isOwner_(user)) throw apiError_('FORBIDDEN', '只有擁有者可以上傳');
  if (!uploadConfigured_()) throw apiError_('NOT_SETUP', '圖片上傳尚未設定');
  rateLimit_('upload:' + user.id, 30, 600, '上傳太頻繁，請稍後再試');
  var payload = {
    v: 1,
    e: ev ? ev.id : '_new',
    k: String(kind),
    u: user.id,
    exp: Math.floor(Date.now() / 1000) + UPLOAD_TICKET_SEC,
    n: Utilities.getUuid(),
    f: secretPrint_(uploadSecret_()),
  };
  var body = b64url_(Utilities.base64EncodeWebSafe(JSON.stringify(payload), Utilities.Charset.UTF_8));
  var secret = uploadSecret_();
  var sig = b64url_(Utilities.computeHmacSha256Signature(body, secret));
  return { ticket: body + '.' + sig, uploadUrl: CONFIG.UPLOAD_URL };
}

/** 不帶 = 的 base64url（可傳 bytes 或已編碼字串），Worker 端用同樣格式比對 */
function b64url_(s) {
  return (typeof s === 'string' ? s : Utilities.base64EncodeWebSafe(s)).replace(/=+$/, '');
}

/** 去掉頭尾空白與換行（貼上時常多帶，兩邊必須完全相同） */
function uploadSecret_() {
  return String(PropertiesService.getScriptProperties().getProperty('UPLOAD_SECRET') || '').trim();
}

/** 密碼指紋（SHA-256 前 8 碼 + 長度），只用來診斷兩邊密碼是否相同，無法反推密碼 */
function secretPrint_(s) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < 4; i++) hex += ('0' + ((d[i] + 256) % 256).toString(16)).slice(-2);
  return hex + ':' + s.length;
}
