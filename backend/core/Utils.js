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
