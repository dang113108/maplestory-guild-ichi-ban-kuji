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
  // 活動頁快取（見 eventPublicData_）：現在清一次，withLock_ 寫入完成（flush）後再清一次，
  // 避免剛好有人在寫入中途讀到舊資料又放回快取
  dropEventCache_(eventId);
  if (eventId && TOUCHED_EVENTS_.indexOf(eventId) < 0) TOUCHED_EVENTS_.push(eventId);
}

var TOUCHED_EVENTS_ = [];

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
