/* 測試環境：假 D1、假 Discord、可調的時鐘、以 HTTP 請求呼叫 Worker */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FakeD1 } from './d1shim.ts';
import type { Ctx, Env, Space, SpaceConfig } from '../src/context.ts';
import { loadSpace } from '../src/context.ts';
import { createSession, finishLogin, startLogin } from '../src/auth.ts';
import { handleApi } from '../src/router.ts';
import { injectSpace } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));

export const OWNER = '100000000000000001';
export const ALICE = '100000000000000002';
export const BOB = '100000000000000003';
export const CAROL = '100000000000000004';
export const DAVE = '100000000000000005';
export const ROLE_A = '200000000000000001';
export const ROLE_B = '200000000000000002';
export const ROLE_TAVERN = '200000000000000011';
export const ROLE_PENGUIN = '200000000000000012';
export const GUILD = '300000000000000001';
export const GUILD2 = '300000000000000002';

export interface Member {
  roles: string[];
  nick?: string;
  name?: string;
}

export class World {
  d1 = new FakeD1().migrate(join(here, '..', 'migrations'));
  now = Date.parse('2026-12-01T12:00:00Z');
  members = new Map<string, Member>(); // guildId:userId → 成員資料
  discord: 'ok' | '429' | 'down' = 'ok';
  memberCalls = 0;
  botToken = false;
  env: Env;
  spaces: Record<string, Space> = {};
  cookies = new Map<string, string>(); // host:userId → cookie
  scope = 'identify guilds.members.read';

  constructor() {
    this.env = {
      DB: this.d1 as unknown as D1Database,
      SESSION_SECRET: 'test-session-secret-0123456789abcdef0123456789abcdef',
      TOKEN_ENC_KEY: Buffer.alloc(32, 7).toString('base64'),
      UPLOAD_SECRET: '',
      UPLOAD_URL: '',
      DISCORD_SECRET_PENGUIN: 'secret-p',
      DISCORD_SECRET_CAT: 'secret-c',
    };
  }

  async addSpace(code: string, host: string, guildId: string, config: SpaceConfig = {}) {
    const id = crypto.randomUUID();
    await this.d1
      .prepare('INSERT INTO spaces (id, code, host, name, guild_id, client_id, owner_id, config) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, code, host, code + ' 空間', guildId, '1' + String(Object.keys(this.spaces).length).padStart(18, '0'), OWNER, JSON.stringify(config))
      .run();
    this.spaces[host] = (await loadSpace(this.env.DB, host))!;
    return this.spaces[host];
  }

  setMember(guildId: string, userId: string, m: Member | null) {
    if (m) this.members.set(guildId + ':' + userId, m);
    else this.members.delete(guildId + ':' + userId);
  }

  /** 假 Discord API */
  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    const auth = String((init?.headers as Record<string, string>)?.Authorization || '');
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (this.discord === 'down') return new Response('<html>bad gateway</html>', { status: 502 });
    if (url.endsWith('/oauth2/token')) {
      const body = new URLSearchParams(String(init?.body));
      const code = body.get('code') || '';
      if (!code.startsWith('code-')) return json(400, { error: 'invalid_grant' });
      return json(200, { access_token: 'tok-' + code.slice(5), expires_in: 604800, scope: this.scope });
    }
    const tokUser = auth.startsWith('Bearer tok-') ? auth.slice('Bearer tok-'.length) : '';
    if (url.endsWith('/users/@me')) {
      if (!tokUser) return json(401, {});
      return json(200, { id: tokUser, username: 'u' + tokUser.slice(-3), global_name: 'G' + tokUser.slice(-3), avatar: 'abc' });
    }
    const m = url.match(/\/users\/@me\/guilds\/(\d+)\/member$/);
    if (m) {
      this.memberCalls++;
      if (this.discord === '429') return json(429, { retry_after: 30 });
      if (!tokUser) return json(401, {});
      const mem = this.members.get(m[1] + ':' + tokUser);
      if (!mem) return json(404, { code: 10004 });
      return json(200, { roles: mem.roles, nick: mem.nick ?? null });
    }
    const r = url.match(/\/guilds\/(\d+)\/roles$/);
    if (r && auth.startsWith('Bot ')) {
      return json(200, [
        { id: r[1], name: '@everyone', color: 0, position: 0, managed: false },
        { id: ROLE_A, name: '真實A', color: 255, position: 2, managed: false },
        { id: ROLE_B, name: '真實B', color: 0, position: 1, managed: false },
        { id: '200000000000000099', name: 'bot', color: 0, position: 3, managed: true },
      ]);
    }
    return json(404, {});
  };

  ctx(host: string): Ctx {
    const space = this.spaces[host];
    const env = { ...this.env };
    if (this.botToken) env['DISCORD_BOT_' + space.code.toUpperCase()] = 'bot-token';
    return { env, db: this.env.DB, space, now: this.now, fetch: this.fetch as typeof fetch };
  }

  /** 直接建立登入（不經過 OAuth 畫面） */
  async login(host: string, userId: string) {
    const space = this.spaces[host];
    const mem = this.members.get(space.guildId + ':' + userId);
    if (!mem) throw new Error('not a member: ' + userId);
    const setCookie = await createSession(this.ctx(host), { id: userId, username: 'u' + userId.slice(-3), global_name: mem.name || 'G' + userId.slice(-3) }, mem.nick || '', mem.roles, 'tok-' + userId, 604800);
    const cookie = setCookie.split(';')[0];
    this.cookies.set(host + ':' + userId, cookie);
    return cookie;
  }

  async raw(host: string, cookie: string | null, action: string, payload: unknown = {}, origin = `https://${host}`) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cookie) headers.Cookie = cookie;
    if (origin) headers.Origin = origin;
    const req = new Request(`https://${host}/api`, { method: 'POST', headers, body: JSON.stringify({ action, payload }) });
    const res = await handleApi(this.ctx(host), req);
    return (await res.json()) as { ok: boolean; data?: any; code?: string; error?: string; reason?: string };
  }

  /** 以某人身分呼叫 API；回傳 data，失敗時丟出 {code, error} */
  async as(host: string, userId: string, action: string, payload: unknown = {}) {
    const cookie = this.cookies.get(host + ':' + userId) || (await this.login(host, userId));
    return this.raw(host, cookie, action, payload);
  }

  // OAuth 流程（/auth/login → Discord → /auth/callback）
  async oauth(host: string, userId: string, opts: { code?: string; tamperState?: boolean; noCookie?: boolean; error?: string } = {}) {
    const ctx = this.ctx(host);
    const start = await startLogin(ctx, new Request(`https://${host}/auth/login?r=${encodeURIComponent('#/event/x')}`));
    const loc = new URL(start.headers.get('Location')!);
    let state = loc.searchParams.get('state')!;
    if (opts.tamperState) state = state.slice(0, -2) + (state.endsWith('AA') ? 'BB' : 'AA');
    const nonceCookie = start.headers.get('Set-Cookie')!.split(';')[0];
    const q = new URLSearchParams({ state });
    if (opts.error) q.set('error', opts.error);
    else q.set('code', opts.code ?? 'code-' + userId);
    const headers: Record<string, string> = {};
    if (!opts.noCookie) headers.Cookie = nonceCookie;
    const res = await finishLogin(this.ctx(host), new Request(`https://${host}/auth/callback?${q}`, { headers }));
    const location = res.headers.get('Location') || '';
    const session = (res.headers.getSetCookie?.() || []).find((c) => c.startsWith('__Host-kuji='));
    return { location, cookie: session ? session.split(';')[0] : null, authorizeUrl: loc };
  }

  html(host: string, template: string) {
    return injectSpace(template, this.spaces[host], `https://${host}`);
  }

  /** 測試用：當作所有人都開過籤了 */
  async openAll() {
    await this.d1.prepare('UPDATE draws SET revealed_at = time WHERE revealed_at IS NULL').run();
    await this.d1.prepare('UPDATE events SET version = version + 1').run();
  }
  async q<T = Record<string, unknown>>(sql: string, ...params: unknown[]) {
    return (await this.d1.prepare(sql).bind(...params).all<T>()).results;
  }

  advance(ms: number) {
    this.now += ms;
  }
}

export const MIN = 60_000;
export const P_HOST = 'penguin.test';
export const C_HOST = 'cat.test';

export async function standardWorld() {
  const w = new World();
  await w.addSpace('penguin', P_HOST, GUILD, {
    guildTags: [
      { roleId: ROLE_TAVERN, key: 'tavern', label: '小酒館', color: '#c0803a', icon: '/guild/tavern.png' },
      { roleId: ROLE_PENGUIN, key: 'penguin', label: '企鵝家族', color: '#3a7bc0', icon: '/guild/penguin.png' },
    ],
    icons: { ico: '/brand/alliance/favicon.ico' },
  });
  await w.addSpace('cat', C_HOST, GUILD2);
  for (const id of [OWNER, ALICE, BOB, CAROL, DAVE]) w.setMember(GUILD, id, { roles: [] , name: 'N' + id.slice(-1) });
  w.setMember(GUILD2, OWNER, { roles: [] });
  w.setMember(GUILD2, ALICE, { roles: [] });
  return w;
}

/** 建立一個開放中的活動（含獎品） */
export async function openEvent(w: World, host: string, prizes: [string, string, number][] = [['A', 'A賞', 1], ['B', 'B賞', 2], ['C', 'C賞', 3]], extra: Record<string, unknown> = {}) {
  const r = await w.as(host, OWNER, 'event.create', {
    name: '測試活動', description: '說明', startAt: new Date(w.now - 3600e3).toISOString(), endAt: new Date(w.now + 86400e3).toISOString(), openNow: true, ...extra,
  });
  if (!r.ok) throw new Error('create failed: ' + r.error);
  const eventId = r.data.eventId as string;
  for (const [tier, name, remaining] of prizes) {
    const s = await w.as(host, OWNER, 'prize.save', { eventId, tier, name, remaining });
    if (!s.ok) throw new Error('prize failed: ' + s.error);
  }
  return eventId;
}

let reqSeq = 0;
export const rid = () => 'req-' + (++reqSeq).toString().padStart(8, '0');
