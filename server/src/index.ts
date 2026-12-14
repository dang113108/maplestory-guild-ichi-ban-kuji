/* Worker 入口：依 Host 找空間 → /auth、/api、HTML（注入空間設定）、favicon */
import { type Ctx, type Env, type Space, loadSpace } from './context.ts';
import { finishLogin, inMaintenance, MAINTENANCE_MSG, readCookie, SESSION_COOKIE, startLogin } from './auth.ts';
import { handleApi } from './router.ts';
import { handleWs } from './realtime.ts';
import { BUILD } from './version.gen.ts';

// Durable Object 類別要從主模組匯出
export { EventRoom } from './room.ts';

/* 空間設定幾乎不會變：放在 Worker 記憶體 60 秒，不必每個請求都查資料庫 */
const SPACE_TTL = 60_000;
const spaceMemo = new Map<string, { at: number; space: Space | null }>();

/** 資料庫暫時連不上時的備援：同一個機房共用的快取（1 天），沒有直接對外 */
const spaceCacheKey = (host: string) => `https://${host}/__cache/space`;
const edgeCache = () => (globalThis as unknown as { caches?: { default: Cache } }).caches?.default;

async function findSpace(env: Env, host: string, waitUntil?: (p: Promise<unknown>) => void): Promise<Space | null> {
  const hit = spaceMemo.get(host);
  if (hit && Date.now() - hit.at < SPACE_TTL) return hit.space;
  try {
    let space: Space | null;
    try {
      space = await loadSpace(env.DB, host);
    } catch {
      // 偶發的連線問題：稍等再試一次
      await new Promise((r) => setTimeout(r, 300));
      space = await loadSpace(env.DB, host);
    }
    spaceMemo.set(host, { at: Date.now(), space });
    const cache = edgeCache();
    if (space && cache) {
      const res = new Response(JSON.stringify(space), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=86400' } });
      const p = cache.put(spaceCacheKey(host), res).catch(() => {});
      if (waitUntil) waitUntil(p);
    }
    return space;
  } catch (e) {
    // 資料庫連不上：先用之前查過的設定（空間設定幾乎不會變），網頁照常打開
    if (hit?.space) return hit.space;
    const cached = await edgeCache()?.match(spaceCacheKey(host)).catch(() => undefined);
    if (cached) {
      const space = (await cached.json()) as Space;
      spaceMemo.set(host, { at: Date.now() - SPACE_TTL + 10_000, space }); // 10 秒後再試資料庫
      return space;
    }
    throw e;
  }
}

/** 資料庫連不上、也沒有備援時的頁面：說明狀況並自動重新整理 */
const BUSY_HTML =
  '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="5"><title>連線忙碌中</title>' +
  '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#e8eef2;color:#14223a}p{margin:.4em 0;text-align:center}</style></head>' +
  '<body><div><p><b>伺服器忙碌中</b></p><p>5 秒後自動重新整理</p></div></body></html>';

export default {
  async fetch(req: Request, env: Env, ectx: ExecutionContext): Promise<Response> {
    const u = new URL(req.url);
    let space: Space | null;
    try {
      space = await findSpace(env, u.hostname, (p) => ectx.waitUntil(p));
    } catch (e) {
      // 資料庫暫時不能用：API 回前端看得懂的「人潮擁擠」（會自動重試），不要丟出 HTML 錯誤頁
      console.warn('space lookup failed:', String((e as Error)?.message || e));
      if (u.pathname === '/api') {
        return new Response(JSON.stringify({ ok: false, code: 'OVERLOADED', reason: 'db', error: '人潮擁擠，請稍後再試' }), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }
      return new Response(BUSY_HTML, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '5', 'Cache-Control': 'no-store' } });
    }
    if (!space) return new Response('Not found', { status: 404 });
    const ctx: Ctx = {
      env, db: env.DB, space, now: Date.now(), fetch: (i, init) => fetch(i, init),
      cache: (globalThis as unknown as { caches?: { default: Cache } }).caches?.default,
      waitUntil: (p) => ectx.waitUntil(p),
    };

    if (u.pathname === '/api') return handleApi(ctx, req);
    if (u.pathname === '/api/ws') return handleWs(ctx, req);
    // 後端版本（網頁最下方顯示，用來確認是不是最新版）
    if (u.pathname === '/api/version' && req.method === 'GET') {
      return new Response(JSON.stringify(BUILD), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
    }
    if (u.pathname === '/auth/login' && req.method === 'GET') return startLogin(ctx, req);
    if (u.pathname === '/auth/callback' && req.method === 'GET') return finishLogin(ctx, req);
    if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/auth/')) return new Response('Not found', { status: 404 });

    const icon = iconPath(space, u.pathname);
    if (icon) return env.ASSETS!.fetch(new Request(new URL(icon, u.origin)));
    if (ICON_PATHS.includes(u.pathname)) return new Response('Not found', { status: 404 });
    // 維護中、還沒登入：帶 login_error 讓登入頁直接顯示公告（舊版前端也看得到）
    if (inMaintenance(ctx) && req.method === 'GET' && !u.searchParams.has('login_error') && !readCookie(req, SESSION_COOKIE)) {
      return new Response(null, { status: 302, headers: { Location: '/?login_error=' + encodeURIComponent(MAINTENANCE_MSG), 'Cache-Control': 'no-store' } });
    }
    return renderHtml(env, space, u);
  },
} satisfies ExportedHandler<Env>;

const ICON_PATHS = ['/favicon.ico', '/favicon-32.png', '/apple-touch-icon-180.png'];

/** /favicon.ico 等固定路徑 → 這個空間的圖檔 */
function iconPath(space: Space, path: string): string | null {
  const i = space.config.icons || {};
  if (path === '/favicon.ico') return i.ico || null;
  if (path === '/favicon-32.png') return i.png32 || null;
  if (path === '/apple-touch-icon-180.png') return i.png180 || null;
  return null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** 前端只有一個 index.html；依空間換標題、OG、favicon，並注入 window.__SPACE__（只含這個空間的公開設定） */
export function injectSpace(html: string, space: Space, origin: string): string {
  const title = space.config.title || space.name;
  const pub = {
    name: space.name,
    title,
    org: space.config.org || space.name,
    seal: space.config.seal,
    theme: space.config.theme === 'frost' ? 'frost' : 'kraft',
    guildTags: (space.config.guildTags || []).map((g) => ({ key: g.key, label: g.label, color: g.color, icon: g.icon })),
  };
  const themeColor = /^#[0-9a-f]{3,8}$/i.test(space.config.themeColor || '') ? `<meta name="theme-color" content="${space.config.themeColor}">` : '';
  // 放在「資料用」的 <script type="application/json">（不會執行，CSP 不必開 inline script）；跳脫 < 避免被 </script> 截斷
  const data = JSON.stringify(pub).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const og = space.config.icons?.og ? `<meta property="og:image" content="${esc(origin + space.config.icons.og)}">` : '';
  const head =
    `<title>${esc(title)}</title>` +
    `<meta property="og:title" content="${esc(title)}">` +
    (space.config.description ? `<meta name="description" content="${esc(space.config.description)}"><meta property="og:description" content="${esc(space.config.description)}">` : '') +
    og +
    `<link rel="icon" href="/favicon.ico" sizes="any"><link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png"><link rel="apple-touch-icon" href="/apple-touch-icon-180.png">` +
    themeColor +
    `<script type="application/json" id="kuji-space">${data}</script>`;
  if (themeColor) html = html.replace(/<meta name="theme-color"[^>]*>/gi, '');
  return html
    .replace(/<title>[\s\S]*?<\/title>/i, '')
    .replace(/<meta property="og:[^>]*>/gi, '')
    .replace(/<meta name="description"[^>]*>/gi, '')
    .replace(/<link rel="(icon|apple-touch-icon)"[^>]*>/gi, '')
    .replace(/<head>/i, '<head>' + head);
}

async function renderHtml(env: Env, space: Space, u: URL): Promise<Response> {
  const res = await env.ASSETS!.fetch(new Request(new URL('/index.html', u.origin)));
  if (!res.ok) return res;
  const html = injectSpace(await res.text(), space, u.origin);
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // 內容依網域不同：不讓 CDN 跨網域共用
      'Cache-Control': 'no-cache',
      Vary: 'Host',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      // 不讓別的網站用 iframe 嵌入（避免騙點抽獎鈕）
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
      'Strict-Transport-Security': 'max-age=31536000',
    },
  });
}
