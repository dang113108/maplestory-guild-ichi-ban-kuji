/*
 * 壓測（只對測試環境 penguin-test）。
 *   node loadtest/run.ts seed                 產生 loadtest/seed.sql（假空間、假帳號、三個測試活動）
 *   node loadtest/run.ts draw <活動> [人數] [分散秒數]   同時抽獎並檢查結果
 *   node loadtest/run.ts reset <活動>          清空該活動的抽獎紀錄並放回籤池
 * 測試用密碼放在 LT_SECRETS 指向的 JSON（{ "SESSION_SECRET": "..." }），不進版控。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { signJson } from '../src/crypto.ts';

const HOST = 'penguin-test.common-cats-tail.fyi';
const BASE = process.env.LT_BASE || `https://${HOST}`;
const SID = '0e57e57e-0000-4000-8000-000000000001';
const N_USERS = 300;
const users = Array.from({ length: N_USERS }, (_, i) => String(900000000000000000n + BigInt(i)));
const OWNER_I = 0;
const jti = (i: number) => 'e57' + i.toString(16).padStart(29, '0');
const FAR = 9_000_000_000_000;
const ROLE_T = '900000000000001001';
const ROLE_P = '900000000000001002';

const EVENTS: Record<string, { id: string; quota: number; prizes: [string, number][] }> = {
  // 150 人各抽 1，剛好 150 張
  exact: { id: '0e57e57e-0000-4000-8000-0000000000e1', quota: 1, prizes: [['A', 1], ['B', 9], ['C', 40], ['D', 100]] },
  // 300 人搶 100 張
  rush: { id: '0e57e57e-0000-4000-8000-0000000000e2', quota: 1, prizes: [['A', 1], ['B', 9], ['C', 90]] },
  // 150 人各抽 3，共 600 張
  multi: { id: '0e57e57e-0000-4000-8000-0000000000e3', quota: 3, prizes: [['A', 3], ['B', 47], ['C', 150], ['D', 400]] },
};

function secret(): string {
  const f = process.env.LT_SECRETS;
  if (!f) throw new Error('請設定 LT_SECRETS');
  return JSON.parse(readFileSync(f, 'utf8')).SESSION_SECRET;
}

if (process.argv[2] === 'seed') {
  const now = Date.now();
  const L: string[] = [];
  const cfg = { guildTags: [
    { roleId: ROLE_T, key: 'tavern', label: '小酒館', color: '#b8743a', icon: '/guild/tavern.png' },
    { roleId: ROLE_P, key: 'penguin', label: '企鵝家族', color: '#3f6fa8', icon: '/guild/penguin.png' },
  ] };
  L.push(`INSERT INTO spaces (id, code, host, name, guild_id, client_id, owner_id, config) VALUES ('${SID}', 'test', '${HOST}', '壓測', '900000000000000999', 'none', '${users[OWNER_I]}', '${JSON.stringify(cfg)}');`);
  users.forEach((u, i) => {
    const roles = i % 3 === 0 ? [ROLE_T] : i % 3 === 1 ? [ROLE_P] : [];
    L.push(`INSERT INTO users (space_id, discord_id, name, last_login) VALUES ('${SID}', '${u}', '測試${i}', ${now});`);
    // 身分組確認時間設在很遠的未來：壓測不會去問 Discord（假帳號也問不到）
    L.push(`INSERT INTO sessions (jti, space_id, discord_id, name, created_at, expires_at, roles, roles_checked_at) VALUES ('${jti(i)}', '${SID}', '${u}', '測試${i}', ${now}, ${FAR}, '${JSON.stringify(roles)}', ${FAR});`);
  });
  let seq = 0;
  for (const [key, ev] of Object.entries(EVENTS)) {
    L.push(`INSERT INTO events (id, space_id, seq, name, start_at, end_at, closed, draws_per_user, created_by, created_at) VALUES ('${ev.id}', '${SID}', ${++seq}, '壓測 ${key}', ${now - 3600e3}, ${now + 30 * 86400e3}, 0, ${ev.quota}, '${users[OWNER_I]}', ${now});`);
    ev.prizes.forEach(([t, n], i) => L.push(`INSERT INTO prizes (id, event_id, sort, tier, name, remaining) VALUES ('${ev.id.slice(0, -2)}${key[0]}${i}', '${ev.id}', ${i}, '${t}', '${t}賞', ${n});`));
  }
  writeFileSync(new URL('./seed.sql', import.meta.url), L.join('\n') + '\n');
  console.log('已產生 loadtest/seed.sql');
  process.exit(0);
}

const S = secret();
const cookies = new Map<number, string>();
async function cookie(i: number) {
  if (!cookies.has(i)) cookies.set(i, '__Host-kuji=' + (await signJson(S, 'sess', { v: 1, jti: jti(i), sid: SID, exp: FAR })));
  return cookies.get(i)!;
}

type R = { ok: boolean; code?: string; data?: any; error?: string; status?: number };
async function api(i: number, action: string, payload: unknown): Promise<R> {
  try {
    const res = await fetch(BASE + '/api', {
      method: 'POST',
      headers: { Origin: `https://${HOST}`, Cookie: await cookie(i), 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, payload }),
    });
    const text = await res.text();
    try {
      return { ...(JSON.parse(text) as R), status: res.status };
    } catch {
      const m = text.match(/<title>([^<]*)<\/title>/i); return { ok: false, code: 'HTTP_' + res.status, error: m ? m[1].trim() : text.slice(0, 120), status: res.status };
    }
  } catch (e) {
    return { ok: false, code: 'NETWORK', error: String(e) };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const retryCodes: Record<string, number> = {};
const RETRY = new Set(['OVERLOADED', 'BUSY', 'NETWORK', 'HTTP_500', 'HTTP_502', 'HTTP_503', 'HTTP_429']);

/** 和前端一樣：人多時用同一個 reqId 自動重試 */
async function drawWithRetry(i: number, eventId: string, reqId: string) {
  const t0 = Date.now();
  let tries = 0;
  for (;;) {
    tries++;
    const r = await api(i, 'event.draw', { eventId, reqId });
    if (!r.ok) retryCodes[String(r.code) + (r.error ? ' ' + r.error.slice(0, 40) : '')] = (retryCodes[String(r.code) + (r.error ? ' ' + r.error.slice(0, 40) : '')] || 0) + 1;
    if (r.ok || !RETRY.has(String(r.code)) || tries >= 8) return { r, ms: Date.now() - t0, tries };
    await sleep(800 + Math.random() * 1500);
  }
}

const pct = (a: number[], p: number) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((a.length * p) / 100))];

const [, , mode, evKey, nArg, spreadArg] = process.argv;
const ev = EVENTS[evKey];
if (!ev) throw new Error('活動：' + Object.keys(EVENTS).join(' / '));

if (mode === 'reset') {
  const r = await api(OWNER_I, 'draws.reset', { eventId: ev.id, restock: true });
  console.log(r.ok ? `已重設，剩餘 ${r.data.prizes.map((p: any) => p.remaining).join('/')}` : r);
} else if (mode === 'ping') {
  for (let k = 0; k < 5; k++) { const t = Date.now(); const r = await api(OWNER_I, 'event.get', { eventId: ev.id }); console.log('event.get', Date.now() - t, 'ms', r.ok); }
  for (let k = 0; k < 3; k++) { const t = Date.now(); const r = await api(OWNER_I, 'event.draw', { eventId: ev.id, reqId: 'ping-' + Date.now() + k }); console.log('event.draw', Date.now() - t, 'ms', r.ok || r.code); }
} else if (mode === 'draw') {
  const n = Number(nArg || (evKey === 'rush' ? 300 : 150));
  const spread = Number(spreadArg || 0) * 1000;
  const runId = Date.now().toString(36);
  const jobs: Promise<{ r: R; ms: number; tries: number; i: number; k: number }>[] = [];
  const t0 = Date.now();
  for (let i = 1; i <= Math.min(n, N_USERS - 1); i++) {
    for (let k = 0; k < ev.quota; k++) {
      const delay = Math.random() * spread + k * 300;
      jobs.push(sleep(delay).then(() => drawWithRetry(i, ev.id, `lt-${runId}-${i}-${k}`)).then((x) => ({ ...x, i, k })));
    }
  }
  const out = await Promise.all(jobs);
  const wall = Date.now() - t0;
  const codes: Record<string, number> = {};
  for (const o of out) codes[o.r.ok ? 'ok' : String(o.r.code)] = (codes[o.r.ok ? 'ok' : String(o.r.code)] || 0) + 1;
  const ms = out.map((o) => o.ms);
  console.log(`請求 ${out.length}，總時間 ${(wall / 1000).toFixed(1)}s`);
  console.log('結果', codes);
  console.log('過程中的錯誤（含重試）', retryCodes);
  console.log(`每人等待 p50 ${pct(ms, 50)}ms  p95 ${pct(ms, 95)}ms  最久 ${Math.max(...ms)}ms  重試過的 ${out.filter((o) => o.tries > 1).length}`);
  const errs = out.filter((o) => !o.r.ok && !['SOLD_OUT', 'ALREADY_DRAWN'].includes(String(o.r.code)));
  if (errs.length) console.log('錯誤範例', errs.slice(0, 3).map((o) => `${o.r.code} ${o.r.error}`));

  // 對帳：獎品剩餘 + 抽獎筆數 = 原始總數；每人不超過可抽次數；中獎牆與紀錄一致
  const a = await api(OWNER_I, 'event.adminData', { eventId: ev.id });
  if (!a.ok) throw new Error('adminData ' + a.error);
  const totalStart = ev.prizes.reduce((s, [, x]) => s + x, 0);
  const remaining = a.data.prizes.reduce((s: number, p: any) => s + p.remaining, 0);
  const draws = a.data.draws.length;
  const per: Record<string, number> = {};
  for (const d of a.data.draws) per[d.discordId] = (per[d.discordId] || 0) + 1;
  const over = Object.values(per).filter((x) => x > ev.quota).length;
  const okDraws = new Set(out.filter((o) => o.r.ok).map((o) => o.r.data.draw.id));
  const ghost = a.data.draws.filter((d: any) => !okDraws.has(d.id)).length;
  console.log(`對帳：原始 ${totalStart} = 剩餘 ${remaining} + 抽出 ${draws} → ${remaining + draws === totalStart ? 'OK' : '不符！'}`);
  console.log(`超過可抽次數的人：${over}　沒有回應給使用者的幽靈紀錄：${ghost}　負庫存：${a.data.prizes.some((p: any) => p.remaining < 0) ? '有！' : '無'}`);
  const byTier: Record<string, number> = {};
  for (const d of a.data.draws) byTier[d.tier] = (byTier[d.tier] || 0) + 1;
  console.log('各賞抽出', byTier);
} else {
  throw new Error('模式：draw / reset / seed');
}
