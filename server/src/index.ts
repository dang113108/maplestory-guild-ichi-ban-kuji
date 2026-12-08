/* Worker 入口：依 Host 找空間 → /auth、/api、HTML（注入空間設定）、favicon */
import { type Ctx, type Env, type Space, loadSpace } from './context.ts';
import { finishLogin, startLogin } from './auth.ts';
import { handleApi } from './router.ts';

export default {
  async fetch(req: Request, env: Env, ectx: ExecutionContext): Promise<Response> {
    const u = new URL(req.url);
    const space = await loadSpace(env.DB, u.hostname);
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
    return renderHtml(env, space, u);
  },
} satisfies ExportedHandler<Env>;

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
    guildTags: (space.config.guildTags || []).map((g) => ({ key: g.key, label: g.label, color: g.color, icon: g.icon })),
  };
  // JSON 放進 <script> 前跳脫 <，避免被字串裡的 </script> 截斷
  const data = JSON.stringify(pub).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const og = space.config.icons?.og ? `<meta property="og:image" content="${esc(origin + space.config.icons.og)}">` : '';
  const head =
    `<title>${esc(title)}</title>` +
    `<meta property="og:title" content="${esc(title)}">` +
    (space.config.description ? `<meta name="description" content="${esc(space.config.description)}"><meta property="og:description" content="${esc(space.config.description)}">` : '') +
    og +
    `<link rel="icon" href="/favicon.ico" sizes="any"><link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png"><link rel="apple-touch-icon" href="/apple-touch-icon-180.png">` +
    `<script>window.__SPACE__=${data}</script>`;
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
