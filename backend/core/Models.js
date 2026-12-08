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
    drawsPerUser: drawsPerUser_(ev),
  };
}

/* ---------------- 抽數 ---------------- */

/** 每人可抽次數（全體）；舊活動沒有這欄 = 1 */
function drawsPerUser_(ev) {
  var v = ev.drawsPerUser;
  if (v === '' || v === null || v === undefined) return 1;
  var n = Math.floor(Number(v));
  return isFinite(n) ? Math.max(0, Math.min(LIMITS.maxDraws, n)) : 1;
}

/** 個人加抽：{ discordId: { n: 加幾抽（可為負）, name } } */
function extraDraws_(ev) {
  try {
    var o = JSON.parse(ev.extraDraws || '{}');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch (e) {
    return {};
  }
}

/** 這個人在這個活動總共可以抽幾次 */
function drawQuota_(ev, discordId) {
  var x = extraDraws_(ev)[discordId];
  return Math.max(0, drawsPerUser_(ev) + (x ? Math.floor(Number(x.n)) || 0 : 0));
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

/* ---------------- 獎項款式（一個獎項多張圖，抽到時隨機給一款；規格見 design/prize-variants.md） ---------------- */

/** 款式：[{ id, imageUrl, remaining }]；格式不對的略過 */
function parseVariants_(json) {
  var arr;
  try { arr = JSON.parse(json || '[]'); } catch (e) { return []; }
  if (!Array.isArray(arr)) return [];
  return arr
    .filter(function (v) { return v && typeof v.id === 'string' && /^https:\/\/[^\s"'<>\\]+$/i.test(String(v.imageUrl || '')); })
    .map(function (v) { return { id: v.id, imageUrl: String(v.imageUrl), remaining: Math.max(0, Math.floor(Number(v.remaining)) || 0) }; });
}

/** 依剩餘數量加權挑一款（都沒剩回傳 -1） */
function pickVariant_(variants) {
  var pool = 0;
  variants.forEach(function (v) { pool += v.remaining; });
  if (pool <= 0) return -1;
  var t = secureRandomInt_(pool);
  for (var i = 0; i < variants.length; i++) {
    t -= variants[i].remaining;
    if (t < 0) return i;
  }
  return -1;
}

/** 抽到「自己挑款式」的獎項、還沒挑的紀錄：variantId 是這個值 */
var VARIANT_PENDING = '?';

/** 已抽數：{ byPrize: {prizeId: n}, byVariant: {variantId: n}, pending: {prizeId: 還沒挑款式的張數} } */
function drawnCounts_(drawRows, eventId) {
  var out = { byPrize: {}, byVariant: {}, pending: {} };
  drawRows.forEach(function (d) {
    if (d.eventId !== eventId) return;
    out.byPrize[d.prizeId] = (out.byPrize[d.prizeId] || 0) + 1;
    if (d.variantId === VARIANT_PENDING) out.pending[d.prizeId] = (out.pending[d.prizeId] || 0) + 1;
    else if (d.variantId) out.byVariant[d.variantId] = (out.byVariant[d.variantId] || 0) + 1;
  });
  return out;
}

/** SP 賞固定排在最後面（其他維持原順序） */
function spLast_(rows) {
  return rows.filter(function (p) { return p.sp !== true; }).concat(rows.filter(function (p) { return p.sp === true; }));
}

/**
 * 回傳給前端的獎項（remaining / variants 可用鎖內剛算好的值覆蓋）。
 * full = false（一般成員）且獎項設定「抽到前不公開款式」時，不給款式圖片，只給款式數。
 * 款式的 total = 剩餘 + 已抽出（還沒挑款式的不算在任何一款）。
 */
function prizeView_(p, counts, full, remaining, variants) {
  var rem = remaining !== undefined ? remaining : Math.max(0, Number(p.remaining) || 0);
  var vs = variants || parseVariants_(p.variants);
  var hidden = p.hidden === true && vs.length > 0;
  var out = {
    id: p.id,
    tier: p.tier,
    name: p.name,
    remaining: rem,
    total: rem + (counts.byPrize[p.id] || 0),
    imageUrl: p.imageUrl || '',
    sp: p.sp === true,
    hidden: hidden,
    choose: p.choose === true && vs.length > 0,
    variantCount: vs.length,
    variants: hidden && !full ? [] : vs.map(function (v) {
      return { id: v.id, imageUrl: v.imageUrl, remaining: v.remaining, total: v.remaining + (counts.byVariant[v.id] || 0) };
    }),
  };
  if (full) out.pending = counts.pending[p.id] || 0;
  return out;
}

function prizeSummary_(eventId, full) {
  var counts = drawnCounts_(readRows_(SHEETS.DRAWS), eventId);
  return spLast_(readRows_(SHEETS.PRIZES).filter(function (p) { return p.eventId === eventId; }))
    .map(function (p) { return prizeView_(p, counts, !!full); });
}

/** 還沒挑款式的籤：可以挑的款式（還有剩的，給本人看，所以不管是否保密都給圖） */
function variantChoices_(eventId, prizeId) {
  var p = findRow_(SHEETS.PRIZES, function (r) { return r.id === prizeId && r.eventId === eventId; });
  if (!p) return [];
  return parseVariants_(p.variants).filter(function (v) { return v.remaining > 0; });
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
    message: d.message || '',
    variantId: d.variantId === VARIANT_PENDING ? '' : d.variantId || '',
    imageUrl: d.variantImg || '', // 抽到的那一款（有款式才有）
    variantPending: d.variantId === VARIANT_PENDING, // 可以自己挑款式、還沒挑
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
