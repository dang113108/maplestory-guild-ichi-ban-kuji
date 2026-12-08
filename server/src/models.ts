/* 資料讀取與組裝（全部限定空間） */
import type { Ctx, SessionUser } from './context.ts';
import { isOwner, liveRoles, type Perms, type RoleMode } from './auth.ts';
import { DISCORD_ID_RE, LIMITS, bool, dateMs, err, iso, parseJson, str, url } from './util.ts';

export const THEME_KEYS = ['boxNet', 'ticket', 'seal', 'posterHead', 'boardBg', 'stageBg'];

export interface EventRow {
  id: string; space_id: string; seq: number; name: string; description: string; cover_url: string;
  start_at: number; end_at: number; closed: number; allowed_roles: string; show_to_all: number;
  draws_per_user: number; extra_draws: string; theme: string; created_by: string; created_at: number; version: number;
}

export interface PrizeRow { id: string; event_id: string; sort: number; tier: string; name: string; remaining: number; image_url: string }

export interface DrawRow {
  id: string; space_id: string; event_id: string; time: number; discord_id: string; name: string; prize_id: string;
  tier: string; prize_name: string; req_id: string; guild_tag: string; message: string; message_at: number | null;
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

export function drawQuota(ev: EventRow, discordId: string) {
  const x = extraDraws(ev)[discordId];
  return Math.max(0, drawsPerUser(ev) + (x ? Math.floor(Number(x.n)) || 0 : 0));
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
  if (isOwner(ctx, user)) return { owner: true, prize: true, access: true, any: true };
  const r = await ctx.db.prepare('SELECT can_prize, can_access FROM event_admins WHERE event_id = ? AND discord_id = ?').bind(eventId, user.id).first<{ can_prize: number; can_access: number }>();
  const prize = !!r?.can_prize, access = !!r?.can_access;
  return { owner: false, prize, access, any: prize || access };
}

/**
 * 管理操作的權限檢查。管理操作一律先確認仍是伺服器成員（身分組快取 5 分鐘，Discord 限流時最多沿用到 10 分鐘），
 * 所以被踢出伺服器的管理員會在幾分鐘內失去權限。
 */
export async function requirePerm(ctx: Ctx, user: SessionUser, eventId: unknown, kind: 'any' | 'prize' | 'access') {
  const ev = await requireEvent(ctx, eventId);
  const perms = await permsFor(ctx, user, ev.id);
  if (kind === 'any' ? !perms.any : !perms[kind]) throw err('FORBIDDEN', '你沒有這個活動的此項權限');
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
    return hasEventRole(await liveRoles(ctx, user, mode), ev);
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
type AdminRow = { discord_id: string; name: string; can_prize: number; can_access: number; is_owner: number };

export function adminsStmt(ctx: Ctx, eventId: string): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT ?3 AS discord_id, COALESCE((SELECT name FROM users WHERE space_id = ?1 AND discord_id = ?3), '擁有者') AS name, 1 AS can_prize, 1 AS can_access, 1 AS is_owner, 0 AS added_at
       UNION ALL
       SELECT * FROM (SELECT a.discord_id, COALESCE(u.name, a.name), a.can_prize, a.can_access, 0, a.added_at FROM event_admins a
         LEFT JOIN users u ON u.space_id = ?1 AND u.discord_id = a.discord_id WHERE a.event_id = ?2 ORDER BY a.added_at, a.discord_id)`,
    )
    .bind(ctx.space.id, eventId, ctx.space.ownerId);
}

export function mapAdmins(rows: unknown[]) {
  return (rows as AdminRow[]).map((r) => ({ discordId: r.discord_id, name: r.name, canPrize: !!r.can_prize, canAccess: !!r.can_access, isOwner: !!r.is_owner }));
}

export async function listEventAdmins(ctx: Ctx, eventId: string) {
  return mapAdmins((await adminsStmt(ctx, eventId).all()).results);
}

type PrizeSumRow = { id: string; tier: string; name: string; remaining: number; image_url: string; drawn: number };

export function prizeSummaryStmt(ctx: Ctx, eventId: string): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT p.id, p.tier, p.name, p.remaining, p.image_url, (SELECT COUNT(*) FROM draws d WHERE d.event_id = p.event_id AND d.prize_id = p.id) AS drawn
       FROM prizes p WHERE p.event_id = ? ORDER BY p.sort, p.id`,
    )
    .bind(eventId);
}

export function mapPrizes(rows: unknown[]) {
  return (rows as PrizeSumRow[]).map((p) => ({ id: p.id, tier: p.tier, name: p.name, remaining: p.remaining, total: p.remaining + p.drawn, imageUrl: p.image_url || '' }));
}

export async function prizeSummary(ctx: Ctx, eventId: string) {
  return mapPrizes((await prizeSummaryStmt(ctx, eventId).all()).results);
}

export function serializeDraw(d: DrawRow) {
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
  };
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

/** 沒選過（或選的公會已不在身分組裡）時的預設：設定順序的第一個 */
export function guildTagOf(ctx: Ctx, roles: string[]): string {
  for (const g of ctx.space.config.guildTags || []) if (roles.includes(g.roleId)) return g.key;
  return '';
}
