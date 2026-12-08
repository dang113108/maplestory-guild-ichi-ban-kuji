/* Worker 入口：依 Host 找空間 → /auth、/api、HTML（注入空間設定）、favicon */
import { type Ctx, type Env, type Space, loadSpace } from './context.ts';
import { finishLogin, startLogin } from './auth.ts';
import { handleApi } from './router.ts';

/* 空間設定幾乎不會變：放在 Worker 記憶體 60 秒，不必每個請求都查資料庫 */
const SPACE_TTL = 60_000;
const spaceMemo = new Map<string, { at: number; space: Space | null }>();

async function findSpace(env: Env, host: string): Promise<Space | null> {
  const hit = spaceMemo.get(host);
  if (hit && Date.now() - hit.at < SPACE_TTL) return hit.space;
  const space = await loadSpace(env.DB, host);
  spaceMemo.set(host, { at: Date.now(), space });
  return space;
}

export default {
  async fetch(req: Request, env: Env, ectx: ExecutionContext): Promise<Response> {
    const u = new URL(req.url);
    let space: Space | null;
    try {
      space = await findSpace(env, u.hostname);
    } catch (e) {
      // 資料庫暫時不能用：API 回前端看得懂的「人潮擁擠」（會自動重試），不要丟出 HTML 錯誤頁
      console.warn('space lookup failed:', String((e as Error)?.message || e));
      if (u.pathname === '/api') {
        return new Response(JSON.stringify({ ok: false, code: 'OVERLOADED', reason: 'db', error: '人潮擁擠，請稍後再試' }), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }
      return new Response('Service busy, please retry', { status: 503, headers: { 'Retry-After': '3' } });
    }
    if (!space) return new Response('Not found', { status: 404 });
    const ctx: Ctx = {
      env, db: env.DB, space, now: Date.now(), fetch: (i, init) => fetch(i, init),
      cache: (globalThis as unknown as { caches?: { default: Cache } }).caches?.default,
      waitUntil: (p) => ectx.waitUntil(p),
    };

    if (u.pathname === '/api') return handleApi(ctx, req);
    if (u.pathname === '/auth/login' && req.method === 'GET') return startLogin(ctx, req);
    if (u.pathname === '/auth/callback' && req.method === 'GET') return finishLogin(ctx, req);
    if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/auth/')) return new Response('Not found', { status: 404 });

    const icon = iconPath(space, u.pathname);
    if (icon) return env.ASSETS!.fetch(new Request(new URL(icon, u.origin)));
    if (ICON_PATHS.includes(u.pathname)) return new Response('Not found', { status: 404 });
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
    },
  });
}
