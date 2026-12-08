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
  var myDraws = {}; // eventId → 我在這個活動抽到的籤（依時間）
  readRows_(SHEETS.DRAWS).forEach(function (d) { if (d.discordId === user.id) (myDraws[d.eventId] = myDraws[d.eventId] || []).push(d); });

  var visible = readRows_(SHEETS.EVENTS)
    .map(function (ev, i) {
      var perms = permsFor_(user, ev.id);
      var hasRole = hasEventRoleLive_(user, ev);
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
    var mine = myDraws[ev.id] || [];
    var d = bestDraw_(mine, ev.id); // 抽到過的最大獎（獎品清單越前面越大）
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
      myDrawCount: mine.length,
      drawsLeft: Math.max(0, drawQuota_(ev, user.id) - mine.length),
    };
  });
  return paged ? { items: items, total: visible.length, page: pageNo, pageSize: size } : items;
}

/** 幾張籤裡最大的獎：依獎品清單順序（第一項最大）；獎品已被刪掉的排最後 */
function bestDraw_(draws, eventId) {
  if (!draws.length) return null;
  // 1 獎、2 獎、SP 賞（和 2 獎同級，排在 2 獎後面）、其他
  var order = {};
  var n = 0;
  readRows_(SHEETS.PRIZES).filter(function (p) { return p.eventId === eventId; }).forEach(function (p) {
    if (p.sp === true) order[p.id] = 1.5;
    else order[p.id] = n++;
  });
  var rank = function (d) { return d.prizeId in order ? order[d.prizeId] : 1e9; };
  return draws.reduce(function (best, d) { return rank(d) < rank(best) ? d : best; });
}

function getEvent_(user, eventId) {
  var ev = requireEvent_(eventId);
  var perms = permsFor_(user, ev.id);
  var status = eventStatus_(ev, Date.now());
  var hasRole = hasEventRoleLive_(user, ev);
  if (!canSeeEvent_(user, ev, hasRole)) throw apiError_('FORBIDDEN', '你沒有參加這個活動的資格');
  // 尚未開始：管理員以外不能進入。已結束／已關閉：可唯讀查看結果與公開紀錄（不能抽，抽獎另有檢查）
  if (!perms.any && status === 'upcoming') throw apiError_('EVENT_CLOSED', statusMessage_(status));
  var pub = eventPublicData_(ev.id);
  // 還沒挑款式的籤：附上可以挑的款式（只給本人）
  var myDraws = (pub.byUser[user.id] || []).map(function (d) {
    return d.variantPending ? attachChoices_(Object.assign({}, d), ev.id) : d;
  });
  var quota = drawQuota_(ev, user.id);
  var drawsLeft = Math.max(0, quota - myDraws.length);
  return {
    event: publicEvent_(ev, status),
    prizes: pub.prizes,
    admins: pub.admins,
    myDraw: myDraws.length ? myDraws[myDraws.length - 1] : null, // 最新一張（相容舊版前端）
    myDraws: myDraws.slice().reverse(), // 新的在前
    drawQuota: quota,
    drawsLeft: drawsLeft,
    canDraw: status === 'open' && hasRole && drawsLeft > 0,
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
  return 'evpub2:' + eventId; // 2：byUser 改成陣列（多抽）
}

function eventPublicData_(eventId) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get(eventPubKey_(eventId));
  if (hit) {
    try { return JSON.parse(hit); } catch (e) { /* 重算 */ }
  }
  var byUser = {};
  var publicDraws = [];
  var names = variantNames_(eventId);
  readRows_(SHEETS.DRAWS).forEach(function (d) {
    if (d.eventId !== eventId) return;
    (byUser[d.discordId] = byUser[d.discordId] || []).push(serializeDraw_(d, names));
    var pd = { time: iso_(d.time), name: d.name, tier: d.tier, prizeName: d.prizeName };
    if (d.message) pd.message = d.message; // 抽完時留的話（特效廣播）
    var imgs = drawVariantImgs_(d);
    if (imgs.length) { pd.imageUrl = imgs[0]; pd.imageUrls = imgs; pd.variantNames = drawVariantIds_(d).map(function (id) { return names[id] || ''; }); } // 抽到的款式
    publicDraws.push(pd);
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

/**
 * 抽一張。reqId：前端每按一次抽獎產生一個編號，自動重送時沿用同一個。
 * 同一個編號已經抽過 → 直接回傳那一次的結果，不會再扣一抽（人多時回應沒收到、自動重送也不會吃虧）。
 */
function drawEvent_(user, eventId, reqId) {
  reqId = /^[A-Za-z0-9-]{8,64}$/.test(String(reqId || '')) ? String(reqId) : '';
  var ev = requireEvent_(eventId);
  var replay = findDrawByReq_(ev.id, user.id, reqId);
  if (replay) return drawResult_(replay, ev.id);

  if (eventStatus_(ev, Date.now()) !== 'open') throw apiError_('EVENT_CLOSED', statusMessage_(eventStatus_(ev, Date.now())));
  if (!hasEventRoleLive_(user, ev)) throw apiError_('FORBIDDEN', '你沒有參加這個活動的資格');

  // 不需要鎖的便宜檢查先做，避免無效請求去打 Discord 或搶鎖
  var used = countMyDraws_(readRows_(SHEETS.DRAWS), ev.id, user.id);
  if (used >= drawQuota_(ev, user.id)) throw noDrawsLeft_(ev, user.id);
  var left = 0;
  readRows_(SHEETS.PRIZES).forEach(function (p) { if (p.eventId === ev.id) left += Math.max(0, Number(p.remaining) || 0); });
  if (left <= 0) throw apiError_('SOLD_OUT', '獎品已全部抽完');
  rateLimit_('draw:' + user.id, 1, RATE.drawCooldownSec, '請稍等幾秒再試', 'cooldown');

  // 用 Discord 即時重新檢查身分組（避免登入後被移除身分組仍能抽）
  // 快取 60 秒：連抽、排隊自動重試時不必每次都再問 Discord（Discord 對這個查詢限流很嚴）
  if (!hasEventRole_(recheckMember_(user, 60), ev)) throw apiError_('FORBIDDEN', '你目前沒有參加這個活動所需的身分組');

  // 被刪過幾次（重抽紀錄用）：要讀整張 log 表，放在鎖外面，不拖慢排隊中的其他人
  var deletes = countDrawDeletes_(ev.id, user.id);

  return withLock_(function () {
    // 取得鎖之後重新讀取，確保活動狀態、抽數與庫存是最新的
    invalidateCache_();
    var fresh = requireEvent_(eventId);
    var dup = findDrawByReq_(fresh.id, user.id, reqId); // 同一個編號同時送了兩次
    if (dup) return drawResult_(dup, fresh.id);
    var status = eventStatus_(fresh, Date.now());
    if (status !== 'open') throw apiError_('EVENT_CLOSED', statusMessage_(status));
    autoChooseExpired_(fresh.id); // 超過時間還沒挑款式的籤：隨機給
    var drawRows = readRows_(SHEETS.DRAWS);
    var usedNow = countMyDraws_(drawRows, fresh.id, user.id);
    var quota = drawQuota_(fresh, user.id);
    if (usedNow >= quota) throw noDrawsLeft_(fresh, user.id);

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

    // 有款式：再依各款剩餘數量給款式（兩段加權 = 整個籤池均勻抽一張）。一張籤可以給 n 個（可重複／不重複）。
    // 「自己挑款式」的獎項：先不給，紀錄標成待挑選，抽到的人之後自己挑（款式數量在挑的時候才扣，這段期間先保留）
    var counts = drawnCounts_(drawRows, fresh.id);
    var variants = parseVariants_(picked.variants);
    var n = perDraw_(picked);
    var distinct = distinct_(picked, variants);
    var choose = picked.choose === true && variants.length > 0;
    var pendingNow = counts.pending[picked.id] || 0;
    var newRemaining = Number(picked.remaining) - 1;
    var chosen = [];
    if (variants.length && !choose) {
      var idx = pickVariants_(variants, n, distinct, newRemaining + pendingNow);
      if (!idx) throw apiError_('BUSY', '獎品資料不一致，請管理員重新儲存這個獎項'); // 獎項有剩但款式湊不齊
      idx.forEach(function (i) { variants[i].remaining -= 1; chosen.push(variants[i]); });
      newRemaining = variantRemaining_(variants, n, distinct, pendingNow);
      setCells_(SHEETS.PRIZES, picked._row, { remaining: newRemaining, variants: JSON.stringify(variants) });
    } else {
      setCell_(SHEETS.PRIZES, picked._row, 'remaining', newRemaining);
    }
    var record = {
      id: Utilities.getUuid(),
      eventId: fresh.id,
      time: new Date(),
      discordId: user.id,
      name: user.name,
      prizeId: picked.id,
      tier: picked.tier,
      prizeName: picked.name,
      reqId: reqId,
      variantId: chosen.length ? chosen.map(function (v) { return v.id; }).join(',') : choose ? VARIANT_PENDING : '',
      variantImg: chosen.map(function (v) { return v.imageUrl; }).join(' '),
    };    appendObject_(SHEETS.DRAWS, record);
    var logged = { drawId: record.id, prizeId: picked.id, tier: picked.tier, prizeName: picked.name, poolBefore: pool, nth: usedNow + 1, quota: quota };
    if (chosen.length) { logged.variantId = record.variantId; logged.variantImg = record.variantImg; }
    log_(user, fresh.id, 'draw', logged);
    // 重抽：這一抽用的是「被刪掉的紀錄退回來的次數」（已抽 + 被刪 ≥ 可抽次數）
    if (deletes > 0 && usedNow + deletes >= quota) {
      log_(user, fresh.id, 'draw.redo', { name: user.name, tier: picked.tier, prizeName: picked.name, times: deletes });
    }

    // 用鎖內已讀到的資料算回傳值（剛寫入的這一筆自己加上，不再重讀整張表）
    counts.byPrize[picked.id] = (counts.byPrize[picked.id] || 0) + 1;
    chosen.forEach(function (v) { counts.byVariant[v.id] = (counts.byVariant[v.id] || 0) + 1; });
    if (choose) counts.pending[picked.id] = (counts.pending[picked.id] || 0) + 1;
    var draw = serializeDraw_(record);
    if (choose) attachChoices_(draw, fresh.id, picked);
    return {
      draw: draw,
      imageUrl: chosen.length ? chosen[0].imageUrl : picked.imageUrl || '',
      drawsLeft: Math.max(0, quota - usedNow - 1),
      prizes: spLast_(prizes).map(function (p) {
        return p === picked ? prizeView_(p, counts, false, newRemaining, variants) : prizeView_(p, counts, false);
      }),
    };
  }, '抽獎人數眾多，排隊中');
}

/**
 * 抽完留言（特效廣播）：只有抽到這張籤的本人、抽完後 MESSAGE_WINDOW_MIN 分鐘內、每張籤一次。
 * 留言會公開顯示在活動頁的特效廣播；管理員可以刪除（draw.clearMessage）。
 */
function postDrawMessage_(user, eventId, drawId, text) {
  var msg = normalizeBroadcast_(String(text == null ? '' : text).slice(0, 200));
  if (!msg) throw apiError_('BAD_REQUEST', '請輸入留言');
  if (wrapBroadcast_(msg).length > BCAST_MSG_LINES) throw apiError_('BAD_REQUEST', '留言最多三行（一行 8 個中文字或 13 個英數字）');
  return withLock_(function () {
    var row = findRow_(SHEETS.DRAWS, function (d) { return d.id === String(drawId) && d.eventId === String(eventId); });
    if (!row || row.discordId !== user.id) throw apiError_('NOT_FOUND', '找不到這張籤');
    if (row.message) throw apiError_('BAD_REQUEST', '這張籤已經留過言了');
    var t = row.time instanceof Date ? row.time.getTime() : Date.parse(row.time);
    if (!(Date.now() - t <= MESSAGE_WINDOW_MIN * 60000)) throw apiError_('BAD_REQUEST', '留言時間已過，只有抽完當下可以留言');
    setCells_(SHEETS.DRAWS, row._row, { message: msg, messageAt: new Date() });
    log_(user, row.eventId, 'draw.message', { drawId: row.id, tier: row.tier, prizeName: row.prizeName, message: msg });
    return { message: msg };
  });
}

/** 抽到「自己挑款式」後要當場挑：超過這個時間還沒挑就隨機給 */
var CHOOSE_WINDOW_MIN = 10;

/**
 * 抽到「自己挑款式」的獎項之後，本人當場挑款式：一張籤給幾個就挑幾個（ids 可重複，除非設定不重複），每張籤一次。
 * variantIds = 'random'：不挑了，隨機給（離開開籤畫面時）。款式數量在這時才扣（獎項剩餘張數抽的時候已經扣過）。
 */
function chooseVariant_(user, eventId, drawId, variantIds) {
  return withLock_(function () {
    var row = findRow_(SHEETS.DRAWS, function (d) { return d.id === String(drawId || '') && d.eventId === String(eventId || ''); });
    if (!row || row.discordId !== user.id) throw apiError_('NOT_FOUND', '找不到這張籤');
    if (row.variantId !== VARIANT_PENDING) throw apiError_('BAD_REQUEST', '這張籤已經有款式了');
    var prize = findRow_(SHEETS.PRIZES, function (r) { return r.id === row.prizeId && r.eventId === row.eventId; });
    if (!prize) throw apiError_('NOT_FOUND', '找不到這個獎品');
    var expired = Date.now() - new Date(row.time).getTime() > CHOOSE_WINDOW_MIN * 60000;
    var random = variantIds === 'random' || expired;
    var updated = resolvePending_(row, prize, random ? null : variantIds, user);
    return { draw: serializeDraw_(updated, variantNames_(row.eventId)), prizes: prizeSummary_(row.eventId), auto: random && variantIds !== 'random' };
  });
}

/** 鎖內：把一張待挑的籤定下款式（ids = null 時隨機）。回傳更新後的紀錄 */
function resolvePending_(row, prize, variantIds, actor) {
  var variants = parseVariants_(prize.variants);
  var n = perDraw_(prize);
  var distinct = distinct_(prize, variants);
  var pending = drawnCounts_(readRows_(SHEETS.DRAWS), row.eventId).pending[prize.id] || 0;
  var owed = Math.max(0, Number(prize.remaining) || 0) + pending - 1; // 這張之外還要留的籤
  var picked;
  if (variantIds === null) {
    var idx = pickVariants_(variants, n, distinct, owed);
    if (!idx) throw apiError_('BUSY', '獎品資料不一致，請管理員重新儲存這個獎項');
    picked = idx.map(function (i) { return variants[i]; });
  } else {
    var ids = (Array.isArray(variantIds) ? variantIds : [variantIds]).map(function (x) { return String(x || ''); });
    if (ids.length !== n) throw apiError_('BAD_REQUEST', '請挑 ' + n + ' 個');
    if (distinct && ids.some(function (id, i) { return ids.indexOf(id) !== i; })) throw apiError_('BAD_REQUEST', '這個獎項每個都要不同款');
    picked = ids.map(function (id) {
      for (var i = 0; i < variants.length; i++) if (variants[i].id === id) return variants[i];
      throw apiError_('NOT_FOUND', '找不到這個款式，請重新整理');
    });
    var need = {};
    picked.forEach(function (v) { need[v.id] = (need[v.id] || 0) + 1; });
    if (picked.some(function (v) { return need[v.id] > v.remaining; })) throw apiError_('BAD_REQUEST', '有款式已經被挑完了，請重新挑');
  }
  picked.forEach(function (v) { v.remaining -= 1; });
  if (variantIds !== null && variantCapacity_(variants, n, distinct) < owed) throw apiError_('BAD_REQUEST', '這樣挑會讓後面的人湊不齊，請換一個組合');
  var vid = picked.map(function (v) { return v.id; }).join(',');
  var vimg = picked.map(function (v) { return v.imageUrl; }).join(' ');
  setCell_(SHEETS.PRIZES, prize._row, 'variants', JSON.stringify(variants));
  setCells_(SHEETS.DRAWS, row._row, { variantId: vid, variantImg: vimg });
  log_(actor, row.eventId, 'draw.choose', { drawId: row.id, tier: row.tier, prizeName: row.prizeName, variantId: vid, variantImg: vimg, random: variantIds === null });
  return Object.assign({}, row, { variantId: vid, variantImg: vimg });
}

/** 鎖內：這個活動超過時間還沒挑款式的籤，全部隨機給（抽到的人離開後沒回來） */
function autoChooseExpired_(eventId) {
  var now = Date.now();
  var expired = readRows_(SHEETS.DRAWS).filter(function (d) {
    return d.eventId === eventId && d.variantId === VARIANT_PENDING && now - new Date(d.time).getTime() > CHOOSE_WINDOW_MIN * 60000;
  });
  expired.forEach(function (d) {
    var prize = findRow_(SHEETS.PRIZES, function (r) { return r.id === d.prizeId && r.eventId === eventId; });
    if (!prize) return;
    try { resolvePending_(d, prize, null, { id: d.discordId, name: d.name }); } catch (e) { /* 湊不齊就留著給管理員處理 */ }
  });
}
/* 特效廣播的排版規則，與前端 lib/bcastText.ts 相同：中文、全形 5 單位，半形 3 單位，一行 40 單位 */
function normalizeBroadcast_(text) {
  return String(text)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(function (l) { return l.replace(/[^\S\n]+/g, ' ').trim(); })
    .filter(function (l) { return l; })
    .join('\n');
}

function wrapBroadcast_(text) {
  var out = [];
  normalizeBroadcast_(text).split('\n').forEach(function (para) {
    var line = '';
    var w = 0;
    Array.from(para).forEach(function (ch) {
      var u = ch.codePointAt(0) > 0xff ? BCAST_WIDE_UNITS : BCAST_NARROW_UNITS;
      if (w + u > BCAST_LINE_UNITS) {
        out.push(line.replace(/\s+$/, ''));
        line = ch === ' ' ? '' : ch;
        w = ch === ' ' ? 0 : u;
      } else {
        line += ch;
        w += u;
      }
    });
    if (line) out.push(line);
  });
  return out;
}

function countMyDraws_(drawRows, eventId, discordId) {
  var n = 0;
  drawRows.forEach(function (d) { if (d.eventId === eventId && d.discordId === discordId) n++; });
  return n;
}

function findDrawByReq_(eventId, discordId, reqId) {
  if (!reqId) return null;
  return findRow_(SHEETS.DRAWS, function (d) { return d.eventId === eventId && d.discordId === discordId && d.reqId === reqId; });
}

function noDrawsLeft_(ev, discordId) {
  return apiError_('ALREADY_DRAWN', drawQuota_(ev, discordId) <= 1 ? '你已經抽過這個活動了' : '你的抽獎次數已經用完了');
}

/** 已經抽過的那一次，組成和剛抽完一樣的回傳格式 */
function drawResult_(row, eventId) {
  var ev = requireEvent_(eventId);
  var prizes = prizeSummary_(eventId);
  var p = prizes.filter(function (x) { return x.id === row.prizeId; })[0];
  var draw = serializeDraw_(row);
  if (draw.variantPending) attachChoices_(draw, eventId);
  return {
    draw: draw,
    imageUrl: draw.imageUrl || (p ? p.imageUrl : ''),
    drawsLeft: Math.max(0, drawQuota_(ev, row.discordId) - countMyDraws_(readRows_(SHEETS.DRAWS), eventId, row.discordId)),
    prizes: prizes,
  };
}

function statusMessage_(status) {
  return { upcoming: '活動尚未開始', ended: '活動已結束', closed: '活動已關閉' }[status] || '活動目前不開放';
}
