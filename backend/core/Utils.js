/* ------------------------------------------------------------------ */
/* 其他工具                                                             */
/* ------------------------------------------------------------------ */

/**
 * 全站寫入鎖。拿不到鎖時丟 BUSY：此時什麼都還沒寫，前端可以安全地自動重試。
 * 鎖內的工作要盡量短（只做必要的讀寫），人多時排隊的人才不會等太久。
 */
function withLock_(fn, busyMessage) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw apiError_('BUSY', busyMessage || '人潮擁擠，請稍後再試', 'lock');
  try {
    // 排隊前讀過的試算表內容會被 Apps Script 快取住（同一次執行內再讀會拿到舊值）：
    // 拿到鎖後先 flush、重新開啟試算表，鎖內讀到的才是其他人寫完之後的最新資料。
    // 少了這步，同時抽獎時剩餘張數會被覆蓋回舊值，可能抽出比實際更多張（壓力測試實測重現）。
    SpreadsheetApp.flush();
    SS_ = null;
    invalidateCache_();
    TOUCHED_EVENTS_ = [];
    var result = fn();
    SpreadsheetApp.flush();
    TOUCHED_EVENTS_.forEach(dropEventCache_);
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

/** reason：BUSY 的原因（lock／discord／cooldown／user-limit／login-limit），前端顯示與統計用 */
function apiError_(code, message, reason) {
  var err = new Error(message);
  err.code = code;
  if (reason) err.reason = reason;
  return err;
}

/* 「忙碌」統計：每小時各原因各幾次（存在快取，保留約 2 天），系統設定裡看得到 */
function busyBucket_(t) {
  return 'bstat:' + Utilities.formatDate(new Date(t), 'Asia/Taipei', 'yyyyMMddHH');
}
function noteBusy_(reason) {
  try {
    var cache = CacheService.getScriptCache();
    var key = busyBucket_(Date.now());
    var o = JSON.parse(cache.get(key) || '{}');
    o[reason] = (o[reason] || 0) + 1;
    cache.put(key, JSON.stringify(o), 48 * 3600);
  } catch (e) { /* 統計失敗不影響主流程 */ }
}
/** 最近 n 小時，新的在前：[{hour: 'MM/dd HH:00', counts: {lock: 3, discord: 10}}]（沒有紀錄的小時略過） */
function busyStats_(hours) {
  var cache = CacheService.getScriptCache();
  var keys = [];
  for (var i = 0; i < hours; i++) keys.push(busyBucket_(Date.now() - i * 3600 * 1000));
  var got = cache.getAll(keys);
  return keys.filter(function (k) { return got[k]; }).map(function (k) {
    var s = k.slice(6);
    return { hour: s.slice(4, 6) + '/' + s.slice(6, 8) + ' ' + s.slice(8, 10) + ':00', counts: JSON.parse(got[k]) };
  });
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
