/* 登入、登入憑證、身分組確認、權限 */
import type { Ctx, SessionUser } from './context.ts';
import { decryptToken, encryptToken, signJson, verifyJson } from './crypto.ts';
import { avatarUrl, displayName, exchangeCode, fetchMe, fetchMember } from './discord.ts';
import { noteBusy } from './log.ts';
import { LIMITS_RL, allow } from './ratelimit.ts';
import { err, parseJson, randomHex } from './util.ts';

export const SESSION_COOKIE = '__Host-kuji';
export const STATE_COOKIE = '__Host-kuji-st';

/* 身分組快取的時間（毫秒） */
const MIN = 60 * 1000;
export const ROLE_TTL = {
  me: { fresh: 5 * MIN, fallback: 20 * MIN }, // 開頁：超過 5 分鐘就先確認，抽獎時（10 分鐘內）就不用再問
  draw: { fresh: 10 * MIN, fallback: 20 * MIN }, // 抽獎：10 分鐘內確認過直接用；Discord 限流時最多沿用 20 分鐘
  admin: { fresh: 5 * MIN, fallback: 10 * MIN }, // 管理：5 分鐘；限流時最多沿用到 10 分鐘
  view: { fresh: 1 * MIN, fallback: Infinity }, // 看列表時缺身分組才補確認；失敗就用手上的
} as const;
export type RoleMode = keyof typeof ROLE_TTL;

/* ---------------- cookie ---------------- */

export function readCookie(req: Request, name: string): string {
  const raw = req.headers.get('Cookie') || '';
  for (const part of raw.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return '';
}

export function setCookie(name: string, value: string, maxAgeSec: number): string {
  // __Host-：只限這個網域、一定要 Secure、Path=/；JS 讀不到（HttpOnly）
  return `${name}=${encodeURIComponent(value)}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`;
}

/* ---------------- 驗證每個請求的登入 ---------------- */

type SessionRow = {
  jti: string; discord_id: string; name: string; expires_at: number; revoked_at: number | null;
  roles: string; roles_checked_at: number; cooldown_until: number; avatar: string | null; uname: string | null;
};

export async function currentUser(ctx: Ctx, req: Request): Promise<SessionUser> {
  const tok = readCookie(req, SESSION_COOKIE);
  if (!tok) throw err('AUTH_REQUIRED', '請先登入');
  const p = await verifyJson<{ v: number; jti: string; sid: string; exp: number }>(ctx.env.SESSION_SECRET, 'sess', tok);
  // 別的空間的憑證一律只說「請重新登入」，不透露憑證屬於哪裡
  if (!p || p.v !== 1 || p.sid !== ctx.space.id || !/^[0-9a-f]{32}$/.test(String(p.jti))) throw err('AUTH_INVALID', '請重新登入');
  if (!(p.exp > ctx.now)) throw err('AUTH_EXPIRED', '登入已過期，請重新登入');
  const s = await ctx.db
    .prepare(
      `SELECT s.jti, s.discord_id, s.name, s.expires_at, s.revoked_at, s.roles, s.roles_checked_at, s.cooldown_until, u.avatar, u.name AS uname
       FROM sessions s LEFT JOIN users u ON u.space_id = s.space_id AND u.discord_id = s.discord_id
       WHERE s.jti = ? AND s.space_id = ?`,
    )
    .bind(p.jti, ctx.space.id)
    .first<SessionRow>();
  if (!s) throw err('AUTH_INVALID', '請重新登入');
  if (s.revoked_at) throw err('AUTH_REVOKED', '你的登入已失效，請重新登入');
  if (!(s.expires_at > ctx.now)) throw err('AUTH_EXPIRED', '登入已過期，請重新登入');
  return {
    id: s.discord_id,
    jti: s.jti,
    name: s.uname || s.name,
    avatar: s.avatar || '',
    roles: parseJson<string[]>(s.roles, []),
    rolesCheckedAt: s.roles_checked_at,
    cooldownUntil: s.cooldown_until,
    expiresAt: s.expires_at,
  };
}

/**
 * 目前的身分組。在 fresh 時間內確認過就直接用；過期才問 Discord。
 * Discord 限流或掛掉時，在 fallback 時間內沿用上次確認到的，再久就回忙碌。
 * Discord 說不是成員／授權失效 → 立刻讓這個登入失效。
 */
export async function liveRoles(ctx: Ctx, user: SessionUser, mode: RoleMode): Promise<string[]> {
  const ttl = ROLE_TTL[mode];
  const age = ctx.now - user.rolesCheckedAt;
  if (age < ttl.fresh) return user.roles;
  const fallback = async () => {
    if (age <= ttl.fallback) return user.roles;
    throw err('BUSY', '暫時無法向 Discord 確認身分，請稍後再試', 'discord');
  };
  if (user.cooldownUntil > ctx.now) return fallback();

  const enc = await ctx.db.prepare('SELECT token_enc FROM sessions WHERE jti = ? AND space_id = ?').bind(user.jti, ctx.space.id).first<{ token_enc: string | null }>();
  const token = enc?.token_enc ? await decryptToken(ctx.env.TOKEN_ENC_KEY, enc.token_enc, tokenAad(ctx, user.id, user.jti)) : null;
  if (!token) {
    await revokeJti(ctx, user.jti, user.id);
    throw err('AUTH_EXPIRED', '為了確認你的身分，請重新登入');
  }
  const m = await fetchMember(ctx, token);
  if (m.status === 'ok') {
    await ctx.db.prepare('UPDATE sessions SET roles = ?, roles_checked_at = ? WHERE jti = ? AND space_id = ?').bind(JSON.stringify(m.roles), ctx.now, user.jti, ctx.space.id).run();
    user.roles = m.roles;
    user.rolesCheckedAt = ctx.now;
    return m.roles;
  }
  if (m.status === 'not_member') {
    await revokeJti(ctx, user.jti, user.id);
    throw err('FORBIDDEN', '你已不是這個 Discord 伺服器的成員');
  }
  if (m.status === 'token_invalid') {
    await revokeJti(ctx, user.jti, user.id);
    throw err('AUTH_EXPIRED', '為了確認你的身分，請重新登入');
  }
  if (m.status === 'limited') {
    const until = ctx.now + m.retryAfterSec * 1000;
    await ctx.db.prepare('UPDATE sessions SET cooldown_until = ? WHERE jti = ? AND space_id = ?').bind(until, user.jti, ctx.space.id).run();
    user.cooldownUntil = until;
  } else {
    // 其他錯誤：這次請求內不再重問（活動一覽會對每個活動檢查一次，不然每個都打一次 Discord、記一次忙碌）
    user.cooldownUntil = Math.max(user.cooldownUntil, ctx.now + 1);
  }
  await noteBusy(ctx, 'discord');
  return fallback();
}

const refreshing = new WeakSet<SessionUser>();

/**
 * 只影響畫面顯示的地方（me、活動看不看得到）：手上的身分組還在可接受範圍內就先用，
 * 同時在背景向 Discord 更新，下一次請求就是新的。抽獎、管理等操作仍用 liveRoles 嚴格確認。
 * 超過可接受範圍、或沒有背景執行的環境，就照 liveRoles 等 Discord。
 */
export async function rolesForDisplay(ctx: Ctx, user: SessionUser, mode: 'me' | 'view'): Promise<string[]> {
  const ttl = ROLE_TTL[mode];
  const age = ctx.now - user.rolesCheckedAt;
  if (age < ttl.fresh) return user.roles;
  if (age > ttl.fallback || !ctx.waitUntil) return liveRoles(ctx, user, mode);
  if (!refreshing.has(user)) {
    refreshing.add(user);
    ctx.waitUntil(liveRoles(ctx, user, mode).catch(() => {}));
  }
  return user.roles;
}

function tokenAad(ctx: Ctx, discordId: string, jti: string) {
  return `${ctx.space.id}:${discordId}:${jti}`;
}

/** 讓一個登入失效（清掉加密的 Discord token） */
export async function revokeJti(ctx: Ctx, jti: string, by: string) {
  await ctx.db
    .prepare('UPDATE sessions SET revoked_at = ?, revoked_by = ?, token_enc = NULL WHERE jti = ? AND space_id = ? AND revoked_at IS NULL')
    .bind(ctx.now, by, jti, ctx.space.id)
    .run();
}

/* ---------------- Discord OAuth ---------------- */

export function callbackUrl(ctx: Ctx) {
  return `https://${ctx.space.host}/auth/callback`;
}

/** /auth/login?r=#/event/xxx[&c=1] → 導去 Discord 授權 */
export async function startLogin(ctx: Ctx, req: Request): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const back = safeReturn(q.get('r'));
  const consent = q.get('c') === '1';
  // 沒接 Discord App 的空間（例如壓測用的測試站）：不要把人送去 Discord 看到看不懂的錯誤
  if (!/^\d{17,20}$/.test(ctx.space.clientId)) {
    return new Response(null, { status: 302, headers: { Location: '/?login_error=' + encodeURIComponent('這個網站沒有開放登入') + '#/' } });
  }
  const nonce = randomHex(16);
  const state = await signJson(ctx.env.SESSION_SECRET, 'state', { sid: ctx.space.id, n: nonce, exp: ctx.now + 5 * MIN, r: back, c: consent });
  const params = new URLSearchParams({
    client_id: ctx.space.clientId,
    response_type: 'code',
    redirect_uri: callbackUrl(ctx),
    scope: 'identify guilds.members.read',
    state,
    prompt: consent ? 'consent' : 'none',
  });
  return new Response(null, {
    status: 302,
    headers: { Location: 'https://discord.com/oauth2/authorize?' + params, 'Set-Cookie': setCookie(STATE_COOKIE, nonce, 600), 'Cache-Control': 'no-store' },
  });
}

/** 只允許站內的 hash 路徑（避免被拿來導到別的網站） */
export function safeReturn(r: string | null): string {
  return r && /^#\/[\w\-/?=&%.]*$/.test(r) && r.length < 300 ? r : '#/';
}

function redirect(to: string, cookies: string[] = []) {
  const h = new Headers({ Location: to, 'Cache-Control': 'no-store' });
  cookies.forEach((c) => h.append('Set-Cookie', c));
  return new Response(null, { status: 302, headers: h });
}

/** /auth/callback?code=…&state=… → 換 token、確認成員、建立登入，導回原頁 */
export async function finishLogin(ctx: Ctx, req: Request): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const clearState = setCookie(STATE_COOKIE, '', 0);
  const st = await verifyJson<{ sid: string; n: string; exp: number; r: string; c: boolean }>(ctx.env.SESSION_SECRET, 'state', q.get('state'));
  const nonce = readCookie(req, STATE_COOKIE);
  // 前端讀 ?login_error= 顯示在登入頁
  const fail = (msg: string) => redirect('/?login_error=' + encodeURIComponent(msg) + '#/', [clearState]);
  if (!st || st.sid !== ctx.space.id || !(st.exp > ctx.now) || !nonce || nonce !== st.n) return fail('登入驗證失敗，請重新登入');
  const back = safeReturn(st.r);

  if (q.has('error')) {
    // prompt=none 失敗（還沒授權過等）→ 改用會顯示畫面的方式再試一次
    if (q.get('error') !== 'access_denied' && !st.c) return redirect('/auth/login?c=1&r=' + encodeURIComponent(back), [clearState]);
    return fail('已取消 Discord 授權');
  }
  const code = q.get('code') || '';
  if (!code || code.length > 200) return fail('缺少授權碼');
  // 每個 IP 每分鐘上限：避免被灌爆或讓 Discord 限流（不用全空間共用，免得一個人就能擋住所有人登入）
  if (!(await allow(ctx, 'login', 'login:' + (req.headers.get('CF-Connecting-IP') || 'unknown')))) return fail(LIMITS_RL.login.message);
  // trim：從剪貼簿用管線設定 secret 時可能帶到換行
  const secret = String(ctx.env['DISCORD_SECRET_' + ctx.space.code.toUpperCase()] || '').trim();
  if (!secret) return fail('伺服器尚未設定 Discord 登入');

  const tok = await exchangeCode(ctx, code, callbackUrl(ctx), secret);
  if (!tok) return fail('Discord 登入失敗，請再試一次');
  if (!tok.scopes.includes('guilds.members.read')) return fail('請允許讀取伺服器成員資訊');
  const me = await fetchMe(ctx, tok.accessToken);
  if (!me) return fail('無法取得 Discord 帳號資料');
  if (blockedByMaintenance(ctx, String(me.id))) return fail(MAINTENANCE_MSG);
  const m = await fetchMember(ctx, tok.accessToken);
  if (m.status === 'not_member') return fail('你不是這個 Discord 伺服器的成員');
  if (m.status !== 'ok') {
    await noteBusy(ctx, 'discord');
    return fail('暫時無法確認成員資格，請稍後再試');
  }

  const cookie = await createSession(ctx, me, m.nick, m.roles, tok.accessToken, tok.expiresIn);
  return redirect('/' + back, [clearState, cookie]);
}

/** 建立登入（users、sessions），回傳 Set-Cookie。測試也直接用這個 */
export async function createSession(ctx: Ctx, me: { id: string; username?: string; global_name?: string; avatar?: string }, nick: string, roles: string[], accessToken: string, expiresInSec: number): Promise<string> {
  const id = String(me.id);
  const name = displayName(me, nick);
  const jti = randomHex(16);
  const days = Math.max(1, Math.min(7, Number(ctx.env.SESSION_DAYS) || 7));
  const exp = ctx.now + Math.min(days * 86400, Math.max(600, expiresInSec - 60)) * 1000;
  const enc = await encryptToken(ctx.env.TOKEN_ENC_KEY, accessToken, tokenAad(ctx, id, jti));
  await ctx.db.batch([
    ctx.db
      .prepare(
        `INSERT INTO users (space_id, discord_id, name, username, avatar, last_login) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (space_id, discord_id) DO UPDATE SET name = excluded.name, username = excluded.username, avatar = excluded.avatar, last_login = excluded.last_login`,
      )
      .bind(ctx.space.id, id, name, String(me.username || '').slice(0, 64), avatarUrl(me), ctx.now),
    ctx.db
      .prepare('INSERT INTO sessions (jti, space_id, discord_id, name, created_at, expires_at, token_enc, roles, roles_checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(jti, ctx.space.id, id, name, ctx.now, exp, enc, JSON.stringify(roles), ctx.now),
    // 過期超過 1 天的舊登入順手清掉
    ctx.db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(ctx.now - 86400 * 1000),
  ]);
  const token = await signJson(ctx.env.SESSION_SECRET, 'sess', { v: 1, jti, sid: ctx.space.id, exp });
  return setCookie(SESSION_COOKIE, token, (exp - ctx.now) / 1000);
}

export async function logout(ctx: Ctx, user: SessionUser) {
  await revokeJti(ctx, user.jti, user.id);
  return { ok: true };
}

/* ---------------- 權限 ---------------- */

export interface Perms {
  /** 擁有者：所有活動的後台都能唯讀檢視（不代表能改；能不能改看 prize / access） */
  owner: boolean;
  prize: boolean;
  access: boolean;
  /** 可以改東西（prize 或 access） */
  any: boolean;
  /** 可以進後台看（管理員，或擁有者唯讀） */
  view: boolean;
  /** 臨時管理員到期時間（ms）；不是臨時的 = null */
  tempUntil: number | null;
}

/** event_admins 的「還有效」條件（臨時管理員過期就不算）；?N 是現在時間 */
export const ACTIVE_ADMIN = (n: number, alias = '') => `(${alias}temp_until IS NULL OR ${alias}temp_until > ?${n})`;

export type AdminPermRow = { can_prize: number; can_access: number; temp_until: number | null } | null | undefined;

export function makePerms(ctx: Ctx, user: { id: string }, r: AdminPermRow): Perms {
  const owner = user.id === ctx.space.ownerId;
  const prize = !!r?.can_prize, access = !!r?.can_access;
  const any = prize || access;
  return { owner, prize, access, any, view: any || owner, tempUntil: r?.temp_until ?? null };
}

export const isOwner = (ctx: Ctx, user: { id: string }) => user.id === ctx.space.ownerId;

/** 維護模式（wrangler vars MAINTENANCE = "1"）：只有擁有者能登入、使用 */
export const MAINTENANCE_MSG = '網站維護中，暫時無法登入';
/** 維護中：全部空間（wrangler 的 MAINTENANCE）或單一空間（spaces.config.maintenance，改完約 1 分鐘生效） */
export const inMaintenance = (ctx: Ctx) => ctx.env.MAINTENANCE === '1' || ctx.space.config.maintenance === true;
export const blockedByMaintenance = (ctx: Ctx, id: string) => inMaintenance(ctx) && id !== ctx.space.ownerId;

async function spaceRole(ctx: Ctx, kind: 'creator' | 'session', discordId: string) {
  return !!(await ctx.db.prepare('SELECT 1 AS x FROM space_admins WHERE space_id = ? AND kind = ? AND discord_id = ?').bind(ctx.space.id, kind, discordId).first());
}

export async function canManageSessions(ctx: Ctx, user: { id: string }) {
  return isOwner(ctx, user) || spaceRole(ctx, 'session', user.id);
}

/** 活動建立者（含擁有者）：可以一直建立活動，也可以給別人「一次」建立權 */
export async function canCreateEvents(ctx: Ctx, user: { id: string }) {
  return isOwner(ctx, user) || spaceRole(ctx, 'creator', user.id);
}

export async function hasCreateGrant(ctx: Ctx, discordId: string) {
  return !!(await ctx.db.prepare('SELECT 1 AS x FROM create_grants WHERE space_id = ? AND discord_id = ?').bind(ctx.space.id, discordId).first());
}

/** 能不能建立活動：full＝活動建立者／擁有者，once＝別人給的一次，null＝不能 */
export async function createAccess(ctx: Ctx, user: { id: string }): Promise<'full' | 'once' | null> {
  if (await canCreateEvents(ctx, user)) return 'full';
  return (await hasCreateGrant(ctx, user.id)) ? 'once' : null;
}

/** 建立活動流程用（包含只有一次權限的人）；回傳是哪一種 */
export async function requireCreator(ctx: Ctx, user: { id: string }) {
  const a = await createAccess(ctx, user);
  if (!a) throw err('FORBIDDEN', '你沒有建立活動的權限');
  return a;
}

/** 只限活動建立者／擁有者（一次權限的人不算） */
export async function requireFullCreator(ctx: Ctx, user: { id: string }) {
  if (!(await canCreateEvents(ctx, user))) throw err('FORBIDDEN', '只有活動建立者可以執行');
}

export function requireOwner(ctx: Ctx, user: { id: string }) {
  if (!isOwner(ctx, user)) throw err('FORBIDDEN', '只有擁有者可以執行');
}
