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

/* ---------------- 獎項款式（一個獎項多張圖；規格見 design/prize-variants.md） ---------------- */

var IMG_RE_ = /^https:\/\/[^\s"'<>\\]+$/i;

/** 款式：[{ id, imageUrl, remaining, teaserUrl }]；格式不對的略過。teaserUrl = 不公開時的預覽圖（選填） */
function parseVariants_(json) {
  var arr;
  try { arr = JSON.parse(json || '[]'); } catch (e) { return []; }
  if (!Array.isArray(arr)) return [];
  return arr
    .filter(function (v) { return v && typeof v.id === 'string' && IMG_RE_.test(String(v.imageUrl || '')); })
    .map(function (v) {
      var out = { id: v.id, imageUrl: String(v.imageUrl), remaining: Math.max(0, Math.floor(Number(v.remaining)) || 0) };
      if (IMG_RE_.test(String(v.teaserUrl || ''))) out.teaserUrl = String(v.teaserUrl);
      if (v.name) out.name = String(v.name).slice(0, LIMITS.variantName);
      return out;
    });
}

/** 每張籤給幾個（1～maxPerDraw） */
function perDraw_(p) {
  return Math.min(LIMITS.maxPerDraw, Math.max(1, Math.floor(Number(p.perDraw)) || 1));
}
/** 一張籤的多個是否不能重複款式（只有每張 2 個以上、有款式時有意義） */
function distinct_(p, variants) {
  return p.distinct === true && perDraw_(p) > 1 && variants.length > 0;
}

/**
 * 這些款式數量最多湊得出幾張籤（每張 n 個）。
 * 可重複：總數 ÷ n。不重複：最大的 t 使 Σ min(各款, t) ≥ t × n（每款在 t 張籤裡最多出現 t 次）。
 */
function variantCapacity_(variants, n, distinct) {
  var sum = 0;
  variants.forEach(function (v) { sum += v.remaining; });
  var max = Math.floor(sum / n);
  if (!distinct) return max;
  var lo = 0, hi = max;
  while (lo < hi) {
    var t = Math.ceil((lo + hi) / 2), got = 0;
    variants.forEach(function (v) { got += Math.min(v.remaining, t); });
    if (got >= t * n) lo = t; else hi = t - 1;
  }
  return lo;
}

/** 有款式的獎項：剩幾張籤 = 湊得出的張數 − 還沒挑款式的張數（他們的份先保留） */
function variantRemaining_(variants, n, distinct, pending) {
  return Math.max(0, variantCapacity_(variants, n, distinct) - (pending || 0));
}

/** 依剩餘數量加權挑一款（都沒剩回傳 -1）；skip[i] = true 的不挑 */
function pickVariant_(variants, skip) {
  var pool = 0;
  variants.forEach(function (v, i) { if (!(skip && skip[i])) pool += v.remaining; });
  if (pool <= 0) return -1;
  var t = secureRandomInt_(pool);
  for (var i = 0; i < variants.length; i++) {
    if (skip && skip[i]) continue;
    t -= variants[i].remaining;
    if (t < 0) return i;
  }
  return -1;
}

/**
 * 隨機給 n 個款式（回傳款式索引，可重複）。可重複：從所有剩下的「個」裡均勻抽 n 個。
 * 不重複：依剩餘數量加權、抽過的款式不再抽；need = 這次之後還要留幾張籤（剩餘＋待挑），
 * 抽出來會害後面湊不齊就重抽，試很多次都不行就給剩最多的 n 款（一定湊得齊）。湊不出來回傳 null。
 */
function pickVariants_(variants, n, distinct, need) {
  var work = variants.map(function (v) { return { remaining: v.remaining }; });
  if (!distinct) {
    var out = [];
    for (var k = 0; k < n; k++) {
      var i = pickVariant_(work);
      if (i < 0) return null;
      work[i].remaining -= 1;
      out.push(i);
    }
    return out;
  }
  var feasible = function (idx) {
    var after = variants.map(function (v, i) { return { remaining: v.remaining - (idx.indexOf(i) >= 0 ? 1 : 0) }; });
    return variantCapacity_(after, n, true) >= need;
  };
  for (var tries = 0; tries < 30; tries++) {
    var skip = {}, got = [];
    for (var j = 0; j < n; j++) {
      var x = pickVariant_(variants, skip);
      if (x < 0) break;
      skip[x] = true;
      got.push(x);
    }
    if (got.length === n && feasible(got)) return got;
  }
  var order = variants.map(function (v, i) { return i; }).filter(function (i) { return variants[i].remaining > 0; });
  order.sort(function (a, b) { return variants[b].remaining - variants[a].remaining; });
  return order.length >= n ? order.slice(0, n) : null;
}

/** 抽到「自己挑款式」的獎項、還沒挑的紀錄：variantId 是這個值 */
var VARIANT_PENDING = '?';

/** 紀錄上的款式：variantId 是逗號分隔的款式 id（一張籤多個時），variantImg 是空白分隔的圖 */
function drawVariantIds_(d) {
  return d.variantId && d.variantId !== VARIANT_PENDING ? String(d.variantId).split(',').filter(Boolean) : [];
}
function drawVariantImgs_(d) {
  return String(d.variantImg || '').split(/\s+/).filter(function (u) { return IMG_RE_.test(u); });
}

/** 已抽數：{ byPrize: {prizeId: 籤數}, byVariant: {variantId: 個數}, pending: {prizeId: 還沒挑款式的張數} } */
function drawnCounts_(drawRows, eventId) {
  var out = { byPrize: {}, byVariant: {}, pending: {} };
  drawRows.forEach(function (d) {
    if (d.eventId !== eventId) return;
    out.byPrize[d.prizeId] = (out.byPrize[d.prizeId] || 0) + 1;
    if (d.variantId === VARIANT_PENDING) out.pending[d.prizeId] = (out.pending[d.prizeId] || 0) + 1;
    drawVariantIds_(d).forEach(function (id) { out.byVariant[id] = (out.byVariant[id] || 0) + 1; });
  });
  return out;
}

/** SP 賞固定排在最後面（其他維持原順序） */
function spLast_(rows) {
  return rows.filter(function (p) { return p.sp !== true; }).concat(rows.filter(function (p) { return p.sp === true; }));
}

/**
 * 回傳給前端的獎項（remaining / variants 可用鎖內剛算好的值覆蓋）。
 * full = false（一般成員）且「抽到前不公開款式」時，不給款式圖：
 *   teaser = true（展示問號款式）→ 給每款的預覽圖（沒上傳就是空字串，前端用預設問號）與數量；否則只給款式數。
 * 款式的 total = 剩餘 + 已抽出（還沒挑款式的不算在任何一款）。
 */
function prizeView_(p, counts, full, remaining, variants) {
  var rem = remaining !== undefined ? remaining : Math.max(0, Number(p.remaining) || 0);
  var vs = variants || parseVariants_(p.variants);
  var hidden = p.hidden === true && vs.length > 0;
  var teaser = hidden && p.teaser === true;
  var view = function (v) {
    var o = { id: v.id, imageUrl: v.imageUrl, remaining: v.remaining, total: v.remaining + (counts.byVariant[v.id] || 0) };
    if (v.teaserUrl) o.teaserUrl = v.teaserUrl;
    if (v.name) o.name = v.name;
    return o;
  };
  var out = {
    id: p.id,
    tier: p.tier,
    name: p.name,
    remaining: rem,
    total: rem + (counts.byPrize[p.id] || 0),
    imageUrl: p.imageUrl || '',
    sp: p.sp === true,
    hidden: hidden,
    teaser: teaser,
    choose: p.choose === true && vs.length > 0,
    perDraw: perDraw_(p),
    distinct: distinct_(p, vs),
    variantCount: vs.length,
    variants: !hidden || full ? vs.map(view) : teaser ? vs.map(function (v) {
      var o = view(v);
      o.imageUrl = '';
      delete o.name; // 名字也算揭曉
      return o;
    }) : [],
  };
  if (full) out.pending = counts.pending[p.id] || 0;
  return out;
}

function prizeSummary_(eventId, full) {
  var counts = drawnCounts_(readRows_(SHEETS.DRAWS), eventId);
  return spLast_(readRows_(SHEETS.PRIZES).filter(function (p) { return p.eventId === eventId; }))
    .map(function (p) { return prizeView_(p, counts, !!full); });
}

/** 還沒挑款式的籤：附上可以挑的款式（還有剩的，只給本人，所以不管是否保密都給圖）與要挑幾個、能不能重複 */
function attachChoices_(draw, eventId, prizeRow) {
  var p = prizeRow || findRow_(SHEETS.PRIZES, function (r) { return r.id === draw.prizeId && r.eventId === eventId; });
  if (!p) return draw;
  var vs = parseVariants_(p.variants);
  draw.choices = vs.filter(function (v) { return v.remaining > 0; }).map(function (v) { return { id: v.id, imageUrl: v.imageUrl, remaining: v.remaining, name: v.name || '' }; });
  draw.chooseCount = perDraw_(p);
  draw.chooseDistinct = distinct_(p, vs);
  return draw;
}

/** 這個活動所有款式的名字：{ variantId: name }（中獎牆、我的籤顯示用） */
function variantNames_(eventId) {
  var out = {};
  readRows_(SHEETS.PRIZES).forEach(function (p) {
    if (p.eventId === eventId) parseVariants_(p.variants).forEach(function (v) { if (v.name) out[v.id] = v.name; });
  });
  return out;
}

/** names：variantNames_ 的結果（選填，有就附上每個款式的名字） */
function serializeDraw_(d, names) {
  var imgs = drawVariantImgs_(d);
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
    variantId: drawVariantIds_(d)[0] || '',
    variantIds: drawVariantIds_(d),
    imageUrl: imgs[0] || '', // 抽到的款式（有款式才有）
    imageUrls: imgs, // 一張籤多個時的每一個
    variantNames: names ? drawVariantIds_(d).map(function (id) { return names[id] || ''; }) : undefined,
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
