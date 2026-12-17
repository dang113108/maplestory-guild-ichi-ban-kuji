/* 資料讀取與組裝（全部限定空間） */
import type { Ctx, SessionUser } from './context.ts';
import { ACTIVE_ADMIN, type AdminPermRow, isOwner, liveRoles, makePerms, type Perms, type RoleMode, rolesForDisplay } from './auth.ts';
import { DISCORD_ID_RE, LIMITS, bool, dateMs, err, iso, parseJson, str, url } from './util.ts';
import { VARIANT_PENDING, drawVariantIds, drawVariantImgs, isDistinct, parseVariants, perDraw } from './variants.ts';

export const THEME_KEYS = ['boxNet', 'ticket', 'seal', 'posterHead', 'boardBg', 'stageBg'];

export interface EventRow {
  id: string; space_id: string; seq: number; name: string; description: string; cover_url: string;
  start_at: number; end_at: number; closed: number; allowed_roles: string; show_to_all: number;
  draws_per_user: number; extra_draws: string; theme: string; created_by: string; created_at: number; version: number;
  /** 測試模式（0009）：1 = 只有管理員能進、能抽 */
  test_mode?: number;
  /** 全體加抽（0010）：BonusRound[] 的 JSON */
  bonus_draws?: string;
  gift_msgs?: string;
}

/**
 * 一輪全體加抽（預約）：at 起生效，每人 +n；在 at 之前抽中 prizeIds 任一項的人不加。
 * announce：生效前在活動頁預告。live：已經過了生效時間、版本號加過了（讓開著頁面的人更新）。
 */
export interface BonusRound {
  id: string; n: number; prizeIds: string[]; tiers: string[]; prizes: { tier: string; name: string }[];
  at: number; createdAt: number; byName: string; announce: boolean; key: string;
  revokedAt?: number | null; live?: number;
}

/** 判斷全體加抽要的抽獎紀錄欄位 */
export type MineDraw = { prize_id: string; time: number };

export interface PrizeRow {
  id: string; event_id: string; sort: number; tier: string; name: string; remaining: number; image_url: string;
  variants: string; sp: number; hidden: number; teaser: number; choose: number; per_draw: number; is_distinct: number;
}

export interface DrawRow {
  id: string; space_id: string; event_id: string; time: number; discord_id: string; name: string; prize_id: string;
  tier: string; prize_name: string; req_id: string; guild_tag: string; message: string; message_at: number | null;
  variant_id: string; variant_img: string;
  /** 公開時間；null = 還沒公開（本人還沒開籤） */
  revealed_at?: number | null; redo_times?: number;
  /** 領獎：'' 還沒領、'sent' 已寄出、'done' 已領 */
  claim?: string; claim_at?: number | null; claim_by?: string;
}

export type Role = { id: string; label: string };

export async function requireEvent(ctx: Ctx, eventId: unknown): Promise<EventRow> {
  const id = String(eventId || '');
  const ev = id ? await ctx.db.prepare('SELECT * FROM events WHERE id = ? AND space_id = ?').bind(id, ctx.space.id).first<EventRow>() : null;
  if (!ev) throw err('NOT_FOUND', '找不到這個活動');
  return ev;
}

export function eventStatus(ev: EventRow, now: number): 'open' | 'closed' | 'upcoming' | 'ended' {
  if (ev.closed) return 'closed';
  if (now < ev.start_at) return 'upcoming';
  if (now >= ev.end_at) return 'ended';
  return 'open';
}

/**
 * 依看的人決定狀態。測試模式：管理員（含擁有者）當作開放中（不管手動關閉、開始時間，只看結束時間），
 * 其他人當作尚未開始、結束時間過了當作已結束（兩種都進不去、看不到測試抽的籤）。關掉測試模式後照原本的設定與時間。
 */
export function eventStatusFor(ev: EventRow, now: number, staff: boolean): 'open' | 'closed' | 'upcoming' | 'ended' {
  if (!ev.test_mode) return eventStatus(ev, now);
  // 一般人：結束時間過了就是已結束（還是進不去，測試抽的籤不能看）
  if (!staff) return now >= ev.end_at ? 'ended' : 'upcoming';
  return now >= ev.end_at ? 'ended' : 'open';
}

export function statusMessage(status: string) {
  return ({ upcoming: '活動尚未開始', ended: '活動已結束', closed: '活動已關閉' } as Record<string, string>)[status] || '活動目前不開放';
}

export function validateEventFields(p: Record<string, unknown>) {
  const name = str(p.name, LIMITS.name, '活動名稱');
  const description = str(p.description, LIMITS.description, '活動說明', true);
  const coverUrl = url(p.coverUrl, '封面圖網址');
  const startAt = dateMs(p.startAt, '開始時間');
  const endAt = dateMs(p.endAt, '結束時間');
  if (endAt <= startAt) throw err('BAD_REQUEST', '結束時間必須晚於開始時間');
  return { name, description, coverUrl, startAt, endAt };
}

export function parseTheme(json: string): Record<string, string> {
  const t = parseJson<Record<string, unknown>>(json, {});
  const out: Record<string, string> = {};
  for (const k of THEME_KEYS) {
    const v = typeof t[k] === 'string' ? (t[k] as string) : '';
    if (/^https:\/\/[^\s"'<>\\]+$/i.test(v)) out[k] = v;
  }
  return out;
}

export function parseRoles(json: string): Role[] {
  const a = parseJson<unknown>(json, []);
  return Array.isArray(a) ? (a as Role[]).filter((r) => r && DISCORD_ID_RE.test(String(r.id))) : [];
}

export function drawsPerUser(ev: EventRow) {
  const n = Math.floor(Number(ev.draws_per_user));
  return Number.isFinite(n) ? Math.max(0, Math.min(LIMITS.maxDraws, n)) : 1;
}

export function extraDraws(ev: EventRow): Record<string, { n: number; name: string }> {
  const o = parseJson<unknown>(ev.extra_draws, {});
  return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, { n: number; name: string }>) : {};
}

export function bonusRounds(ev: EventRow): BonusRound[] {
  const a = parseJson<unknown>(ev.bonus_draws || '[]', []);
  return Array.isArray(a) ? (a as BonusRound[]) : [];
}

/** 這一輪有沒有排除這個人：生效前抽中過指定獎項 */
export function bonusExcludes(r: BonusRound, mine: MineDraw[]) {
  return mine.some((d) => d.time < r.at && r.prizeIds.includes(d.prize_id));
}

/** 已生效、沒撤回的輪次 */
export function activeRounds(ev: EventRow, now: number) {
  return bonusRounds(ev).filter((r) => !r.revokedAt && r.at <= now);
}

/** 這個人從全體加抽拿到幾抽（mine：這個人在這個活動的抽獎紀錄） */
export function bonusFor(ev: EventRow, mine: MineDraw[], now: number) {
  let n = 0;
  for (const r of activeRounds(ev, now)) if (!bonusExcludes(r, mine)) n += Math.floor(Number(r.n)) || 0;
  return n;
}

export function personalExtra(ev: EventRow, discordId: string) {
  const x = extraDraws(ev)[discordId];
  return x ? Math.floor(Number(x.n)) || 0 : 0;
}

/** 可抽次數 = 基本 + 個人加抽 + 全體加抽（與 events.ts 的 QUOTA_SQL 相同規則） */
export function drawQuota(ev: EventRow, discordId: string, mine: MineDraw[], now: number) {
  return Math.max(0, drawsPerUser(ev) + personalExtra(ev, discordId) + bonusFor(ev, mine, now));
}

export function publicEvent(ev: EventRow, status: string) {
  return {
    id: ev.id,
    name: ev.name,
    description: ev.description,
    coverUrl: ev.cover_url,
    startAt: iso(ev.start_at),
    endAt: iso(ev.end_at),
    status,
    theme: parseTheme(ev.theme),
    drawsPerUser: drawsPerUser(ev),
  };
}

export async function permsFor(ctx: Ctx, user: { id: string }, eventId: string): Promise<Perms> {
  const r = await ctx.db
    .prepare(`SELECT can_prize, can_access, temp_until FROM event_admins WHERE event_id = ?1 AND discord_id = ?2 AND ${ACTIVE_ADMIN(3)}`)
    .bind(eventId, user.id, ctx.now)
    .first<AdminPermRow>();
  return makePerms(ctx, user, r);
}

/**
 * 管理操作的權限檢查。管理操作一律先確認仍是伺服器成員（身分組快取 5 分鐘，Discord 限流時最多沿用到 10 分鐘），
 * 所以被踢出伺服器的管理員會在幾分鐘內失去權限。
 * view：進後台看（管理員或擁有者唯讀）；viewAccess：看權限類資料（紀錄、名單），access 權限或擁有者唯讀
 */
export async function requirePerm(ctx: Ctx, user: SessionUser, eventId: unknown, kind: 'any' | 'prize' | 'access' | 'view' | 'viewAccess') {
  const ev = await requireEvent(ctx, eventId);
  const perms = await permsFor(ctx, user, ev.id);
  const ok = kind === 'viewAccess' ? perms.access || perms.owner : perms[kind];
  if (!ok) throw err('FORBIDDEN', perms.owner ? '你在這個活動是唯讀檢視，要修改請先開「臨時管理員」' : '你沒有這個活動的此項權限');
  await liveRoles(ctx, user, 'admin');
  return { ev, perms };
}

export function hasEventRole(roles: string[], ev: EventRow) {
  const allowed = parseRoles(ev.allowed_roles);
  if (!allowed.length) return true; // 未設定身分組 = 伺服器成員都可以參加
  return allowed.some((r) => roles.includes(r.id));
}

/** 先用手上的身分組判斷，不符合再確認一次（剛拿到身分組的人不用重新登入） */
export async function hasEventRoleLive(ctx: Ctx, user: SessionUser, ev: EventRow, mode: RoleMode = 'view') {
  if (hasEventRole(user.roles, ev)) return true;
  if (ctx.now - user.rolesCheckedAt < 60_000) return false;
  try {
    // 只是要不要顯示：先用手上的，背景更新（抽獎時 mode='draw' 仍會等 Discord 確認）
    return hasEventRole(mode === 'view' ? await rolesForDisplay(ctx, user, 'view') : await liveRoles(ctx, user, mode), ev);
  } catch (e) {
    if ((e as { code?: string }).code === 'BUSY') return false; // 確認不了就用手上的結果
    throw e;
  }
}

export function canSeeEvent(ctx: Ctx, user: { id: string }, ev: EventRow, hasRole: boolean) {
  if (isOwner(ctx, user) || ev.created_by === user.id) return true;
  return hasRole || bool(ev.show_to_all);
}

export async function userNames(ctx: Ctx, ids: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const uniq = [...new Set(ids)].filter((x) => DISCORD_ID_RE.test(x));
  for (let i = 0; i < uniq.length; i += 90) {
    const part = uniq.slice(i, i + 90);
    const rows = await ctx.db
      .prepare(`SELECT discord_id, name FROM users WHERE space_id = ? AND discord_id IN (${part.map(() => '?').join(',')})`)
      .bind(ctx.space.id, ...part)
      .all<{ discord_id: string; name: string }>();
    for (const r of rows.results) out[r.discord_id] = r.name;
  }
  return out;
}

export async function userName(ctx: Ctx, id: string) {
  return (await userNames(ctx, [id]))[id] || '';
}

/* 管理員清單（擁有者排第一）。查詢與組裝分開，方便放進同一個 batch */
type AdminRow = GuildCols & { discord_id: string; name: string; can_prize: number; can_access: number; avatar: string | null; temp_until: number | null };

/**
 * 查某人代表的公會要用的欄位（SQL 片段；who＝discord_id 欄位，sp＝space_id 欄位，查詢裡要有 LEFT JOIN users u）。
 * 沒有公會標示的空間不查
 */
const guildCols = (ctx: Ctx, who: string, sp: string) =>
  !ctx.space.config.guildTags?.length
    ? `'' AS guild_pref, NULL AS roles, NULL AS draw_guild`
    : `COALESCE(u.guild_pref, '') AS guild_pref,
         (SELECT s.roles FROM sessions s WHERE s.space_id = ${sp} AND s.discord_id = ${who} ORDER BY s.roles_checked_at DESC, s.created_at DESC LIMIT 1) AS roles,
         (SELECT d.guild_tag FROM draws d WHERE d.space_id = ${sp} AND d.discord_id = ${who} AND d.guild_tag <> '' ORDER BY d.time DESC LIMIT 1) AS draw_guild`;

export function adminsStmt(ctx: Ctx, eventId: string): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT a.discord_id, COALESCE(u.name, a.name) AS name, a.can_prize, a.can_access, u.avatar, a.temp_until,
         ${guildCols(ctx, 'a.discord_id', '?1')}
       FROM event_admins a
       LEFT JOIN users u ON u.space_id = ?1 AND u.discord_id = a.discord_id
       WHERE a.event_id = ?2 AND ${ACTIVE_ADMIN(3, 'a.')} ORDER BY a.added_at, a.discord_id`,
    )
    .bind(ctx.space.id, eventId, ctx.now);
}

/** 管理員名單（擁有者只有真的被加進名單才會出現；isOwner 只是標記這個人是擁有者） */
export function mapAdmins(ctx: Ctx, rows: unknown[]) {
  return (rows as AdminRow[]).map((r) => {
    const guild = guildOfRow(ctx, r);
    return {
      discordId: r.discord_id, name: r.name, canPrize: !!r.can_prize, canAccess: !!r.can_access, isOwner: r.discord_id === ctx.space.ownerId, avatar: r.avatar || '',
      ...(r.temp_until ? { tempUntil: iso(r.temp_until) } : {}),
      ...(guild ? { guild } : {}),
    };
  });
}

/** 主辦者（建立活動的人）：名字、頭像從登入資料拿，沒登入過就用管理員名單上的名字 */
export function organizerStmt(ctx: Ctx, eventId: string): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT e.created_by AS discord_id, COALESCE(u.name, a.name, CASE WHEN e.created_by = ?3 THEN '擁有者' END, '') AS name, COALESCE(u.avatar, '') AS avatar,
         ${guildCols(ctx, 'e.created_by', 'e.space_id')}
       FROM events e
       LEFT JOIN users u ON u.space_id = e.space_id AND u.discord_id = e.created_by
       LEFT JOIN event_admins a ON a.event_id = e.id AND a.discord_id = e.created_by
       WHERE e.id = ?2 AND e.space_id = ?1`,
    )
    .bind(ctx.space.id, eventId, ctx.space.ownerId);
}

export type Organizer = { discordId: string; name: string; avatar: string; guild?: string } | null;

type GuildCols = { guild_pref: string; roles: string | null; draw_guild: string | null };
type OrganizerRow = GuildCols & { discord_id: string; name: string; avatar: string };

/**
 * 主辦者／管理員代表的公會（聯盟空間才有），跟抽獎時的規則一樣：
 * 自己選的公會（要在可代表的範圍內）→ 身分組對應的第一個公會 → 都不知道時用他最近一次抽獎記下的公會
 */
function guildOfRow(ctx: Ctx, r: GuildCols): string {
  const keys = (ctx.space.config.guildTags || []).map((g) => g.key);
  if (!keys.length) return '';
  let roles: string[] | null = null;
  try {
    const v = r.roles ? JSON.parse(r.roles) : null;
    if (Array.isArray(v)) roles = v.filter((x) => typeof x === 'string');
  } catch {
    /* 壞掉的身分組快取當作不知道 */
  }
  if (roles) {
    if (r.guild_pref && guildAllowed(ctx, roles).includes(r.guild_pref)) return r.guild_pref;
    const g = guildTagOf(ctx, roles);
    if (g) return g;
  }
  if (r.draw_guild && keys.includes(r.draw_guild)) return r.draw_guild;
  // 不知道身分組、也沒抽過：才用他自己選的（沒辦法確認還有沒有那個身分組）
  return !roles && r.guild_pref && keys.includes(r.guild_pref) ? r.guild_pref : '';
}

export function mapOrganizer(ctx: Ctx, rows: unknown[]): Organizer {
  const r = rows[0] as OrganizerRow | undefined;
  // 匯入的舊活動可能沒有建立者
  if (!r || !r.discord_id) return null;
  const guild = guildOfRow(ctx, r);
  return { discordId: r.discord_id, name: r.name || '（未知）', avatar: r.avatar || '', ...(guild ? { guild } : {}) };
}

export async function eventOrganizer(ctx: Ctx, eventId: string): Promise<Organizer> {
  return mapOrganizer(ctx, (await organizerStmt(ctx, eventId).all()).results);
}

export async function listEventAdmins(ctx: Ctx, eventId: string) {
  return mapAdmins(ctx, (await adminsStmt(ctx, eventId).all()).results);
}

export type PrizeSumRow = PrizeRow & { drawn: number; pending: number };

/** 獎品＋已抽籤數＋待挑張數（待挑走 draws_pending 部分索引） */
export function prizeSummaryStmt(ctx: Ctx, eventId: string): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM draws d WHERE d.event_id = p.event_id AND d.prize_id = p.id) AS drawn,
         (SELECT COUNT(*) FROM draws d WHERE d.event_id = p.event_id AND d.prize_id = p.id AND d.variant_id = '?') AS pending
       FROM prizes p WHERE p.event_id = ? ORDER BY p.sp, p.sort, p.id`,
    )
    .bind(eventId);
}

/** 各款式已抽出幾個（只讀有款式的紀錄） */
export function variantDrawsStmt(ctx: Ctx, eventId: string): D1PreparedStatement {
  // revealed_at：還沒開的籤，公開的款式數量先不扣（mapPrizes 的 held）
  return ctx.db.prepare("SELECT variant_id, revealed_at FROM draws WHERE event_id = ? AND variant_id NOT IN ('', '?')").bind(eventId);
}

export function countVariants(rows: unknown[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows as { variant_id: string }[]) for (const id of drawVariantIds(r)) out[id] = (out[id] || 0) + 1;
  return out;
}

/**
 * 回傳給前端的獎項（SP 已由 SQL 排到最後）。
 * full = false（一般成員）且不公開款式時不給款式圖：teaser 只給每款的預覽圖與數量，否則只給款式數。
 * 款式的 total = 剩餘 + 已抽出（待挑的不算在任何一款）。
 */
export function mapPrizes(rows: unknown[], variantRows: unknown[] = [], full = false) {
  const byVariant = countVariants(variantRows);
  // 還沒開的籤抽到的款式：一般成員看到的款式數量先不扣（開籤後才扣），免得看出那張抽到哪一款
  const held = full ? {} : countVariants((variantRows as { revealed_at?: number | null }[]).filter((r) => r.revealed_at === null));
  return (rows as PrizeSumRow[]).map((p) => {
    const vs = parseVariants(p.variants);
    const hidden = !!p.hidden && vs.length > 0;
    const teaser = hidden && !!p.teaser;
    const view = (v: (typeof vs)[number]) => {
      const o: { id: string; imageUrl: string; remaining: number; total: number; teaserUrl?: string; name?: string } = {
        id: v.id, imageUrl: v.imageUrl, remaining: v.remaining + (held[v.id] || 0), total: v.remaining + (byVariant[v.id] || 0),
      };
      if (v.teaserUrl) o.teaserUrl = v.teaserUrl;
      if (v.name) o.name = v.name;
      return o;
    };
    const out: Record<string, unknown> & { id: string; imageUrl: string; remaining: number } = {
      id: p.id,
      tier: p.tier,
      name: p.name,
      remaining: p.remaining,
      total: p.remaining + p.drawn,
      imageUrl: p.image_url || '',
      sp: !!p.sp,
      hidden,
      teaser,
      choose: !!p.choose && vs.length > 0,
      perDraw: perDraw(p),
      distinct: isDistinct(p, vs),
      variantCount: vs.length,
      variants: !hidden || full ? vs.map(view) : teaser ? vs.map((v) => { const o = view(v); o.imageUrl = ''; delete o.name; return o; }) : [],
    };
    if (full) out.pending = p.pending || 0;
    return out;
  });
}

export async function prizeSummary(ctx: Ctx, eventId: string, full = false) {
  const [pr, vr] = await ctx.db.batch([prizeSummaryStmt(ctx, eventId), variantDrawsStmt(ctx, eventId)]);
  return mapPrizes(pr.results, vr.results, full);
}

/** names：款式名字（選填，有就附上每個款式的名字） */
/** admin：管理頁才帶出領獎是誰、什麼時候標的（抽到的人只看得到狀態） */
export function serializeDraw(d: DrawRow, names?: Record<string, string>, admin = false) {
  const ids = drawVariantIds(d);
  const imgs = drawVariantImgs(d);
  return {
    id: d.id,
    eventId: d.event_id,
    time: iso(d.time),
    discordId: d.discord_id,
    name: d.name,
    prizeId: d.prize_id,
    tier: d.tier,
    prizeName: d.prize_name,
    message: d.message || '',
    guild: d.guild_tag || '',
    variantId: ids[0] || '',
    variantIds: ids,
    imageUrl: imgs[0] || '',
    imageUrls: imgs,
    variantNames: names ? ids.map((id) => names[id] || '') : undefined,
    variantPending: d.variant_id === VARIANT_PENDING,
    /** 還沒公開：本人開籤後要通知伺服器（draw.reveal） */
    ...(d.revealed_at === null ? { held: true } : {}),
    ...(d.claim ? { claim: d.claim, ...(admin ? { claimAt: d.claim_at ? iso(d.claim_at) : '', claimBy: d.claim_by || '' } : {}) } : {}),
  };
}

export type SerializedDraw = ReturnType<typeof serializeDraw> & {
  choices?: { id: string; imageUrl: string; remaining: number; name: string }[];
  chooseCount?: number;
  chooseDistinct?: boolean;
};

/** 還沒挑款式的籤：附上可以挑的款式（只給本人，不管是否保密都給圖）、要挑幾個、能不能重複 */
export function attachChoices(draw: SerializedDraw, prize: PrizeRow | undefined | null): SerializedDraw {
  // 隨機給的獎不給挑：不列款式（也不外洩保密款）
  if (!prize || !prize.choose) return draw;
  const vs = parseVariants(prize.variants);
  // 被挑完的也列出來，前端顯示成「已挑完」（不然使用者不知道那款怎麼不見了）
  draw.choices = vs.map((v) => ({ id: v.id, imageUrl: v.imageUrl, remaining: Math.max(0, v.remaining), name: v.name || '' }));
  draw.chooseCount = perDraw(prize);
  draw.chooseDistinct = isDistinct(prize, vs);
  return draw;
}

export async function listUsers(ctx: Ctx) {
  const rows = await ctx.db.prepare('SELECT discord_id, name, username FROM users WHERE space_id = ? ORDER BY last_login DESC').bind(ctx.space.id).all<{ discord_id: string; name: string; username: string }>();
  return rows.results.map((u) => ({ discordId: u.discord_id, name: u.name, username: u.username }));
}

/** 抽獎者當下的公會代號（依空間設定的「身分組 → 公會」對應；沒有就空字串） */
/** 這個人有的公會（依設定順序；多於一個時讓他自己選代表哪個） */
export function guildChoices(ctx: Ctx, roles: string[]): string[] {
  return (ctx.space.config.guildTags || []).filter((g) => roles.includes(g.roleId)).map((g) => g.key);
}

/** 可以代表的公會：有公會身分組就只能是自己的；一個都沒有就可以暫選任何一個 */
export function guildAllowed(ctx: Ctx, roles: string[]): string[] {
  const own = guildChoices(ctx, roles);
  return own.length ? own : (ctx.space.config.guildTags || []).map((g) => g.key);
}

/** 沒選過（或選的公會已不在身分組裡）時的預設：設定順序的第一個 */
export function guildTagOf(ctx: Ctx, roles: string[]): string {
  for (const g of ctx.space.config.guildTags || []) if (roles.includes(g.roleId)) return g.key;
  return '';
}
