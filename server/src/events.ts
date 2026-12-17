/* 活動（一般使用者）：列表、活動頁、抽獎、留言 */
import type { Ctx, SessionUser } from './context.ts';
import { ACTIVE_ADMIN, type AdminPermRow, liveRoles, makePerms } from './auth.ts';
import { bumpStmt, logStmtIf, mapPublicLog, publicLog, publicLogStmts } from './log.ts';
import {
  type DrawRow, type EventRow, type MineDraw, type Organizer, type PrizeRow, activeRounds, adminsStmt, bonusExcludes, bonusRounds, eventOrganizer, mapOrganizer, organizerStmt, attachChoices, canSeeEvent, drawQuota, eventStatusFor, guildAllowed, guildTagOf, hasEventRole, hasEventRoleLive,
  listEventAdmins, mapAdmins, mapPrizes, parseRoles, prizeSummary, prizeSummaryStmt, publicEvent, serializeDraw, statusMessage, variantDrawsStmt,
} from './models.ts';
import { type Actor } from './log.ts';
import { VARIANT_PENDING, drawVariantIds, drawVariantImgs, isDistinct, parseVariants, perDraw, pickVariants, variantCapacity, variantNames } from './variants.ts';
import { type ApiError, REQ_ID_RE, err, iso, random52, uuid } from './util.ts';
import { rateLimit } from './ratelimit.ts';
import { parseGiftMsgs } from './giftMsg.ts';
import { pushEvent } from './realtime.ts';

export const EVENT_PAGE_SIZE = 12;
export const MESSAGE_WINDOW_MIN = 30;
export const POLL_OPEN_MS = 60_000;
export const POLL_IDLE_MS = 300_000;

/* ---------------- 列表 ---------------- */

/** 活動一覽的篩選：open＝販售中、upcoming＝即將開始、closed＝已關閉（手動關閉或已結束） */
export const LIST_FILTERS = ['open', 'upcoming', 'closed'] as const;
type ListFilter = (typeof LIST_FILTERS)[number];
const filterOf = (status: string): ListFilter => (status === 'open' ? 'open' : status === 'upcoming' ? 'upcoming' : 'closed');

export async function listEvents(ctx: Ctx, user: SessionUser, page: unknown, filter?: unknown) {
  // 照編號排，新的在前（改開始時間不會影響順序）
  // 活動、我是哪些活動的管理員、我抽過的籤：一趟查完（每多一趟資料庫來回就多等一次）
  const [evRes, admRes, mineRes] = await ctx.db.batch([
    ctx.db.prepare('SELECT * FROM events WHERE space_id = ? ORDER BY seq DESC').bind(ctx.space.id),
    ctx.db.prepare(`SELECT a.event_id, a.can_prize, a.can_access FROM event_admins a JOIN events e ON e.id = a.event_id WHERE e.space_id = ?1 AND a.discord_id = ?2 AND ${ACTIVE_ADMIN(3, 'a.')}`).bind(ctx.space.id, user.id, ctx.now),
    ctx.db.prepare('SELECT event_id, prize_id, tier, prize_name, revealed_at, time FROM draws WHERE space_id = ? AND discord_id = ? ORDER BY time').bind(ctx.space.id, user.id),
  ]);
  const evs = evRes.results as EventRow[];
  const only = LIST_FILTERS.includes(filter as ListFilter) ? (filter as ListFilter) : null;
  const adminRows = admRes.results as { event_id: string; can_prize: number; can_access: number }[];
  const adminOf = new Map(adminRows.map((r) => [r.event_id, !!(r.can_prize || r.can_access)]));
  const owner = user.id === ctx.space.ownerId;
  // 測試模式：管理員（含擁有者）看到的是開放中，其他人是尚未開始
  const statusOf = (ev: EventRow, isAdmin: boolean) => eventStatusFor(ev, ctx.now, isAdmin || owner);

  const all: { ev: EventRow; isAdmin: boolean; hasRole: boolean }[] = [];
  const counts = { all: 0, open: 0, upcoming: 0, closed: 0 };
  for (const ev of evs) {
    const hasRole = await hasEventRoleLive(ctx, user, ev);
    // 測試模式的管理員：沒有活動限定的身分組也看得到
    if (!canSeeEvent(ctx, user, ev, hasRole) && !(ev.test_mode && adminOf.get(ev.id))) continue;
    all.push({ ev, isAdmin: !!adminOf.get(ev.id), hasRole });
    counts.all++;
    counts[filterOf(statusOf(ev, !!adminOf.get(ev.id)))]++;
  }
  const visible = only ? all.filter((x) => filterOf(statusOf(x.ev, x.isAdmin)) === only) : all;

  const paged = page !== undefined && page !== null;
  const pageNo = paged ? Math.max(0, Math.floor(Number(page) || 0)) : 0;
  const slice = paged ? visible.slice(pageNo * EVENT_PAGE_SIZE, pageNo * EVENT_PAGE_SIZE + EVENT_PAGE_SIZE) : visible;

  const mine = mineRes.results as { event_id: string; prize_id: string; tier: string; prize_name: string; revealed_at: number | null; time: number }[];

  // 這一頁要的管理員、主辦、獎品順序一次查完（不要每個活動各來回好幾趟）
  const shownOf = (id: string) => mine.filter((d) => d.event_id === id && (d.revealed_at !== null || d.time < ctx.now - REVEAL_HOLD_MS));
  const stmts: D1PreparedStatement[] = [];
  for (const x of slice) {
    stmts.push(adminsStmt(ctx, x.ev.id), organizerStmt(ctx, x.ev.id));
    if (shownOf(x.ev.id).length) stmts.push(ctx.db.prepare('SELECT id, sp FROM prizes WHERE event_id = ? ORDER BY sort, id').bind(x.ev.id));
  }
  // 不分頁時活動可能很多：分批送，避免單次 batch 太大
  const res: D1Result[] = [];
  for (let i = 0; i < stmts.length; i += 60) res.push(...(await ctx.db.batch(stmts.slice(i, i + 60))));
  let k = 0;

  const items = [];
  for (const x of slice) {
    const ev = x.ev;
    const status = statusOf(ev, x.isAdmin);
    const testMode = !!ev.test_mode && (x.isAdmin || owner);
    const my = mine.filter((d) => d.event_id === ev.id);
    // 還沒開的籤不顯示抽到什麼（別的分頁抽了還沒撕封條）
    const shown = shownOf(ev.id);
    const admins = mapAdmins(ctx, res[k++].results);
    const organizer = mapOrganizer(ctx, res[k++].results);
    let best = null;
    if (shown.length) {
      // 抽到過的最大獎：獎品清單越前面越大；獎品已被刪掉的排最後
      // 1 獎、2 獎、SP 賞（和 2 獎同級，排在 2 獎後面）、其他
      const ps = res[k++].results as { id: string; sp: number }[];
      const order = new Map<string, number>();
      let n = 0;
      for (const p of ps) order.set(p.id, p.sp ? 1.5 : n++);
      const rank = (d: { prize_id: string }) => order.get(d.prize_id) ?? 1e9;
      best = shown.reduce((b, d) => (rank(d) < rank(b) ? d : b));
    }
    items.push({
      id: ev.id,
      no: ev.seq,
      name: ev.name,
      description: ev.description,
      coverUrl: ev.cover_url,
      startAt: iso(ev.start_at),
      endAt: iso(ev.end_at),
      status,
      ...(testMode ? { testMode: true } : {}),
      // 擁有者：所有活動都能進（還沒開始的也能看、後台唯讀）
      // 測試模式：只有管理員能進（一般人就算顯示已結束也進不去）
      canEnter: (status !== 'upcoming' && !ev.test_mode) || x.isAdmin || owner,
      canView: x.isAdmin || owner,
      hasRole: x.hasRole,
      isAdmin: x.isAdmin,
      admins,
      organizer,
      myDraw: best ? { tier: best.tier, prizeName: best.prize_name } : null,
      myDrawCount: my.length,
      drawsLeft: Math.max(0, drawQuota(ev, user.id, my, ctx.now) - my.length),
    });
  }
  return paged ? { items, total: visible.length, page: pageNo, pageSize: EVENT_PAGE_SIZE, counts } : items;
}

/* ---------------- 開籤後才公開 ---------------- */

/** 抽到的人一直沒開籤（關掉分頁等）：抽完這麼久後自動公開 */
export const REVEAL_HOLD_MS = 3 * 60_000;


/**
 * 公開符合條件的籤（where 是程式內寫死的條件，?1 = 活動、?2 = 現在，其餘參數接在後面）。
 * 重抽的籤這時才寫公開的「重抽結果」紀錄。有公開到才 +版本號。回傳公開了幾張。
 */
export async function revealDraws(ctx: Ctx, eventId: string, where: string, params: unknown[]): Promise<number> {
  const db = ctx.db;
  const cond = `event_id = ?1 AND revealed_at IS NULL AND (${where})`;
  const res = await db.batch([
    db.prepare(
      `INSERT INTO audit_log (space_id, time, actor_id, actor_name, event_id, action, detail, public)
       SELECT space_id, ?2, discord_id, name, event_id, 'draw.redo', json_object('name', name, 'tier', tier, 'prizeName', prize_name, 'times', redo_times), 1
       FROM draws WHERE ${cond} AND redo_times > 0 ORDER BY time`,
    ).bind(eventId, ctx.now, ...params),
    db.prepare(`UPDATE draws SET revealed_at = ?2 WHERE ${cond}`).bind(eventId, ctx.now, ...params),
    db.prepare('UPDATE events SET version = version + 1 WHERE id = ? AND space_id = ? AND changes() > 0').bind(eventId, ctx.space.id),
  ]);
  return res[1].meta.changes || 0;
}

/** 超過時間還沒公開的籤：公開（看活動頁、抽獎時順便做） */
const revealExpired = (ctx: Ctx, eventId: string) => revealDraws(ctx, eventId, 'time < ?3', [ctx.now - REVEAL_HOLD_MS]);

/** 本人開籤了：公開這一張（留言、挑款式也算開過） */
export async function revealDraw(ctx: Ctx, user: SessionUser, eventId: unknown, drawId: unknown) {
  const n = await revealDraws(ctx, String(eventId || ''), 'id = ?3 AND discord_id = ?4 AND space_id = ?5', [String(drawId || ''), user.id, ctx.space.id]);
  return { revealed: n > 0 };
}

/* ---------------- 活動頁 ---------------- */

type PublicData = {
  version: number;
  prizes: Awaited<ReturnType<typeof prizeSummary>>;
  admins: Awaited<ReturnType<typeof listEventAdmins>>;
  organizer: Organizer;
  publicLog: Awaited<ReturnType<typeof publicLog>>;
  publicDraws: { time: string; name: string; tier: string; prizeName: string; message?: string; guild?: string; imageUrl?: string; imageUrls?: string[]; variantNames?: string[]; variantPending?: boolean; claim?: string }[];
  /** 全體加抽：已生效的（含排除名單，只列已開籤的），和要預告的預約 */
  bonus: PublicBonus[];
  /** 款式名字（只在伺服器端用） */
  names: Record<string, string>;
};

type PublicBonus = { n: number; tiers: string[]; at: string; live: boolean; excluded: string[]; excludedCount: number };
/** 活動頁每輪最多列幾個被排除的名字（其餘只給人數，免得資料太大） */
const BONUS_NAMES_MAX = 50;

/**
 * 活動頁顯示的全體加抽。快取依版本號，所以「生效了沒」用 live 旗標（activateBonus 會加版本號），不看現在時間。
 * 排除名單只從已公開的籤算：還沒開的籤不會被提前看出抽到什麼（開了之後版本號會變，名單就補上）。
 */
function publicBonus(ev: EventRow, rows: { discord_id: string; name: string; prize_id: string; time: number; revealed_at: number | null }[]): PublicBonus[] {
  const out: PublicBonus[] = [];
  for (const r of bonusRounds(ev)) {
    if (r.revokedAt || (!r.live && !r.announce)) continue;
    const excluded = new Map<string, string>();
    if (r.live) for (const d of rows) if (d.revealed_at !== null && d.time < r.at && r.prizeIds.includes(d.prize_id) && !excluded.has(d.discord_id)) excluded.set(d.discord_id, d.name);
    const names = [...excluded.values()];
    out.push({ n: r.n, tiers: r.tiers, at: iso(r.at), live: !!r.live, excluded: names.slice(0, BONUS_NAMES_MAX), excludedCount: names.length });
  }
  return out;
}

/**
 * 預約的全體加抽到了生效時間：標成 live 並加版本號，開著活動頁的人才會重新拿到可抽次數與公告，
 * 同時寫一筆公開紀錄（預約時沒預告的，這時才公開）。回傳有沒有改到。
 */
async function activateBatch(ctx: Ctx, ev: EventRow): Promise<boolean> {
  // 測試模式中先不標（結束測試後再標）；抽數本身照時間算，不靠這個旗標
  if (ev.test_mode) return false;
  const rounds = bonusRounds(ev);
  // 一次最多標 20 輪（久沒人開頁面累積很多輪時，下一個請求再繼續）
  const due = rounds.map((r, i) => ({ r, i })).filter(({ r }) => !r.revokedAt && !r.live && r.at <= ctx.now).slice(0, 20);
  if (!due.length) return false;
  const stmts: D1PreparedStatement[] = [];
  for (const { r, i } of due) {
    stmts.push(
      ctx.db
        .prepare(`UPDATE events SET bonus_draws = json_set(bonus_draws, '$[${i}].live', 1), version = version + 1 WHERE id = ?1 AND space_id = ?2 AND json_extract(bonus_draws, '$[${i}].id') = ?3 AND json_extract(bonus_draws, '$[${i}].live') IS NULL AND json_extract(bonus_draws, '$[${i}].revokedAt') IS NULL AND test_mode = 0`)
        .bind(ev.id, ctx.space.id, r.id),
      ctx.db
        .prepare(`INSERT INTO audit_log (space_id, time, actor_id, actor_name, event_id, action, detail, public) SELECT ?1, ?2, '', ?3, ?4, 'draws.bonusLive', ?5, 1 WHERE changes() > 0`)
        // 紀錄時間用生效時間（標記可能晚一點才發生：有人打開活動頁時）
        .bind(ctx.space.id, r.at, r.byName, ev.id, JSON.stringify({ n: r.n, tiers: r.tiers, at: iso(r.at) })),
    );
  }
  // 標記失敗不影響看頁面（抽數照時間算）：下一個請求再標
  try {
    const res = await ctx.db.batch(stmts);
    return res.some((x, k) => k % 2 === 0 && (x.meta.changes || 0) > 0);
  } catch (e) {
    console.warn('activateBonus failed:', String((e as Error)?.message || e));
    return false;
  }
}

/** 標完所有到期的輪次（一批 20 輪；超過 100 輪不可能，最多 5 批） */
export async function activateBonus(ctx: Ctx, ev: EventRow): Promise<boolean> {
  let changed = false;
  for (let k = 0; k < 5; k++) {
    if (!(await activateBatch(ctx, ev))) break;
    changed = true;
    const fresh = await ctx.db.prepare('SELECT * FROM events WHERE id = ?').bind(ev.id).first<EventRow>();
    if (!fresh) break;
    ev = fresh;
  }
  return changed;
}

function cacheKey(ctx: Ctx, eventId: string, version: number) {
  // 合成的 GET 網址當快取鍵；只在這個 Worker 內使用，不會真的對外請求
  return new Request(`https://${ctx.space.host}/__cache/ev5/${eventId}/v${version}`);
}

/**
 * 活動頁裡「每個人都一樣」的部分，依「活動＋版本號」快取；版本號一變，大家自然拿到新的。
 * 快取沒有時一趟 batch 讀完（同一個快照），用讀到的版本號當快取鍵。
 */
export async function eventPublicData(ctx: Ctx, ev: EventRow): Promise<PublicData> {
  if (ctx.cache) {
    const hit = await ctx.cache.match(cacheKey(ctx, ev.id, ev.version));
    if (hit) return (await hit.json()) as PublicData;
  }
  const [verRes, drawsRes, prizesRes, adminsRes, orgRes, ...logRes] = await ctx.db.batch([
    ctx.db.prepare('SELECT version, bonus_draws FROM events WHERE id = ? AND space_id = ?').bind(ev.id, ctx.space.id),
    ctx.db.prepare('SELECT time, discord_id, name, tier, prize_name, prize_id, message, guild_tag, variant_id, variant_img, revealed_at, claim FROM draws WHERE event_id = ? ORDER BY time DESC, id DESC').bind(ev.id),
    // 已抽／待挑張數直接從上面讀到的抽籤紀錄算（不用每個獎品再 COUNT 一次 draws）
    ctx.db.prepare('SELECT * FROM prizes WHERE event_id = ? ORDER BY sp, sort, id').bind(ev.id),
    adminsStmt(ctx, ev.id),
    organizerStmt(ctx, ev.id),
    ...publicLogStmts(ctx, ev.id, 0),
  ]);
  const version = (verRes.results[0] as { version: number } | undefined)?.version ?? ev.version;
  const names = variantNames(prizesRes.results as PrizeRow[]);
  type Row = { time: number; discord_id: string; name: string; tier: string; prize_name: string; prize_id: string; message: string; guild_tag: string; variant_id: string; variant_img: string; revealed_at: number | null; claim: string };
  const rows = drawsRes.results as Row[];
  const drawn = new Map<string, number>();
  const pending = new Map<string, number>();
  for (const d of rows) {
    drawn.set(d.prize_id, (drawn.get(d.prize_id) || 0) + 1);
    if (d.variant_id === '?') pending.set(d.prize_id, (pending.get(d.prize_id) || 0) + 1);
  }
  const prizeRows = (prizesRes.results as PrizeRow[]).map((p) => ({ ...p, drawn: drawn.get(p.id) || 0, pending: pending.get(p.id) || 0 }));
  const shown = rows.filter((d) => d.revealed_at !== null);
  const publicDraws = shown.map((d) => {
    const pd: PublicData['publicDraws'][number] = { time: iso(d.time), name: d.name, tier: d.tier, prizeName: d.prize_name };
    if (d.message) pd.message = d.message;
    if (d.guild_tag) pd.guild = d.guild_tag;
    const imgs = drawVariantImgs(d);
    if (imgs.length) {
      // 抽到的款式
      pd.imageUrl = imgs[0];
      pd.imageUrls = imgs;
      pd.variantNames = drawVariantIds(d).map((id) => names[id] || '');
    }
    // 自己挑款式、開了籤還沒挑（先留言就離開）：前端不要拿獎項封面頂替，免得像是拿到封面那款
    if (d.variant_id === VARIANT_PENDING) pd.variantPending = true;
    // 領獎狀態（已寄出／已領）
    if (d.claim) pd.claim = d.claim;
    return pd;
  });
  const data: PublicData = {
    version,
    names,
    // 剩餘張數即時扣（抽到還沒開也算抽走了）；中獎牆等開籤才公開
    prizes: mapPrizes(prizeRows, rows),
    admins: mapAdmins(ctx, adminsRes.results),
    organizer: mapOrganizer(ctx, orgRes.results),
    publicLog: mapPublicLog(logRes, 0),
    publicDraws,
    // 和版本號同一個快照的加抽設定（呼叫端的 ev 可能比較舊）
    bonus: publicBonus({ ...ev, bonus_draws: (verRes.results[0] as { bonus_draws?: string } | undefined)?.bonus_draws ?? ev.bonus_draws }, rows),
  };
  if (ctx.cache) {
    const put = ctx.cache.put(cacheKey(ctx, ev.id, version), new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' } }));
    if (ctx.waitUntil) ctx.waitUntil(put);
    else await put;
  }
  return data;
}

/** 活動、我的權限、我的籤：一趟讀完 */
async function loadForUser(ctx: Ctx, user: SessionUser, eventId: unknown) {
  const id = String(eventId || '');
  if (!id) throw err('NOT_FOUND', '找不到這個活動');
  const [evRes, admRes, myRes, heldRes] = await ctx.db.batch([
    ctx.db.prepare('SELECT * FROM events WHERE id = ? AND space_id = ?').bind(id, ctx.space.id),
    ctx.db.prepare(`SELECT can_prize, can_access, temp_until FROM event_admins WHERE event_id = ?1 AND discord_id = ?2 AND ${ACTIVE_ADMIN(3)}`).bind(id, user.id, ctx.now),
    ctx.db.prepare('SELECT * FROM draws WHERE event_id = ? AND discord_id = ? ORDER BY time DESC, id DESC').bind(id, user.id),
    // 有沒有超過時間還沒公開的籤（走 draws_held 部分索引，平常 0 列）
    ctx.db.prepare('SELECT 1 FROM draws WHERE event_id = ? AND revealed_at IS NULL AND time < ? LIMIT 1').bind(id, ctx.now - REVEAL_HOLD_MS),
  ]);
  const ev = evRes.results[0] as EventRow | undefined;
  if (!ev) throw err('NOT_FOUND', '找不到這個活動');
  return { ev, perms: makePerms(ctx, user, admRes.results[0] as AdminPermRow), mine: myRes.results as DrawRow[], heldExpired: heldRes.results.length > 0 };
}

/** 進入活動頁的權限檢查。這裡不主動問 Discord，除非手上的身分組不符合 */
export async function enterEvent(ctx: Ctx, user: SessionUser, eventId: unknown) {
  const { ev, perms, mine, heldExpired } = await loadForUser(ctx, user, eventId);
  // 測試模式：管理員以外當作尚未開始（下面就擋掉），所以測試抽的籤、即時推送都只有管理員看得到
  const status = eventStatusFor(ev, ctx.now, perms.view);
  const hasRole = await hasEventRoleLive(ctx, user, ev);
  if (!canSeeEvent(ctx, user, ev, hasRole) && !(ev.test_mode && perms.view)) throw err('FORBIDDEN', '你沒有參加這個活動的資格');
  // 尚未開始：管理員以外不能進入。已結束／已關閉：可唯讀查看結果與公開紀錄
  if (!perms.view && (status === 'upcoming' || ev.test_mode)) throw err('EVENT_CLOSED', statusMessage(status));
  // 測試模式的管理員：不檢查身分組（舉辦者、管理員可能沒有活動限定的身分組）
  const testStaff = !!ev.test_mode && perms.view;
  return { ev, perms, status, hasRole: hasRole || testStaff, testStaff, mine, heldExpired };
}

export async function getEvent(ctx: Ctx, user: SessionUser, eventId: unknown, knownVersion?: unknown) {
  const entered = await enterEvent(ctx, user, eventId);
  const { perms, status, hasRole, testStaff } = entered;
  let { ev, mine } = entered;
  // 有人抽了沒開籤、超過時間：現在公開，並推給開著活動頁的人。
  // 版本號重讀（同時有別人公開或抽獎時，手上的版本號可能已經舊了）
  if (entered.heldExpired) {
    const cut = ctx.now - REVEAL_HOLD_MS;
    if ((await revealExpired(ctx, ev.id)) > 0) pushEvent(ctx, ev.id, false);
    const v = await ctx.db.prepare('SELECT version FROM events WHERE id = ?').bind(ev.id).first<{ version: number }>();
    ev = { ...ev, version: v?.version ?? ev.version };
    mine = mine.map((d) => (d.revealed_at === null && d.time < cut ? { ...d, revealed_at: ctx.now } : d));
  }
  // 預約的全體加抽到時間了：標成生效、加版本號，推給開著活動頁的人
  if (await activateBonus(ctx, ev)) {
    // 每個人的抽數都變了：叫開著頁面的人整個重讀（公開資料推送不含個人抽數）
    pushEvent(ctx, ev.id, true);
    ev = (await ctx.db.prepare('SELECT * FROM events WHERE id = ?').bind(ev.id).first<EventRow>()) || ev;
  }
  const pollMs = status === 'open' || status === 'upcoming' ? POLL_OPEN_MS : POLL_IDLE_MS;
  if (knownVersion !== undefined && knownVersion !== null && Number(knownVersion) === ev.version) {
    return { unchanged: true, version: ev.version, pollMs };
  }
  const pub = await eventPublicData(ctx, ev);
  const myDraws = mine.map((d) => serializeDraw(d, pub.names || {}));
  // 還沒挑款式的籤：自己挑的附上可以挑的款式（只給本人）；隨機給的（上次隨機失敗）現在補給
  if (myDraws.some((d) => d.variantPending)) {
    const rows = (await ctx.db.prepare('SELECT * FROM prizes WHERE event_id = ?').bind(ev.id).all<PrizeRow>()).results;
    for (let i = 0; i < myDraws.length; i++) {
      const d = myDraws[i];
      if (!d.variantPending) continue;
      const p = rows.find((x) => x.id === d.prizeId);
      if (p && !p.choose) {
        const row = await settleRandom(ctx, mine[i]);
        if (row !== mine[i]) myDraws[i] = serializeDraw(row, pub.names || {});
      } else attachChoices(d, p);
    }
  }
  const quota = drawQuota(ev, user.id, mine, ctx.now);
  const drawsLeft = Math.max(0, quota - myDraws.length);
  // 祝賀特效：自己拿到、還沒用完的全體加抽（加抽算最後用）。只給自己，名字是發放的管理員
  const mineRounds = activeRounds(ev, ctx.now).filter((r) => !bonusExcludes(r, mine));
  const got = mineRounds.reduce((n, r) => n + (Math.floor(Number(r.n)) || 0), 0);
  // 最新生效的那一輪（照生效時間，不照建立順序）
  const last = [...mineRounds].sort((a, b) => a.at - b.at)[mineRounds.length - 1];
  // 自訂祝賀訊息：有設定才帶（只用預設就不帶，省流量）
  const msgs = last ? parseGiftMsgs(ev.gift_msgs) : null;
  const bonusGift =
    last && Math.min(got, drawsLeft) > 0
      ? { id: last.id, at: last.at, n: last.n, by: last.byName, left: Math.min(got, drawsLeft), ...(msgs && (msgs.lines.length || msgs.off.length) ? { msgs } : {}) }
      : null;
  return {
    version: pub.version,
    bonusGift,
    pollMs,
    event: { ...publicEvent(ev, status), ...(testStaff ? { testMode: true } : {}) },
    prizes: pub.prizes,
    admins: pub.admins,
    organizer: pub.organizer ?? null,
    myDraw: myDraws[0] || null,
    myDraws,
    drawQuota: quota,
    drawsLeft,
    canDraw: status === 'open' && hasRole && drawsLeft > 0,
    hasRole,
    requiredRoles: hasRole ? [] : parseRoles(ev.allowed_roles).map((r) => r.label),
    // view：擁有者唯讀時也是 true（活動頁顯示「管理後台」按鈕）
    perms: { prize: perms.prize, access: perms.access, view: perms.view },
    publicLog: pub.publicLog,
    publicDraws: pub.publicDraws,
    bonus: pub.bonus,
  };
}

export async function getPublicLogPage(ctx: Ctx, user: SessionUser, eventId: unknown, offset: unknown) {
  const { ev } = await enterEvent(ctx, user, eventId);
  if (await activateBonus(ctx, ev)) pushEvent(ctx, ev.id, true);
  return publicLog(ctx, ev.id, Math.max(0, Math.floor(Number(offset) || 0)));
}

/* ---------------- 抽獎 ---------------- */

const DRAW_BY_REQ = 'SELECT * FROM draws WHERE event_id = ? AND discord_id = ? AND req_id = ?';
/** 這個人的抽獎紀錄（算已抽幾次、全體加抽有沒有被排除） */
const MINE_ROWS = 'SELECT prize_id, time FROM draws WHERE event_id = ? AND discord_id = ?';

function drawResult(ctx: Ctx, row: DrawRow, ev: EventRow, prizeRows: unknown[], variantRows: unknown[], mine: MineDraw[]) {
  const prizes = mapPrizes(prizeRows, variantRows);
  const raw = (prizeRows as PrizeRow[]).find((x) => x.id === row.prize_id);
  const p = prizes.find((x) => x.id === row.prize_id);
  const draw = serializeDraw(row, variantNames(prizeRows as PrizeRow[]));
  if (draw.variantPending) attachChoices(draw, raw);
  return { draw, imageUrl: draw.imageUrl || (p ? p.imageUrl : ''), drawsLeft: Math.max(0, drawQuota(ev, row.discord_id, mine, ctx.now) - mine.length), prizes };
}

/** 已經抽過的那一次（同一個 reqId 重送）：一趟讀完回傳需要的資料。隨機款式還沒給（上次中途失敗）就補給 */
async function replayResult(ctx: Ctx, rowIn: DrawRow, ev: EventRow, isReplay = false) {
  const row = await settleRandom(ctx, rowIn);
  const [pr, vr, mr] = await ctx.db.batch([prizeSummaryStmt(ctx, ev.id), variantDrawsStmt(ctx, ev.id), ctx.db.prepare(MINE_ROWS).bind(ev.id, row.discord_id)]);
  const res = drawResult(ctx, row, ev, pr.results, vr.results, mr.results as MineDraw[]);
  if (isReplay && row === rowIn) UNCHANGED.add(res);
  return res;
}

/** 這次操作其實什麼都沒改（例如重送）：不用通知開著活動頁的人 */
export const UNCHANGED = new WeakSet<object>();

/** 剛抽到、款式還沒定，而且獎項不是「自己挑」→ 隨機給。失敗就先留著（之後會自動隨機給） */
async function settleRandom(ctx: Ctx, row: DrawRow): Promise<DrawRow> {
  if (row.variant_id !== VARIANT_PENDING) return row;
  const prize = await ctx.db.prepare('SELECT choose, variants FROM prizes WHERE id = ? AND event_id = ?').bind(row.prize_id, row.event_id).first<{ choose: number; variants: string }>();
  if (!prize || (prize.choose && parseVariants(prize.variants).length)) return row;
  try {
    return await resolvePending(ctx, row.event_id, row.id, null, { id: row.discord_id, name: row.name });
  } catch (e) {
    if ((e as ApiError).code === 'ALREADY_SET') return (await ctx.db.prepare('SELECT * FROM draws WHERE id = ?').bind(row.id).first<DrawRow>()) || row;
    console.warn('settleRandom failed:', (e as Error).message);
    return row;
  }
}

function noDrawsLeft(quota: number) {
  return err('ALREADY_DRAWN', quota <= 1 ? '你已經抽過這個活動了' : '你的抽獎次數已經用完了');
}

/* 這個人在這個活動可抽幾次（SQL 版，與 drawQuota 相同規則；?1 = 活動、?2 = 使用者） */
// 全體加抽：已生效（at <= ?6 現在）、沒撤回、這個人在生效前沒抽中指定獎項的輪次
const QUOTA_SQL = `MAX(0, e.draws_per_user + COALESCE(CAST(json_extract(e.extra_draws, '$."' || ?2 || '".n') AS INTEGER), 0)
  + COALESCE((SELECT SUM(CAST(json_extract(b.value, '$.n') AS INTEGER)) FROM json_each(e.bonus_draws) b
      WHERE json_extract(b.value, '$.revokedAt') IS NULL AND json_extract(b.value, '$.at') <= ?6
        AND NOT EXISTS (SELECT 1 FROM draws xd WHERE xd.event_id = ?1 AND xd.discord_id = ?2 AND +xd.time < json_extract(b.value, '$.at')
          AND xd.prize_id IN (SELECT value FROM json_each(json_extract(b.value, '$.prizeIds'))))), 0))`;

/**
 * 抽一張。reqId：前端每按一次抽獎產生一個編號，自動重送時沿用同一個；同一個編號只會抽一次。
 * 挑選與扣庫存在同一個 SQL 敘述裡完成，整個抽獎是一個 batch（單一交易）。
 * 資料庫來回：登入 1 + 檢查 1 + 抽獎（含讀回結果）1。
 */
export async function drawEvent(ctx: Ctx, user: SessionUser, eventId: unknown, reqIdIn: unknown) {
  const reqId = String(reqIdIn || '');
  if (!REQ_ID_RE.test(reqId)) throw err('BAD_REQUEST', '請重新整理頁面後再抽');
  const id = String(eventId || '');
  if (!id) throw err('NOT_FOUND', '找不到這個活動');
  const db = ctx.db;
  const sp = ctx.space.id;

  // 檢查用的資料一趟讀完：活動、同一個 reqId 是否已抽、已抽幾次、被刪過幾次（重抽紀錄用）、超過時間還沒挑款式的籤
  const [evRes, replayRes, usedRes, delRes, expiredRes, heldRes, admRes] = await db.batch([
    db.prepare('SELECT * FROM events WHERE id = ? AND space_id = ?').bind(id, sp),
    db.prepare(DRAW_BY_REQ).bind(id, user.id, reqId),
    db.prepare(MINE_ROWS).bind(id, user.id),
    db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE space_id = ? AND event_id = ? AND action = 'draw.delete' AND json_extract(detail, '$.draw.discordId') = ?").bind(sp, id, user.id),
    db.prepare("SELECT * FROM draws WHERE event_id = ? AND variant_id = '?' AND time < ? LIMIT 5").bind(id, ctx.now - CHOOSE_WINDOW_MIN * 60000),
    // 還沒公開、該公開了的籤：自己之前抽的（要再抽了，一定看過了）或超過時間的
    db.prepare('SELECT 1 FROM draws WHERE event_id = ? AND revealed_at IS NULL AND (discord_id = ? OR time < ?) LIMIT 1').bind(id, user.id, ctx.now - REVEAL_HOLD_MS),
    // 測試模式要知道是不是管理員
    db.prepare(`SELECT can_prize, can_access, temp_until FROM event_admins WHERE event_id = ?1 AND discord_id = ?2 AND ${ACTIVE_ADMIN(3)}`).bind(id, user.id, ctx.now),
  ]);
  const ev = evRes.results[0] as EventRow | undefined;
  if (!ev) throw err('NOT_FOUND', '找不到這個活動');
  const replay = replayRes.results[0] as DrawRow | undefined;
  if (replay) return replayResult(ctx, replay, ev, true);

  const staff = makePerms(ctx, user, admRes.results[0] as AdminPermRow).view;
  const testing = !!ev.test_mode && staff;
  const status = eventStatusFor(ev, ctx.now, staff);
  if (status !== 'open') throw err('EVENT_CLOSED', statusMessage(status));
  // 抽獎：嚴格向 Discord 確認（不用畫面顯示用的背景更新）。測試模式的管理員不檢查身分組
  if (!testing && !(await hasEventRoleLive(ctx, user, ev, 'draw'))) throw err('FORBIDDEN', '你沒有參加這個活動的資格');
  // 全體加抽的生效標記不在這裡做（抽數照時間算；標記與公開紀錄由打開活動頁／公開紀錄的請求處理，不跟抽獎搶寫入）
  const mineBefore = usedRes.results as MineDraw[];
  const used = mineBefore.length;
  const quotaBefore = drawQuota(ev, user.id, mineBefore, ctx.now);
  if (used >= quotaBefore) throw noDrawsLeft(quotaBefore);
  // 抽太快（同一個 reqId 重送在上面就回放了，不算次數）
  await rateLimit(ctx, 'draw', user.id);

  // 身分組：10 分鐘內確認過就直接用；Discord 限流時最多沿用 20 分鐘
  const roles = testing ? user.roles : await liveRoles(ctx, user, 'draw');
  if (!testing && !hasEventRole(roles, ev)) throw err('FORBIDDEN', '你目前沒有參加這個活動所需的身分組');
  const deletes = (delRes.results[0] as { n: number }).n;
  // 抽到的人離開後沒回來挑的籤：隨機給（湊不齊就留著給管理員處理）
  for (const d of expiredRes.results as DrawRow[]) {
    await resolvePending(ctx, d.event_id, d.id, null, { id: d.discord_id, name: d.name }).catch(() => {});
  }
  if (heldRes.results.length) {
    const n = await revealDraws(ctx, id, 'discord_id = ?3 OR time < ?4', [user.id, ctx.now - REVEAL_HOLD_MS]).catch(() => 0);
    if (n) pushEvent(ctx, id, false);
  }

  const drawId = uuid();
  const r = random52();
  const stmts = [
    // 1. 依剩餘張數加權挑一個獎品並扣 1；活動未開放／抽數用完／reqId 用過 → 0 列
    db.prepare(
      `UPDATE prizes SET remaining = remaining - 1, last_draw_id = ?3
       WHERE id = (
         SELECT id FROM (SELECT id, SUM(remaining) OVER (ORDER BY sort, id) AS cum FROM prizes WHERE event_id = ?1 AND remaining > 0)
         WHERE cum > (?4 % (SELECT SUM(remaining) FROM prizes WHERE event_id = ?1 AND remaining > 0))
         ORDER BY cum LIMIT 1
       )
       AND event_id = ?1 AND remaining > 0
       AND EXISTS (
         SELECT 1 FROM events e WHERE e.id = ?1 AND e.space_id = ?5 AND ?6 < e.end_at
           -- 正式：沒手動關閉、已到開始時間；測試模式：只有管理員（?8 = 1）
           AND (CASE WHEN e.test_mode = 1 THEN ?8 = 1 ELSE e.closed = 0 AND e.start_at <= ?6 END)
           AND (SELECT COUNT(*) FROM draws d WHERE d.event_id = ?1 AND d.discord_id = ?2) < ${QUOTA_SQL}
       )
       AND NOT EXISTS (SELECT 1 FROM draws WHERE event_id = ?1 AND discord_id = ?2 AND req_id = ?7)`,
    ).bind(ev.id, user.id, drawId, r, sp, ctx.now, reqId, staff ? 1 : 0),
    // 2. 依第 1 句的標記寫入抽獎紀錄；第 1 句沒扣到就什麼都不寫
    db.prepare(
      `INSERT INTO draws (id, space_id, event_id, time, discord_id, name, prize_id, tier, prize_name, req_id, variant_id, guild_tag, revealed_at, redo_times)
       SELECT ?3, ?5, event_id, ?6, ?2, ?8, id, tier, name, ?7,
         -- 有款式：先標成待定，下一步再給（自己挑的等本人挑）
         CASE WHEN json_array_length(variants) > 0 THEN '?' ELSE '' END,
         -- 公會標示：自己選的（仍有該身分組才算），否則預設
         COALESCE((SELECT u.guild_pref FROM users u WHERE u.space_id = ?5 AND u.discord_id = ?2 AND u.guild_pref IN (SELECT value FROM json_each(?10))), ?9),
         -- 本人開籤後才公開
         NULL,
         -- 重抽：這一抽用的是「被刪掉的紀錄退回來的次數」（已抽 + 被刪 ≥ 可抽次數）；公開時才寫「重抽結果」
         -- 測試模式抽的不算重抽（否則開籤時會寫公開的「重抽結果」，測試結束清掉籤也留在公開紀錄）
         -- 被刪幾次就最多標幾張重抽（之後因加抽多出來的抽數不算重抽）
         CASE WHEN ?11 > 0 AND (SELECT test_mode FROM events WHERE id = ?1) = 0 AND (SELECT COUNT(*) FROM draws x WHERE x.event_id = ?1 AND x.discord_id = ?2) + ?11 >= (SELECT ${QUOTA_SQL} FROM events e WHERE e.id = ?1)
           AND (SELECT COUNT(*) FROM draws x WHERE x.event_id = ?1 AND x.discord_id = ?2 AND x.redo_times > 0) < ?11 THEN ?11 ELSE 0 END
       FROM prizes WHERE event_id = ?1 AND last_draw_id = ?3`,
    ).bind(ev.id, user.id, drawId, null, sp, ctx.now, reqId, user.name, guildTagOf(ctx, roles), JSON.stringify(guildAllowed(ctx, roles)), deletes),
    // 3. 紀錄（只有真的抽到才寫）
    db.prepare(
      `INSERT INTO audit_log (space_id, time, actor_id, actor_name, event_id, action, detail, public)
       SELECT ?5, ?6, ?2, ?8, ?1, 'draw', json_object(
         'drawId', d.id, 'prizeId', d.prize_id, 'tier', d.tier, 'prizeName', d.prize_name,
         'poolBefore', (SELECT SUM(remaining) FROM prizes WHERE event_id = ?1) + 1,
         'nth', (SELECT COUNT(*) FROM draws x WHERE x.event_id = ?1 AND x.discord_id = ?2),
         'quota', (SELECT ${QUOTA_SQL} FROM events e WHERE e.id = ?1)), 0
       FROM draws d WHERE d.id = ?3`,
    ).bind(ev.id, user.id, drawId, null, sp, ctx.now, null, user.name),
    // 4. 版本號 +1（只有真的抽到才加）
    db.prepare('UPDATE events SET version = version + 1 WHERE id = ?1 AND space_id = ?2 AND EXISTS (SELECT 1 FROM draws WHERE id = ?3)').bind(ev.id, sp, drawId),
    // 5～10. 同一趟讀回結果（同一個交易內，看得到上面寫入的內容）
    db.prepare('SELECT * FROM draws WHERE id = ?').bind(drawId),
    db.prepare(DRAW_BY_REQ).bind(ev.id, user.id, reqId),
    db.prepare('SELECT * FROM events WHERE id = ?').bind(ev.id),
    db.prepare(MINE_ROWS).bind(ev.id, user.id),
    prizeSummaryStmt(ctx, ev.id),
    variantDrawsStmt(ctx, ev.id),
  ];
  let res: D1Result[];
  try {
    res = await db.batch(stmts);
  } catch (e) {
    // 同一個 reqId 同時送兩次、撞到 UNIQUE 整批回滾 → 回放先成功的那一次
    const dup = await db.prepare(DRAW_BY_REQ).bind(ev.id, user.id, reqId).first<DrawRow>();
    if (dup) return replayResult(ctx, dup, ev, true);
    throw e;
  }
  const mineNow = res[4].results[0] as DrawRow | undefined;
  const dup = res[5].results[0] as DrawRow | undefined;
  const fresh = (res[6].results[0] as EventRow | undefined) || ev;
  const mineNow2 = res[7].results as MineDraw[];
  const usedNow = mineNow2.length;
  const prizeRows = res[8].results;
  const got = mineNow || dup;
  if (got) {
    // 有款式（不是自己挑）：再給款式，給完重讀獎品數量
    if (got.variant_id === VARIANT_PENDING) return replayResult(ctx, got, fresh);
    return drawResult(ctx, got, fresh, prizeRows, res[9].results, mineNow2);
  }

  // 沒抽到：判斷原因（用同一個 now、同一個快照）
  const st = eventStatusFor(fresh, ctx.now, staff);
  if (st !== 'open') throw err('EVENT_CLOSED', statusMessage(st));
  const quotaNow = drawQuota(fresh, user.id, mineNow2, ctx.now);
  if (usedNow >= quotaNow) throw noDrawsLeft(quotaNow);
  if (mapPrizes(prizeRows).every((p) => p.remaining <= 0)) throw err('SOLD_OUT', '獎品已全部抽完');
  throw err('BUSY', '抽獎人數眾多，請再試一次', 'conflict');
}

/* ---------------- 款式：當場挑、隨機給 ---------------- */

/** 抽到「自己挑款式」後要當場挑：超過這個時間還沒挑就隨機給 */
export const CHOOSE_WINDOW_MIN = 10;

/**
 * 把一張待定款式的籤定下款式（ids = null 時隨機）。款式數量在這時才扣（獎項剩餘張數抽的時候已經扣過，
 * 一張待定的籤定下來，湊得出的張數和待定張數各少 1，剩餘張數不變）。
 * 用樂觀鎖：款式 JSON 沒被別人改過、這張籤仍是待定才寫入；衝突就重讀再試。
 * 已經有款式 → ALREADY_SET。
 */
export async function resolvePending(ctx: Ctx, eventId: string, drawId: string, variantIds: string[] | null, actor: Actor): Promise<DrawRow> {
  const db = ctx.db;
  for (let attempt = 0; attempt < 8; attempt++) {
    const [dRes, pRes] = await db.batch([
      db.prepare('SELECT * FROM draws WHERE id = ? AND event_id = ?').bind(drawId, eventId),
      db.prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM draws d WHERE d.event_id = p.event_id AND d.prize_id = p.id AND d.variant_id = '?') AS pending
         FROM prizes p WHERE p.event_id = ?1 AND p.id = (SELECT prize_id FROM draws WHERE id = ?2)`,
      ).bind(eventId, drawId),
    ]);
    const row = dRes.results[0] as DrawRow | undefined;
    if (!row) throw err('NOT_FOUND', '找不到這張籤');
    if (row.variant_id !== VARIANT_PENDING) throw err('ALREADY_SET', '這張籤已經有款式了');
    const prize = pRes.results[0] as (PrizeRow & { pending: number }) | undefined;
    if (!prize) throw err('NOT_FOUND', '找不到這個獎品');
    const variants = parseVariants(prize.variants);
    // 隨機給的獎：不管傳什麼都隨機（隨機那一步失敗、籤還待定時，不能趁機自己挑）
    if (!prize.choose) variantIds = null;
    const n = perDraw(prize);
    const distinct = isDistinct(prize, variants);
    const owed = Math.max(0, prize.remaining) + prize.pending - 1; // 這張之外還要留的籤
    let picked: typeof variants;
    if (variantIds === null) {
      const idx = pickVariants(variants, n, distinct, owed);
      if (!idx) throw err('BUSY', '獎品資料不一致，請管理員重新儲存這個獎項', 'data');
      picked = idx.map((i) => variants[i]);
    } else {
      const ids = variantIds.map((x) => String(x || ''));
      if (ids.length !== n) throw err('BAD_REQUEST', '請挑 ' + n + ' 個');
      if (distinct && new Set(ids).size !== ids.length) throw err('BAD_REQUEST', '這個獎項每個都要不同款');
      picked = ids.map((id) => {
        const v = variants.find((x) => x.id === id);
        if (!v) throw err('NOT_FOUND', '找不到這個款式，請重新整理');
        return v;
      });
      const need: Record<string, number> = {};
      for (const v of picked) need[v.id] = (need[v.id] || 0) + 1;
      const out = [...new Set(picked.filter((v) => need[v.id] > v.remaining))];
      if (out.length) {
        // 講出是哪一款（沒名字就用第幾款），前端會重讀款式清單
        const label = (v: (typeof variants)[number]) => `「${v.name || `第 ${variants.indexOf(v) + 1} 款`}」`;
        const gone = out.filter((v) => v.remaining <= 0);
        throw err('VARIANT_GONE', gone.length === out.length ? `${out.map(label).join('、')}已經被挑完了，請重新挑` : `${out.map(label).join('、')}剩下的數量不夠，請重新挑`);
      }
    }
    const after = variants.map((v) => ({ ...v }));
    for (const v of picked) after.find((x) => x.id === v.id)!.remaining -= 1;
    if (variantIds !== null && variantCapacity(after, n, distinct) < owed) throw err('BAD_REQUEST', '這樣挑會讓後面的人湊不齊，請換一個組合');
    const vid = picked.map((v) => v.id).join(',');
    const vimg = picked.map((v) => v.imageUrl).join(' ');
    // 自己挑的獎記「挑選款式」，一般隨機款式記「給款式」
    const action = prize.choose ? 'draw.choose' : 'draw.variant';
    const detail: Record<string, unknown> = { drawId: row.id, tier: row.tier, prizeName: row.prize_name, variantId: vid, variantImg: vimg };
    if (prize.choose) detail.random = variantIds === null;
    const res = await db.batch([
      db.prepare(
        `UPDATE prizes SET variants = ?1 WHERE id = ?2 AND event_id = ?3 AND variants = ?4
         AND EXISTS (SELECT 1 FROM draws WHERE id = ?5 AND variant_id = '?')`,
      ).bind(JSON.stringify(after), prize.id, eventId, prize.variants, row.id),
      db.prepare("UPDATE draws SET variant_id = ?, variant_img = ? WHERE id = ? AND variant_id = '?' AND changes() > 0").bind(vid, vimg, row.id),
      logStmtIf(ctx, actor, eventId, action, detail, 'changes() > 0', []),
      db.prepare('UPDATE events SET version = version + 1 WHERE id = ? AND space_id = ? AND EXISTS (SELECT 1 FROM draws WHERE id = ? AND variant_id = ?)').bind(eventId, ctx.space.id, row.id, vid),
    ]);
    if (res[1].meta.changes) return { ...row, variant_id: vid, variant_img: vimg };
    // 款式剛被別人改過（同時有人抽到同一個獎）：重讀再試
  }
  throw err('BUSY', '抽獎人數眾多，請再試一次', 'conflict');
}

/**
 * 本人當場挑款式：一張籤給幾個就挑幾個，每張籤一次。
 * variantIds = 'random'：不挑了，隨機給。超過時間才送來的也改成隨機（回傳 auto: true）。
 */
export async function chooseVariant(ctx: Ctx, user: SessionUser, eventId: unknown, drawId: unknown, variantIds: unknown) {
  const evId = String(eventId || '');
  const row = await ctx.db.prepare('SELECT * FROM draws WHERE id = ? AND event_id = ? AND space_id = ?').bind(String(drawId || ''), evId, ctx.space.id).first<DrawRow>();
  if (!row || row.discord_id !== user.id) throw err('NOT_FOUND', '找不到這張籤');
  // 要隨機、但已經給過（例如重讀活動時補給了）：直接回目前的籤
  const already = row.variant_id !== VARIANT_PENDING;
  if (already && variantIds !== 'random') throw err('BAD_REQUEST', '這張籤已經有款式了');
  const expired = ctx.now - row.time > CHOOSE_WINDOW_MIN * 60000;
  const random = variantIds === 'random' || expired;
  let ids: string[] | null = null;
  if (!random) {
    if (Array.isArray(variantIds)) ids = (variantIds as unknown[]).slice(0, 20).map(String);
    else if (typeof variantIds === 'string') ids = [variantIds];
    else throw err('BAD_REQUEST', '請挑款式');
  }
  let updated: DrawRow = row;
  if (!already) {
    try {
      updated = await resolvePending(ctx, evId, row.id, ids, user);
    } catch (e) {
      if ((e as ApiError).code === 'ALREADY_SET') throw err('BAD_REQUEST', '這張籤已經有款式了');
      throw e;
    }
  }
  // 挑款式一定是開過籤了
  if (row.revealed_at === null) await revealDraw(ctx, user, evId, row.id);
  const [pr, vr] = await ctx.db.batch([prizeSummaryStmt(ctx, evId), variantDrawsStmt(ctx, evId)]);
  return { draw: serializeDraw({ ...updated, revealed_at: ctx.now }, variantNames(pr.results as PrizeRow[])), prizes: mapPrizes(pr.results, vr.results), auto: random && variantIds !== 'random' };
}

/* ---------------- 抽完留言（特效廣播） ---------------- */

/* 排版規則與前端 lib/bcastText.ts 相同：中文、全形 5 單位，半形 3 單位，一行 40 單位，最多 3 行 */
export const BCAST_WIDE_UNITS = 5;
export const BCAST_NARROW_UNITS = 3;
export const BCAST_LINE_UNITS = 40;
export const BCAST_MSG_LINES = 3;

export function normalizeBroadcast(text: string) {
  return String(text)
    // 控制字元、零寬空白、雙向文字控制（避免偽裝）；保留 ZWJ（組合 emoji 要用）
    .replace(/[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[^\S\n]+/g, ' ').trim())
    .filter((l) => l)
    .join('\n');
}

/* 一個字＝使用者看到的一個字（grapheme）：❤️、👨‍👩‍👧、🇹🇼 算一個字；字裡有任一碼位 > 0xff 就是寬字 */
const SEG = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function bcastUnits(ch: string) {
  for (const c of ch) if (c.codePointAt(0)! > 0xff) return BCAST_WIDE_UNITS;
  return BCAST_NARROW_UNITS;
}

export function wrapBroadcast(text: string) {
  const out: string[] = [];
  for (const para of normalizeBroadcast(text).split('\n')) {
    let line = '';
    let w = 0;
    for (const { segment: ch } of SEG.segment(para)) {
      const u = bcastUnits(ch);
      if (w + u > BCAST_LINE_UNITS) {
        out.push(line.replace(/\s+$/, ''));
        line = ch === ' ' ? '' : ch;
        w = ch === ' ' ? 0 : u;
      } else {
        line += ch;
        w += u;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

export async function postDrawMessage(ctx: Ctx, user: SessionUser, eventId: unknown, drawId: unknown, text: unknown) {
  const msg = normalizeBroadcast(String(text == null ? '' : text).slice(0, 200));
  if (!msg) throw err('BAD_REQUEST', '請輸入留言');
  if (wrapBroadcast(msg).length > BCAST_MSG_LINES) throw err('BAD_REQUEST', '留言最多三行（一行 8 個中文字或 13 個英數字）');
  const row = await ctx.db.prepare('SELECT * FROM draws WHERE id = ? AND event_id = ? AND space_id = ?').bind(String(drawId || ''), String(eventId || ''), ctx.space.id).first<DrawRow>();
  if (!row || row.discord_id !== user.id) throw err('NOT_FOUND', '找不到這張籤');
  if (row.message) throw err('BAD_REQUEST', '這張籤已經留過言了');
  if (!(ctx.now - row.time <= MESSAGE_WINDOW_MIN * 60000)) throw err('BAD_REQUEST', '留言時間已過，只有抽完當下可以留言');
  const res = await ctx.db.batch([
    ctx.db.prepare("UPDATE draws SET message = ?, message_at = ? WHERE id = ? AND message = ''").bind(msg, ctx.now, row.id),
    logStmtIf(ctx, user, row.event_id, 'draw.message', { drawId: row.id, tier: row.tier, prizeName: row.prize_name, message: msg }, 'changes() > 0', []),
    bumpStmt(ctx, row.event_id),
  ]);
  if (!res[0].meta.changes) throw err('BAD_REQUEST', '這張籤已經留過言了');
  // 留言一定是開過籤了
  if (row.revealed_at === null) await revealDraw(ctx, user, row.event_id, row.id);
  return { message: msg };
}
