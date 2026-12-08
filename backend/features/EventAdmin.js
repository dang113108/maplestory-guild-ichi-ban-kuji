/* ------------------------------------------------------------------ */
/* 活動管理                                                             */
/* ------------------------------------------------------------------ */

function getEventAdminData_(user, eventId) {
  var ctx = requirePerm_(user, eventId, 'any');
  var ev = ctx.ev, perms = ctx.perms;
  var data = {
    event: Object.assign(publicEvent_(ev, eventStatus_(ev, Date.now())), {
      allowedRoles: parseRoles_(ev.allowedRoles),
      showToAll: ev.showToAll === true,
      closed: ev.closed === true,
    }),
    perms: { prize: perms.prize, access: perms.access },
    prizes: prizeSummary_(ev.id, true), // 管理頁：保密的款式也給
    draws: readRows_(SHEETS.DRAWS).filter(function (d) { return d.eventId === ev.id; }).map(serializeDraw_).reverse(),
    admins: listEventAdmins_(ev.id),
  };
  if (perms.access) {
    data.users = listUsers_();
    data.logs = readLogs_(function (l) { return l.eventId === ev.id; }, 0);
    data.guildRoles = guildRoles_(); // 沒有設定 Bot 時為 null，前端改用手動輸入身分組 ID
    data.savedRoles = savedRoles_();
    // 加抽名單：每人加幾抽、已經抽了幾次
    var used = {};
    data.draws.forEach(function (d) { used[d.discordId] = (used[d.discordId] || 0) + 1; });
    var extra = extraDraws_(ev);
    data.extraDraws = Object.keys(extra).map(function (id) {
      return { discordId: id, name: userName_(id) || extra[id].name || '', extra: Math.floor(Number(extra[id].n)) || 0, used: used[id] || 0, quota: drawQuota_(ev, id) };
    });
  }
  return data;
}

/**
 * 伺服器的身分組清單（名稱、顏色）。
 * 一般登入只拿得到「自己有哪些身分組 ID」，要拿到名稱必須用 Bot：
 * 指令碼屬性設定 DISCORD_BOT_TOKEN，且該 Bot 已加入伺服器（不需要任何權限）。沒設定就回傳 null。
 */
function guildRoles_() {
  var token = PropertiesService.getScriptProperties().getProperty('DISCORD_BOT_TOKEN');
  if (!token) return null;
  var cache = CacheService.getScriptCache();
  var hit = cache.get('groles');
  if (hit) {
    try { return JSON.parse(hit); } catch (e) { /* 重新抓 */ }
  }
  var res = discordFetch_(DISCORD_API + '/guilds/' + CONFIG.GUILD_ID + '/roles', { headers: { Authorization: 'Bot ' + token } });
  if (res.status !== 200 || !Array.isArray(res.body)) return null;
  var guildId = String(CONFIG.GUILD_ID);
  var roles = res.body
    .filter(function (r) { return r && DISCORD_ID_RE.test(String(r.id)) && String(r.id) !== guildId && !r.managed; }) // 排除 @everyone 與 Bot 專用身分組
    .sort(function (a, b) { return (b.position || 0) - (a.position || 0); })
    .map(function (r) { return { id: String(r.id), name: clip_(cleanText_(r.name), 100), color: Math.max(0, Math.floor(Number(r.color) || 0)) }; });
  cache.put('groles', JSON.stringify(roles), 300);
  return roles;
}

/** 分頁讀取 log：活動的 log 需要該活動的權限管理；全域（eventId 空）需要擁有者，並可用 filter 篩選 */
function listLogs_(user, eventId, offset, filter) {
  offset = Math.max(0, Math.floor(Number(offset) || 0));
  if (!eventId) {
    requireOwner_(user);
    var f = filter && typeof filter === 'object' ? filter : {};
    var fEvent = String(f.eventId || ''); // '' = 全部、'-' = 不屬於任何活動的全站操作
    var fActor = String(f.actorId || '');
    var fActions = Array.isArray(f.actions) ? f.actions.slice(0, 30).map(String) : [];
    return readLogs_(function (l) {
      if (fEvent === '-' ? l.eventId !== '' : (fEvent && l.eventId !== fEvent)) return false;
      if (fActor && l.actorId !== fActor) return false;
      if (fActions.length && fActions.indexOf(l.action) < 0) return false;
      return true;
    }, offset);
  }
  var ev = requirePerm_(user, eventId, 'access').ev;
  return readLogs_(function (l) { return l.eventId === ev.id; }, offset);
}

function updateEvent_(user, p) {
  var fields = validateEventFields_(p);
  return withLock_(function () {
    var ev = requirePerm_(user, p.eventId, 'prize').ev;
    var before = { name: ev.name, description: ev.description, coverUrl: ev.coverUrl, startAt: iso_(ev.startAt), endAt: iso_(ev.endAt) };
    setCells_(SHEETS.EVENTS, ev._row, {
      name: fields.name, description: fields.description, coverUrl: fields.coverUrl, startAt: fields.startAt, endAt: fields.endAt,
    });
    log_(user, ev.id, 'event.update', {
      before: before,
      after: { name: fields.name, description: fields.description, coverUrl: fields.coverUrl, startAt: iso_(fields.startAt), endAt: iso_(fields.endAt) },
    });
    return getEventAdminData_(user, ev.id);
  });
}

/** 設定活動外觀（各部位的圖片網址）；需要獎項權限 */
function setEventTheme_(user, eventId, theme) {
  var src = theme && typeof theme === 'object' ? theme : {};
  var clean = {};
  THEME_KEYS.forEach(function (k) {
    var v = url_(src[k], '圖片網址');
    if (v) clean[k] = v;
  });
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'prize').ev;
    var before = parseTheme_(ev.theme);
    setCell_(SHEETS.EVENTS, ev._row, 'theme', JSON.stringify(clean));
    log_(user, ev.id, 'event.setTheme', { before: before, after: clean });
    return getEventAdminData_(user, ev.id);
  });
}

function savePrize_(user, p) {
  var tier = str_(p.tier, LIMITS.tier, '賞別');
  var name = str_(p.name, LIMITS.prizeName, '獎品名稱');
  var imageUrl = url_(p.imageUrl, '圖片網址');
  var variants = cleanVariants_(p.variants);
  var n = int_(p.perDraw === undefined || p.perDraw === '' ? 1 : p.perDraw, 1, LIMITS.maxPerDraw, '每張籤給幾個');
  var flags = {
    sp: p.sp === true, // SP 賞：固定排最後
    hidden: variants.length > 0 && p.hidden === true, // 抽到前不公開款式
    choose: variants.length > 0 && p.choose === true, // 抽到的人自己挑款式
    perDraw: n, // 每張籤給幾個
    distinct: variants.length > 0 && n > 1 && p.distinct === true, // 一張籤的多個不能同款
  };
  flags.teaser = flags.hidden && p.teaser === true; // 不公開時仍展示每款的問號預覽
  if (flags.distinct && variants.length < n) throw apiError_('BAD_REQUEST', '每個都要不同款時，款式至少要 ' + n + ' 種');
  if (!flags.teaser) variants.forEach(function (v) { delete v.teaserUrl; });
  var plain = variants.length ? 0 : int_(p.remaining, 0, LIMITS.maxRemaining, '剩餘數量');
  var logVariants = function (vs) { return vs.map(function (v) { return { imageUrl: v.imageUrl, remaining: v.remaining }; }); };
  var flagLog = function (o, src) {
    o.sp = src.sp === true;
    o.perDraw = perDraw_(src);
    o.hidden = src.hidden === true;
    o.teaser = src.teaser === true;
    o.choose = src.choose === true;
    o.distinct = src.distinct === true;
    return o;
  };

  return withLock_(function () {
    var ev = requirePerm_(user, p.eventId, 'prize').ev;
    if (p.prizeId) {
      var row = findRow_(SHEETS.PRIZES, function (r) { return r.id === String(p.prizeId) && r.eventId === ev.id; });
      if (!row) throw apiError_('NOT_FOUND', '找不到這個獎品');
      // 還沒挑款式的籤：款式數量要留給他們，所以獎項剩餘 = 湊得出的張數 − 待挑選
      var pending = drawnCounts_(readRows_(SHEETS.DRAWS), ev.id).pending[row.id] || 0;
      if (pending && !variants.length) throw apiError_('BAD_REQUEST', '還有 ' + pending + ' 人還沒挑款式，不能移除全部款式');
      if (pending && !flags.choose) throw apiError_('BAD_REQUEST', '還有 ' + pending + ' 人還沒挑款式，等他們挑完才能改成隨機');
      if (pending && n !== perDraw_(row)) throw apiError_('BAD_REQUEST', '還有 ' + pending + ' 人還沒挑款式，不能改每張籤給幾個');
      var cap = variants.length ? variantCapacity_(variants, n, flags.distinct) : 0;
      if (pending && cap < pending) throw apiError_('BAD_REQUEST', '還有 ' + pending + ' 人還沒挑款式，款式數量不夠留給他們');
      var remaining = variants.length ? cap - pending : plain;
      if (remaining > LIMITS.maxRemaining) throw apiError_('BAD_REQUEST', '剩餘數量太多了（最多 ' + LIMITS.maxRemaining + '）');
      var oldVariants = parseVariants_(row.variants);
      setCells_(SHEETS.PRIZES, row._row, Object.assign({ tier: tier, name: name, remaining: remaining, imageUrl: imageUrl, variants: variants.length ? JSON.stringify(variants) : '' }, flags));
      var before = flagLog({ tier: row.tier, name: row.name, remaining: row.remaining, imageUrl: row.imageUrl }, row);
      var after = flagLog({ tier: tier, name: name, remaining: remaining, imageUrl: imageUrl }, flags);
      if (oldVariants.length || variants.length) {
        before.variants = logVariants(oldVariants);
        after.variants = logVariants(variants);
      }
      log_(user, ev.id, 'prize.update', { prizeId: row.id, before: before, after: after });
    } else {
      var count = readRows_(SHEETS.PRIZES).filter(function (r) { return r.eventId === ev.id; }).length;
      if (count >= LIMITS.maxPrizes) throw apiError_('BAD_REQUEST', '獎品種類太多了');
      var rem = variants.length ? variantCapacity_(variants, n, flags.distinct) : plain;
      if (rem > LIMITS.maxRemaining) throw apiError_('BAD_REQUEST', '剩餘數量太多了（最多 ' + LIMITS.maxRemaining + '）');
      var id = Utilities.getUuid();
      appendObject_(SHEETS.PRIZES, Object.assign({ id: id, eventId: ev.id, tier: tier, name: name, remaining: rem, imageUrl: imageUrl, variants: variants.length ? JSON.stringify(variants) : '' }, flags));
      var created = flagLog({ prizeId: id, tier: tier, name: name, remaining: rem, imageUrl: imageUrl }, flags);
      if (variants.length) created.variants = logVariants(variants);
      log_(user, ev.id, 'prize.create', created);
    }
    return getEventAdminData_(user, ev.id);
  });
}
/** 前端送來的款式：[{ id?, imageUrl, remaining, teaserUrl? }]。沒有 id 的是新款式 */
function cleanVariants_(input) {
  if (input === undefined || input === null || input === '') return [];
  if (!Array.isArray(input)) throw apiError_('BAD_REQUEST', '款式格式不正確');
  if (input.length > LIMITS.maxVariants) throw apiError_('BAD_REQUEST', '款式最多 ' + LIMITS.maxVariants + ' 種');
  var seen = {};
  return input.map(function (v, i) {
    var label = '第 ' + (i + 1) + ' 款';
    var img = url_(v && v.imageUrl, label + '的圖片');
    if (!img) throw apiError_('BAD_REQUEST', '請上傳' + label + '的圖片');
    var id = v && typeof v.id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v.id) && !seen[v.id] ? v.id : Utilities.getUuid();
    seen[id] = true;
    var out = { id: id, imageUrl: img, remaining: int_(v && v.remaining, 0, LIMITS.maxRemaining, label + '的數量') };
    var teaser = url_(v && v.teaserUrl, label + '的預覽圖');
    if (teaser) out.teaserUrl = teaser;
    var vname = v && v.name ? str_(v.name, LIMITS.variantName, label + '的名字', true) : '';
    if (vname) out.name = vname;
    return out;
  });
}

/**
 * 放回籤池時要加回的地方：
 * 還沒挑款式 → 只加獎項；紀錄有款式且那幾款都還在 → 那幾款各 +1；紀錄沒款式且獎項也沒款式 → 只加獎項；
 * 其他（款式被刪、後來才加款式）→ 不放回
 */
function restockTarget_(prize, draw) {
  if (!prize) return null;
  if (draw.variantId === VARIANT_PENDING) return { variants: null, idx: [] };
  var variants = parseVariants_(prize.variants);
  var ids = drawVariantIds_(draw);
  if (!variants.length) return ids.length ? null : { variants: null, idx: [] };
  if (!ids.length) return null;
  var idx = [];
  for (var k = 0; k < ids.length; k++) {
    var found = -1;
    for (var i = 0; i < variants.length; i++) if (variants[i].id === ids[k]) found = i;
    if (found < 0) return null;
    idx.push(found);
  }
  return { variants: variants, idx: idx };
}
/**
 * 待挑款式的籤被刪掉、但不放回：保留給他的份當作已經送出，從剩最多的款式扣掉（count 張，每張 n 個）。
 * 回傳要寫回獎項的欄位；pendingAfter = 刪完後還剩幾張待挑。
 */
function consumePending_(prize, count, pendingAfter) {
  var variants = parseVariants_(prize.variants);
  if (!variants.length || count <= 0) return null;
  var n = perDraw_(prize), distinct = distinct_(prize, variants);
  for (var k = 0; k < count; k++) {
    var order = variants.map(function (v, i) { return i; }).filter(function (i) { return variants[i].remaining > 0; });
    order.sort(function (a, b) { return variants[b].remaining - variants[a].remaining; });
    for (var j = 0; j < n && order.length; j++) {
      var i = distinct ? order[j] : order.sort(function (a, b) { return variants[b].remaining - variants[a].remaining; })[0];
      if (i === undefined || variants[i].remaining <= 0) break;
      variants[i].remaining -= 1;
    }
  }
  return { variants: JSON.stringify(variants), remaining: variantRemaining_(variants, n, distinct, pendingAfter) };
}

function deletePrize_(user, eventId, prizeId) {
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'prize').ev;
    var row = findRow_(SHEETS.PRIZES, function (r) { return r.id === String(prizeId) && r.eventId === ev.id; });
    if (!row) throw apiError_('NOT_FOUND', '找不到這個獎品');
    getSheet_(SHEETS.PRIZES).deleteRow(row._row);
    invalidateCache_();
    log_(user, ev.id, 'prize.delete', { prizeId: row.id, tier: row.tier, name: row.name, remaining: row.remaining });
    return getEventAdminData_(user, ev.id);
  });
}

/** 刪除一筆抽獎紀錄，讓這個人可以重抽；restock = true 時把獎品放回籤池。
 *  必須填原因；原因、原本抽到的獎品、這個人第幾次被刪都會寫進公開變更紀錄，所以自己的紀錄也可以刪 */
function deleteDraw_(user, eventId, drawId, restock, reason) {
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'prize').ev;
    var row = findRow_(SHEETS.DRAWS, function (r) { return r.id === String(drawId) && r.eventId === ev.id; });
    if (!row) throw apiError_('NOT_FOUND', '找不到這筆紀錄');
    var why = str_(reason, LIMITS.reason, '刪除原因');
    var times = countDrawDeletes_(ev.id, row.discordId) + 1;
    var restocked = false;
    if (restock) {
      var prize = findRow_(SHEETS.PRIZES, function (r) { return r.id === row.prizeId && r.eventId === ev.id; });
      var target = restockTarget_(prize, row);
      if (target) {
        var upd = { remaining: (Number(prize.remaining) || 0) + 1 };
        if (target.variants) {
          target.idx.forEach(function (i) { target.variants[i].remaining += 1; });
          upd.variants = JSON.stringify(target.variants);
          // 有款式：剩餘張數依款式重算（每張籤多個時，放回的個數不一定剛好多一張）
          var pend = drawnCounts_(readRows_(SHEETS.DRAWS), ev.id).pending[prize.id] || 0;
          upd.remaining = variantRemaining_(target.variants, perDraw_(prize), distinct_(prize, target.variants), pend);
        }
        setCells_(SHEETS.PRIZES, prize._row, upd);
        restocked = true;
      }
    }
    if (!restocked && row.variantId === VARIANT_PENDING) {
      var pz = findRow_(SHEETS.PRIZES, function (r) { return r.id === row.prizeId && r.eventId === ev.id; });
      var pendAll = drawnCounts_(readRows_(SHEETS.DRAWS), ev.id).pending[row.prizeId] || 0;
      var used = pz ? consumePending_(pz, 1, pendAll - 1) : null;
      if (used) setCells_(SHEETS.PRIZES, pz._row, used);
    }
    getSheet_(SHEETS.DRAWS).deleteRow(row._row);
    invalidateCache_();
    log_(user, ev.id, 'draw.delete', { draw: serializeDraw_(row), restocked: restocked, reason: why, times: times });
    return getEventAdminData_(user, ev.id);
  });
}

/** 刪除某張籤的留言（特效廣播）。原本的內容會留在管理紀錄裡 */
function clearDrawMessage_(user, eventId, drawId) {
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'prize').ev;
    var row = findRow_(SHEETS.DRAWS, function (r) { return r.id === String(drawId) && r.eventId === ev.id; });
    if (!row) throw apiError_('NOT_FOUND', '找不到這筆紀錄');
    if (row.message) {
      setCells_(SHEETS.DRAWS, row._row, { message: '', messageAt: '' });
      log_(user, ev.id, 'draw.clearMessage', { drawId: row.id, name: row.name, tier: row.tier, prizeName: row.prizeName, message: row.message });
    }
    return getEventAdminData_(user, ev.id);
  });
}

/** 這個人在這個活動被刪過幾次抽獎紀錄（單筆刪除） */
function countDrawDeletes_(eventId, discordId) {
  var n = 0;
  readRows_(SHEETS.LOGS).forEach(function (l) {
    if (l.eventId !== eventId || l.action !== 'draw.delete') return;
    try { if (JSON.parse(l.detail).draw.discordId === discordId) n++; } catch (e) { /* 舊格式略過 */ }
  });
  return n;
}

/** 調整獎品顯示順序：order 是這個活動全部獎品 id 的新順序。直接把各列資料依新順序寫回原本那幾列 */
function reorderPrizes_(user, eventId, order) {
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'prize').ev;
    var rows = readRows_(SHEETS.PRIZES).filter(function (r) { return r.eventId === ev.id; });
    var ids = Array.isArray(order) ? order.map(String) : [];
    var sameSet = ids.length === rows.length && rows.every(function (r) { return ids.indexOf(r.id) >= 0; });
    if (!sameSet) throw apiError_('BAD_REQUEST', '獎品清單已變動，請重新整理後再試');
    var byId = {};
    rows.forEach(function (r) { byId[r.id] = r; });
    // SP 賞固定排最後
    ids = ids.filter(function (id) { return byId[id].sp !== true; }).concat(ids.filter(function (id) { return byId[id].sp === true; }));
    var slots = rows.map(function (r) { return r._row; }).sort(function (a, b) { return a - b; });
    ids.forEach(function (id, i) {
      var r = byId[id];
      setCells_(SHEETS.PRIZES, slots[i], { id: r.id, eventId: r.eventId, tier: r.tier, name: r.name, remaining: r.remaining, imageUrl: r.imageUrl, variants: r.variants, sp: r.sp === true, hidden: r.hidden === true, choose: r.choose === true, perDraw: r.perDraw, distinct: r.distinct === true, teaser: r.teaser === true });
    });
    invalidateCache_();
    log_(user, ev.id, 'prize.reorder', {
      before: rows.map(function (r) { return r.tier + ' ' + r.name; }),
      after: ids.map(function (id) { return byId[id].tier + ' ' + byId[id].name; }),
    });
    return getEventAdminData_(user, ev.id);
  });
}

/** 清空活動所有抽獎紀錄；restock = true 時把抽出的獎品全部放回籤池 */
function resetDraws_(user, eventId, restock) {
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'prize').ev;
    // 全部清掉（包含操作者自己的紀錄）；每一筆都會記在變更紀錄
    var draws = readRows_(SHEETS.DRAWS).filter(function (d) { return d.eventId === ev.id; });
    if (restock) {
      // 逐筆套用和單筆刪除相同的放回規則，最後每個獎項寫一次
      var state = {};
      readRows_(SHEETS.PRIZES).forEach(function (p) {
        if (p.eventId === ev.id) state[p.id] = { row: p, add: 0, variants: parseVariants_(p.variants), changed: false };
      });
      draws.forEach(function (d) {
        var s = state[d.prizeId];
        if (!s) return;
        var target = restockTarget_(s.row, d);
        if (!target) return;
        s.add += 1;
        if (target.variants) {
          target.idx.forEach(function (i) { s.variants[i].remaining += 1; });
          s.changed = true;
        }
      });
      Object.keys(state).forEach(function (id) {
        var s = state[id];
        if (!s.add) return;
        var upd = { remaining: (Number(s.row.remaining) || 0) + s.add };
        // 全部清掉後沒有待挑選的籤：有款式的獎項剩餘張數依款式重算
        if (s.changed) {
          upd.variants = JSON.stringify(s.variants);
          upd.remaining = variantRemaining_(s.variants, perDraw_(s.row), distinct_(s.row, s.variants), 0);
        }
        setCells_(SHEETS.PRIZES, s.row._row, upd);
      });
    }
    if (!restock) {
      var pendBy = drawnCounts_(draws, ev.id).pending;
      readRows_(SHEETS.PRIZES).forEach(function (pz) {
        if (pz.eventId !== ev.id || !pendBy[pz.id]) return;
        var used = consumePending_(pz, pendBy[pz.id], 0);
        if (used) setCells_(SHEETS.PRIZES, pz._row, used);
      });
    }
    var sh = getSheet_(SHEETS.DRAWS);
    draws.slice().sort(function (a, b) { return b._row - a._row; }).forEach(function (d) { sh.deleteRow(d._row); });
    invalidateCache_();
    // 每筆被清掉的紀錄各寫一行 log，避免單格字數上限截斷證據
    log_(user, ev.id, 'draws.reset', { count: draws.length, restock: restock });
    draws.forEach(function (d) { log_(user, ev.id, 'draws.reset.item', { draw: serializeDraw_(d), restock: restock }); });
    return getEventAdminData_(user, ev.id);
  });
}

function setEventClosed_(user, eventId, closed) {
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'access').ev;
    setCell_(SHEETS.EVENTS, ev._row, 'closed', closed);
    log_(user, ev.id, closed ? 'event.close' : 'event.reopen', {});
    return getEventAdminData_(user, ev.id);
  });
}

/** 驗證並整理身分組清單；有 Bot 時以伺服器上的真實名稱為準 */
function cleanRoles_(roles) {
  if (roles === undefined || roles === null) return [];
  if (!Array.isArray(roles) || roles.length > LIMITS.maxRoles) throw apiError_('BAD_REQUEST', '身分組格式錯誤');
  var clean = [];
  roles.forEach(function (r) {
    var id = String(r && r.id || '').trim();
    if (!DISCORD_ID_RE.test(id)) throw apiError_('BAD_REQUEST', '身分組 ID 格式不正確：' + clip_(id, 30));
    if (clean.some(function (c) { return c.id === id; })) return;
    clean.push({ id: id, label: clip_(cleanText_(r.label), LIMITS.roleLabel) || id });
  });
  // 有 Bot 時以伺服器上的真實名稱為準
  var gr = guildRoles_();
  if (gr) {
    clean.forEach(function (c) {
      var g = gr.filter(function (x) { return x.id === c.id; })[0];
      if (g) c.label = clip_(g.name, LIMITS.roleLabel);
    });
  }
  return clean;
}

/* 記住用過的身分組（ID ↔ 名稱），之後建立活動可直接勾選。存在指令碼屬性，最多 50 筆 */
var SAVED_ROLES_KEY = 'SAVED_ROLES';

function savedRoles_() {
  try {
    var a = JSON.parse(PropertiesService.getScriptProperties().getProperty(SAVED_ROLES_KEY) || '[]');
    return Array.isArray(a) ? a.filter(function (r) { return r && DISCORD_ID_RE.test(String(r.id)); }) : [];
  } catch (e) {
    return [];
  }
}

/** 呼叫端需已持有 withLock_；名稱以最新設定為準 */
function rememberRoles_(roles) {
  if (!roles || !roles.length) return;
  var list = savedRoles_();
  roles.forEach(function (r) {
    var hit = list.filter(function (x) { return x.id === r.id; })[0];
    if (hit) hit.label = r.label;
    else list.push({ id: r.id, label: r.label });
  });
  PropertiesService.getScriptProperties().setProperty(SAVED_ROLES_KEY, JSON.stringify(list.slice(-50)));
}

/** 從記住的清單移除（不影響已設定的活動）；能建立活動的人，或該活動有權限管理的人 */
function forgetRole_(user, id, eventId) {
  id = String(id || '');
  if (!canCreateEvents_(user)) requirePerm_(user, String(eventId || ''), 'access');
  return withLock_(function () {
    var list = savedRoles_();
    var gone = list.filter(function (x) { return x.id === id; })[0];
    if (gone) {
      list = list.filter(function (x) { return x.id !== id; });
      PropertiesService.getScriptProperties().setProperty(SAVED_ROLES_KEY, JSON.stringify(list));
      log_(user, '', 'roles.forget', { id: gone.id, label: gone.label });
    }
    return { saved: list };
  });
}

/** showToAll：沒有身分組的成員看得到活動（但不能抽）；未傳入則不變 */
function setEventRoles_(user, eventId, roles, showToAll) {
  var clean = cleanRoles_(roles);
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'access').ev;
    var before = parseRoles_(ev.allowedRoles);
    var beforeShow = ev.showToAll === true;
    var afterShow = typeof showToAll === 'boolean' ? showToAll : beforeShow;
    setCells_(SHEETS.EVENTS, ev._row, { allowedRoles: JSON.stringify(clean), showToAll: afterShow });
    rememberRoles_(clean);
    log_(user, ev.id, 'event.setRoles', { before: before, after: clean, showToAll: { before: beforeShow, after: afterShow } });
    return getEventAdminData_(user, ev.id);
  });
}

/* ---------------- 抽數（需要權限管理；都寫進公開紀錄） ---------------- */

/** 每人可抽次數（全體） */
function setDrawsPerUser_(user, eventId, n) {
  var v = int_(n, 0, LIMITS.maxDraws, '每人可抽次數');
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'access').ev;
    var before = drawsPerUser_(ev);
    if (before !== v) {
      setCell_(SHEETS.EVENTS, ev._row, 'drawsPerUser', v);
      log_(user, ev.id, 'event.setDrawsPerUser', { before: before, after: v });
    }
    return getEventAdminData_(user, ev.id);
  });
}

/** 設定某人的加抽數（直接設定成 n，0 = 取消；負數 = 比全體少） */
function grantDraws_(user, eventId, discordId, n, name) {
  var target = String(discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw apiError_('BAD_REQUEST', 'Discord user ID 格式不正確');
  var v = int_(n, -LIMITS.maxDraws, LIMITS.maxDraws, '加抽次數');
  return withLock_(function () {
    var ev = requirePerm_(user, eventId, 'access').ev;
    var map = extraDraws_(ev);
    var before = map[target] ? Math.floor(Number(map[target].n)) || 0 : 0;
    var targetName = userName_(target) || clip_(cleanText_(name), LIMITS.name) || (map[target] && map[target].name) || '';
    if (v === 0) delete map[target];
    else map[target] = { n: v, name: targetName };
    setCell_(SHEETS.EVENTS, ev._row, 'extraDraws', JSON.stringify(map));
    log_(user, ev.id, 'draws.grant', { target: target, targetName: targetName || target, before: before, after: v });
    return getEventAdminData_(user, ev.id);
  });
}

/** 新增／修改／移除活動管理員（兩種權限都取消 = 移除） */
function saveEventAdmin_(user, p) {
  var target = String(p.discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw apiError_('BAD_REQUEST', 'Discord user ID 格式不正確');
  if (target === String(CONFIG.OWNER_DISCORD_ID)) throw apiError_('BAD_REQUEST', '擁有者的權限不能修改');
  if (target === user.id && !isOwner_(user)) throw apiError_('BAD_REQUEST', '不能修改自己的權限');
  var canPrize = p.canPrize === true, canAccess = p.canAccess === true;

  return withLock_(function () {
    var ctx = requirePerm_(user, p.eventId, 'access');
    var ev = ctx.ev;
    var row = findRow_(SHEETS.EVENT_ADMINS, function (r) { return r.eventId === ev.id && r.discordId === target; });
    var before = row ? { canPrize: row.canPrize === true, canAccess: row.canAccess === true } : null;
    // 只能給予／拿掉「自己也擁有」的權限：只有權限管理的人不能動別人的獎項權限，
    // 避免透過分身或同夥把獎項權限拿到手
    var prevPrize = !!(before && before.canPrize);
    if (prevPrize !== canPrize && !ctx.perms.prize) {
      throw apiError_('FORBIDDEN', '你沒有獎項權限，不能給予或移除別人的獎項權限');
    }
    var sh = getSheet_(SHEETS.EVENT_ADMINS);
    if (!canPrize && !canAccess) {
      if (row) { sh.deleteRow(row._row); invalidateCache_(); }
    } else if (row) {
      setCells_(SHEETS.EVENT_ADMINS, row._row, { canPrize: canPrize, canAccess: canAccess });
    } else {
      appendObject_(SHEETS.EVENT_ADMINS, {
        eventId: ev.id, discordId: target, name: userName_(target), canPrize: canPrize, canAccess: canAccess, addedBy: user.id, addedAt: new Date(),
      });
    }
    log_(user, ev.id, 'eventAdmin.save', { target: target, targetName: userName_(target), before: before, after: { canPrize: canPrize, canAccess: canAccess } });
    return getEventAdminData_(user, ev.id);
  });
}
