/* ------------------------------------------------------------------ */
/* 資料組裝                                                             */
/* ------------------------------------------------------------------ */

function requireEvent_(eventId) {
  var id = String(eventId || '');
  var ev = id && findRow_(SHEETS.EVENTS, function (r) { return r.id === id; });
  if (!ev) throw apiError_('NOT_FOUND', '找不到這個活動');
  return ev;
}

function validateEventFields_(p) {
  var name = str_(p.name, LIMITS.name, '活動名稱');
  var description = str_(p.description, LIMITS.description, '活動說明', true);
  var coverUrl = url_(p.coverUrl, '封面圖網址');
  var startAt = date_(p.startAt, '開始時間');
  var endAt = date_(p.endAt, '結束時間');
  if (endAt.getTime() <= startAt.getTime()) throw apiError_('BAD_REQUEST', '結束時間必須晚於開始時間');
  return { name: name, description: description, coverUrl: coverUrl, startAt: startAt, endAt: endAt };
}

function publicEvent_(ev, status) {
  return {
    id: ev.id,
    name: ev.name,
    description: ev.description,
    coverUrl: ev.coverUrl,
    startAt: iso_(ev.startAt),
    endAt: iso_(ev.endAt),
    status: status,
    theme: parseTheme_(ev.theme),
  };
}

/** 活動外觀：只保留已知欄位且是 https 網址的值 */
function parseTheme_(json) {
  var t;
  try { t = JSON.parse(json || '{}'); } catch (e) { t = {}; }
  var out = {};
  THEME_KEYS.forEach(function (k) {
    var v = t && typeof t[k] === 'string' ? t[k] : '';
    if (/^https:\/\/[^\s"'<>\\]+$/i.test(v)) out[k] = v;
  });
  return out;
}

function listEventAdmins_(eventId) {
  var owner = { discordId: String(CONFIG.OWNER_DISCORD_ID), name: userName_(String(CONFIG.OWNER_DISCORD_ID)) || '擁有者', canPrize: true, canAccess: true, isOwner: true };
  return [owner].concat(readRows_(SHEETS.EVENT_ADMINS)
    .filter(function (r) { return r.eventId === eventId; })
    .map(function (r) {
      return { discordId: r.discordId, name: userName_(r.discordId) || r.name, canPrize: r.canPrize === true, canAccess: r.canAccess === true, isOwner: false };
    }));
}

function prizeSummary_(eventId) {
  var drawnCount = {};
  readRows_(SHEETS.DRAWS).forEach(function (d) {
    if (d.eventId === eventId) drawnCount[d.prizeId] = (drawnCount[d.prizeId] || 0) + 1;
  });
  return readRows_(SHEETS.PRIZES)
    .filter(function (p) { return p.eventId === eventId; })
    .map(function (p) {
      var remaining = Number(p.remaining) || 0;
      var drawn = drawnCount[p.id] || 0;
      return { id: p.id, tier: p.tier, name: p.name, remaining: remaining, total: remaining + drawn, imageUrl: p.imageUrl || '' };
    });
}

function serializeDraw_(d) {
  return {
    id: d.id,
    eventId: d.eventId,
    time: iso_(d.time),
    discordId: d.discordId,
    name: d.name,
    prizeId: d.prizeId,
    tier: d.tier,
    prizeName: d.prizeName,
  };
}

function listUsers_() {
  return readRows_(SHEETS.USERS).map(function (u) {
    return { discordId: u.discordId, name: u.name, username: u.username };
  });
}

function userName_(discordId) {
  var u = findRow_(SHEETS.USERS, function (r) { return r.discordId === discordId; });
  return u ? u.name : '';
}

function parseRoles_(json) {
  try {
    var arr = JSON.parse(json || '[]');
    return Array.isArray(arr) ? arr.filter(function (r) { return r && DISCORD_ID_RE.test(String(r.id)); }) : [];
  } catch (e) {
    return [];
  }
}
