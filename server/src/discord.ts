/* Discord API：OAuth 換 token、讀自己的資料、讀自己在伺服器的成員資料 */
import type { Ctx } from './context.ts';
import { DISCORD_ID_RE, clip, cleanText } from './util.ts';

export const DISCORD_API = 'https://discord.com/api/v10';

export type MemberResult =
  | { status: 'ok'; nick: string; roles: string[] }
  | { status: 'not_member' }
  | { status: 'token_invalid' }
  | { status: 'limited'; retryAfterSec: number }
  | { status: 'unavailable' };

async function call(ctx: Ctx, url: string, init: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await ctx.fetch(url, { ...init, redirect: 'manual' });
  } catch {
    return { status: 0, body: {} };
  }
  let body: Record<string, unknown> = {};
  try {
    body = ((await res.json()) as Record<string, unknown>) || {};
  } catch {
    /* 非 JSON（例如 Cloudflare 錯誤頁） */
  }
  return { status: res.status, body };
}

export async function exchangeCode(ctx: Ctx, code: string, redirectUri: string, secret: string) {
  const r = await call(ctx, DISCORD_API + '/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: ctx.space.clientId, client_secret: secret, grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
  });
  if (r.status !== 200 || typeof r.body.access_token !== 'string') return null;
  return {
    accessToken: r.body.access_token as string,
    expiresIn: Number(r.body.expires_in) || 7 * 86400,
    scopes: String(r.body.scope || '').split(' '),
  };
}

export async function fetchMe(ctx: Ctx, token: string) {
  const r = await call(ctx, DISCORD_API + '/users/@me', { headers: { Authorization: 'Bearer ' + token } });
  if (r.status !== 200 || !DISCORD_ID_RE.test(String(r.body.id))) return null;
  return r.body as { id: string; username?: string; global_name?: string; avatar?: string };
}

/** 登入者在這個空間的伺服器的成員資料 */
export async function fetchMember(ctx: Ctx, token: string): Promise<MemberResult> {
  const r = await call(ctx, `${DISCORD_API}/users/@me/guilds/${ctx.space.guildId}/member`, { headers: { Authorization: 'Bearer ' + token } });
  if (r.status === 200) {
    const roles = Array.isArray(r.body.roles) ? (r.body.roles as unknown[]).map(String).filter((x) => DISCORD_ID_RE.test(x)) : [];
    return { status: 'ok', nick: String(r.body.nick || ''), roles };
  }
  if (r.status === 404) return { status: 'not_member' };
  if (r.status === 401) return { status: 'token_invalid' };
  if (r.status === 429) {
    // 不在 Worker 裡等：記下要等多久，呼叫端降級或回忙碌
    const sec = Math.ceil(Math.min(Math.max(Number(r.body.retry_after) || 5, 1), 600));
    return { status: 'limited', retryAfterSec: sec };
  }
  return { status: 'unavailable' };
}

export function displayName(me: { id: string; username?: string; global_name?: string }, nick: string): string {
  return clip(cleanText(nick || me.global_name || me.username), 64) || me.id;
}

export function avatarUrl(me: { id: string; avatar?: string }): string {
  if (me.avatar && /^[a-zA-Z0-9_]+$/.test(me.avatar)) return `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=64`;
  return 'https://cdn.discordapp.com/embed/avatars/0.png';
}
