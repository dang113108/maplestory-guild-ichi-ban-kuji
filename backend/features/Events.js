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

var EVENT_PAGE_SIZE = 12;

/**
 * 活動列表（新的在前）。page 有給時分頁回傳 {items, total, page, pageSize}；沒給時回傳全部（相容舊版前端）。
 * 先用便宜的條件篩出看得到的活動、排序、切頁，只替這一頁的活動查管理員等較貴的資料。
 */
function listEvents_(user, page) {
  var now = Date.now();
  var myDraws = {};
  readRows_(SHEETS.DRAWS).forEach(function (d) { if (d.discordId === user.id) myDraws[d.eventId] = d; });

  var visible = readRows_(SHEETS.EVENTS)
    .map(function (ev, i) {
      var perms = permsFor_(user, ev.id);
      var hasRole = hasEventRole_(user.roles, ev);
      if (!canSeeEvent_(user, ev, hasRole)) return null;
      return { ev: ev, no: i + 1, perms: perms, hasRole: hasRole }; // no：流水號，依建立順序
    })
    .filter(Boolean)
    .sort(function (a, b) { return String(iso_(b.ev.startAt)).localeCompare(String(iso_(a.ev.startAt))); });

  var paged = page !== undefined && page !== null;
  var size = EVENT_PAGE_SIZE;
  var pageNo = paged ? Math.max(0, Math.floor(Number(page) || 0)) : 0;
  var slice = paged ? visible.slice(pageNo * size, pageNo * size + size) : visible;

  var items = slice.map(function (x) {
    var ev = x.ev;
    var status = eventStatus_(ev, now);
    var d = myDraws[ev.id];
    return {
      id: ev.id,
      no: x.no,
      name: ev.name,
      description: ev.description,
      coverUrl: ev.coverUrl,
      startAt: iso_(ev.startAt),
      endAt: iso_(ev.endAt),
      status: status,
      canEnter: status !== 'upcoming' || x.perms.any,
      hasRole: x.hasRole,
      isAdmin: x.perms.any,
      admins: listEventAdmins_(ev.id),
      myDraw: d ? { tier: d.tier, prizeName: d.prizeName } : null,
    };
  });
  return paged ? { items: items, total: visible.length, page: pageNo, pageSize: size } : items;
}

function getEvent_(user, eventId) {
  var ev = requireEvent_(eventId);
  var perms = permsFor_(user, ev.id);
  var status = eventStatus_(ev, Date.now());
  var hasRole = hasEventRole_(user.roles, ev);
  if (!canSeeEvent_(user, ev, hasRole)) throw apiError_('FORBIDDEN', '你沒有參加這個活動的資格');
  // 尚未開始：管理員以外不能進入。已結束／已關閉：可唯讀查看結果與公開紀錄（不能抽，抽獎另有檢查）
  if (!perms.any && status === 'upcoming') throw apiError_('EVENT_CLOSED', statusMessage_(status));
  var pub = eventPublicData_(ev.id);
  var myDraw = pub.byUser[user.id] || null;
  return {
    event: publicEvent_(ev, status),
    prizes: pub.prizes,
    admins: pub.admins,
    myDraw: myDraw,
    canDraw: status === 'open' && hasRole && !myDraw,
    hasRole: hasRole,
    // 沒資格時告訴他需要哪些身分組（只給名稱）
    requiredRoles: hasRole ? [] : parseRoles_(ev.allowedRoles).map(function (r) { return r.label; }),
    perms: { prize: perms.prize, access: perms.access },
    publicLog: pub.publicLog,
    publicDraws: pub.publicDraws,
  };
}

/*
 * 活動頁裡「每個人都一樣」的部分（獎品、管理員、中獎牆、公開紀錄）先算好放進快取。
 * 人多時大家同時開活動頁，不必每次都讀整張抽獎紀錄與 log 表，也減少和抽獎搶試算表的時間。
 * 任何寫入都會經過 log_()，由它清掉該活動的快取，所以抽完、改完馬上看得到。
 */
var EVENT_PUB_TTL = 30;

function eventPubKey_(eventId) {
  return 'evpub:' + eventId;
}

function eventPublicData_(eventId) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get(eventPubKey_(eventId));
  if (hit) {
    try { return JSON.parse(hit); } catch (e) { /* 重算 */ }
  }
  var byUser = {};
  var publicDraws = [];
  readRows_(SHEETS.DRAWS).forEach(function (d) {
    if (d.eventId !== eventId) return;
    byUser[d.discordId] = serializeDraw_(d);
    publicDraws.push({ time: iso_(d.time), name: d.name, tier: d.tier, prizeName: d.prizeName });
  });
  var data = {
    prizes: prizeSummary_(eventId),
    admins: listEventAdmins_(eventId),
    publicLog: publicLog_(eventId, 0),
    // 公開每個人的抽獎結果（不含 Discord ID）
    publicDraws: publicDraws.reverse(),
    byUser: byUser, // 只用來找「我的籤」，不會回傳給前端
  };
  var json = JSON.stringify(data);
  if (json.length < 90000) {
    try { cache.put(eventPubKey_(eventId), json, EVENT_PUB_TTL); } catch (e) { /* 太大就不快取 */ }
  }
  return data;
}

function dropEventCache_(eventId) {
  if (eventId) CacheService.getScriptCache().remove(eventPubKey_(eventId));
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
  // 快取 15 秒：人多排隊自動重試時，不必每次都再問 Discord（避免被 Discord 限流）
  if (!hasEventRole_(recheckMember_(user, 15), ev)) throw apiError_('FORBIDDEN', '你目前沒有參加這個活動所需的身分組');

  // 被刪過幾次（重抽紀錄用）：要讀整張 log 表，放在鎖外面，不拖慢排隊中的其他人
  var deletes = countDrawDeletes_(ev.id, user.id);

  return withLock_(function () {
    // 取得鎖之後重新讀取，確保活動狀態與庫存是最新的
    invalidateCache_();
    var fresh = requireEvent_(eventId);
    var status = eventStatus_(fresh, Date.now());
    if (status !== 'open') throw apiError_('EVENT_CLOSED', statusMessage_(status));
    var drawRows = readRows_(SHEETS.DRAWS);
    if (drawRows.some(function (d) { return d.eventId === fresh.id && d.discordId === user.id; })) {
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
    if (deletes > 0) log_(user, fresh.id, 'draw.redo', { name: user.name, tier: picked.tier, prizeName: picked.name, times: deletes });

    // 用鎖內已讀到的資料算回傳值（剛寫入的這一筆自己加上，不再重讀整張表）
    var drawn = {};
    drawRows.forEach(function (d) { if (d.eventId === fresh.id) drawn[d.prizeId] = (drawn[d.prizeId] || 0) + 1; });
    drawn[picked.id] = (drawn[picked.id] || 0) + 1;
    return {
      draw: serializeDraw_(record),
      imageUrl: picked.imageUrl || '',
      prizes: prizes.map(function (p) {
        var rem = p === picked ? newRemaining : Math.max(0, Number(p.remaining) || 0);
        return { id: p.id, tier: p.tier, name: p.name, remaining: rem, total: rem + (drawn[p.id] || 0), imageUrl: p.imageUrl || '' };
      }),
    };
  }, '抽獎人數眾多，排隊中');
}

function statusMessage_(status) {
  return { upcoming: '活動尚未開始', ended: '活動已結束', closed: '活動已關閉' }[status] || '活動目前不開放';
}
