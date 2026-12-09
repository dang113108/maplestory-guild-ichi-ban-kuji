/**
 * 貓尾草一番賞：圖片上傳與讀取（Cloudflare Worker + R2）
 *
 * POST /upload   Authorization: Bearer <後端簽的上傳票>，body 為圖片本體
 * POST /fetch    Authorization 同上，body {"url":"https://…"}：代抓別站的圖（瀏覽器不能跨網域讀像素），
 *                回傳圖片本體給瀏覽器裁切、壓縮後再走 /upload。不存任何東西。
 * GET  /<key>    讀圖（帶 CORS，3D 貼圖需要；邊緣快取一年）
 *
 * R2 超過免費額度會自動計費、Cloudflare 沒有 R2 的花費上限，
 * 所以這裡自己設硬上限：總容量、每日上傳次數、單檔大小。超過就拒絕，不會產生費用。
 */

const TYPES = {
  'image/webp': 'webp',
  'image/png': 'png',
  'image/jpeg': 'jpg',
};
const KINDS = new Set(['cover', 'prize', 'boxNet', 'ticket', 'seal', 'posterHead', 'boardBg', 'stageBg']);
const LEGACY_USAGE_KEY = '_meta/usage.json';

import { DurableObject } from 'cloudflare:workers';

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const cors = allowed.includes(origin)
      ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' }
      : {};

    if (url.pathname === '/fetch') {
      if (req.method === 'OPTIONS') return new Response(null, { status: allowed.includes(origin) ? 204 : 403, headers: cors });
      if (req.method !== 'POST') return json({ error: '方法不支援' }, 405, cors);
      if (!allowed.includes(origin)) return json({ error: '來源不允許' }, 403, cors);
      try {
        return await fetchRemote(req, env, cors);
      } catch (e) {
        if (e instanceof HttpError) return json({ error: e.message }, e.status, cors);
        console.error(e);
        return json({ error: '讀不到這張圖' }, 502, cors);
      }
    }

    if (url.pathname === '/upload') {
      if (req.method === 'OPTIONS') return new Response(null, { status: allowed.includes(origin) ? 204 : 403, headers: cors });
      if (req.method !== 'POST') return json({ error: '方法不支援' }, 405, cors);
      if (!allowed.includes(origin)) return json({ error: '來源不允許' }, 403, cors);
      try {
        return json(await upload(req, env), 200, cors);
      } catch (e) {
        if (e instanceof HttpError) return json({ error: e.message }, e.status, cors);
        console.error(e);
        return json({ error: '上傳失敗' }, 500, cors);
      }
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serve(req, env, ctx, url);
    return new Response('Not found', { status: 404 });
  },
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });
}

/* ---------------- 上傳 ---------------- */

async function upload(req, env) {
  const ticket = await verifyTicket((req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''), String(env.UPLOAD_SECRET || '').trim());

  const type = (req.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  const ext = TYPES[type];
  if (!ext) throw new HttpError(415, '只接受 WebP、PNG、JPG');

  const maxFile = Number(env.MAX_FILE_BYTES || 5 * 1024 * 1024);
  const declared = Number(req.headers.get('Content-Length') || 0);
  if (declared > maxFile) throw new HttpError(413, `檔案太大（上限 ${Math.round(maxFile / 1024 / 1024)} MB）`);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) throw new HttpError(400, '沒有檔案內容');
  if (bytes.length > maxFile) throw new HttpError(413, `檔案太大（上限 ${Math.round(maxFile / 1024 / 1024)} MB）`);
  if (sniff(bytes) !== type) throw new HttpError(415, '檔案內容不是宣告的圖片格式');

  // 硬上限：先向 Durable Object 預約額度（一次只處理一個請求，大量同時上傳也不會超過），成功才寫入 R2
  const quota = env.QUOTA.get(env.QUOTA.idFromName('global'));
  const r = await quota.reserve({
    bytes: bytes.length,
    user: String(ticket.u),
    maxTotal: Number(env.MAX_TOTAL_BYTES || 5 * 1024 ** 3),
    maxDaily: Number(env.MAX_UPLOADS_PER_DAY || 300),
    maxUserDaily: Number(env.MAX_UPLOADS_PER_USER_DAY || 100),
  });
  if (!r.ok) throw new HttpError(r.status, r.error);

  const key = `e/${safeSeg(ticket.e)}/${ticket.k}/${crypto.randomUUID()}.${ext}`;
  await env.BUCKET.put(key, bytes, {
    httpMetadata: { contentType: type, cacheControl: 'public, max-age=31536000, immutable' },
    customMetadata: { uploader: String(ticket.u), event: String(ticket.e), kind: ticket.k },
  });
  const base = (env.PUBLIC_BASE || new URL(req.url).origin).replace(/\/+$/, '');
  return { url: `${base}/${key}`, bytes: bytes.length };
}

/* ---------------- 代抓別站圖片 ---------------- */

const FETCH_MAX_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const FETCH_MAX_HOPS = 3;
const FETCH_TYPES = new Set(['image/webp', 'image/png', 'image/jpeg', 'image/gif']);
const TOO_BIG = '圖片太大（上限 10 MB），請下載後用「選擇檔案」開啟';

/** 代抓的網址（含每一次轉址）都要過這關：只要一般 https 網站，不碰本站、IP、localhost、非標準埠 */
function checkFetchUrl(u, selfHost) {
  if (u.protocol !== 'https:' || u.username || u.password) throw new HttpError(400, '只接受 https 開頭的圖片網址');
  const h = u.hostname.replace(/\.$/, '').toLowerCase();
  if (h === selfHost) throw new HttpError(400, '這已經是本站的圖片了');
  if ((u.port && u.port !== '443') || !h.includes('.') || h.includes(':') || h.includes('[') || /^[\d.]+$/.test(h) || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    throw new HttpError(400, '這個網址不能代抓，請下載後用「選擇檔案」開啟');
  }
}

async function fetchRemote(req, env, cors) {
  const ticket = await verifyTicket((req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''), String(env.UPLOAD_SECRET || '').trim());
  let target;
  try {
    target = new URL(String((await req.json()).url || ''));
  } catch {
    throw new HttpError(400, '網址格式不正確');
  }
  const selfHost = new URL(req.url).hostname.toLowerCase();
  checkFetchUrl(target, selfHost);

  // 每人每天的代抓次數（同一個額度計數器，不佔上傳次數）
  const quota = env.QUOTA.get(env.QUOTA.idFromName('global'));
  const r = await quota.reserveFetch({ user: String(ticket.u), max: Number(env.MAX_FETCH_PER_USER_DAY || 60) });
  if (!r.ok) throw new HttpError(r.status, r.error);

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    // 轉址自己跟：每一跳都重新檢查網址（不讓別站把我們轉去不該去的地方）
    let res;
    let url = target;
    for (let hop = 0; ; hop++) {
      res = await fetch(url.toString(), { headers: { Accept: 'image/webp,image/png,image/jpeg,image/gif;q=0.9', 'User-Agent': 'Mozilla/5.0 (compatible; kuji-img/1.0)' }, redirect: 'manual', signal: ac.signal }).catch((e) => {
        if (e && e.name === 'AbortError') throw e; // 逾時：外面回 504
        throw new HttpError(502, '連不上那個網站');
      });
      if (res.status < 300 || res.status >= 400) break;
      const loc = res.headers.get('Location');
      if (!loc || hop >= FETCH_MAX_HOPS) throw new HttpError(502, '那個網站轉址太多次');
      try {
        url = new URL(loc, url);
      } catch {
        throw new HttpError(502, '那個網站轉址的網址不正確');
      }
      checkFetchUrl(url, selfHost);
    }
    if (!res.ok) throw new HttpError(502, `那個網站回應 ${res.status}`);
    if (!res.body) throw new HttpError(502, '那個網站沒有回傳內容');
    if (Number(res.headers.get('Content-Length') || 0) > FETCH_MAX_BYTES) throw new HttpError(413, TOO_BIG);
    // 邊讀邊算大小；開頭幾個位元組就先看檔頭，不是圖片馬上停（不信任對方宣告的格式）
    const reader = res.body.getReader();
    const stop = async (status, msg) => {
      await reader.cancel().catch(() => {});
      ac.abort();
      throw new HttpError(status, msg);
    };
    const parts = [];
    let size = 0;
    let type = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > FETCH_MAX_BYTES) await stop(413, TOO_BIG);
      parts.push(value);
      if (!type && size >= 16) {
        const head = parts.length === 1 ? parts[0] : joinParts(parts, size);
        type = sniff(head) || sniffGif(head);
        if (!FETCH_TYPES.has(type)) await stop(415, '這個網址不是圖片（或格式不支援）');
      }
    }
    const bytes = joinParts(parts, size);
    if (!type) type = sniff(bytes) || sniffGif(bytes);
    if (!FETCH_TYPES.has(type)) throw new HttpError(415, '這個網址不是圖片（或格式不支援）');
    return new Response(bytes, { headers: { ...cors, 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e && e.name === 'AbortError') throw new HttpError(504, '那個網站太慢了，請下載後用「選擇檔案」開啟');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function joinParts(parts, size) {
  const out = new Uint8Array(size);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** GIF87a / GIF89a */
function sniffGif(b) {
  return b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61 ? 'image/gif' : '';
}

function safeSeg(s) {
  return String(s).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || '_';
}

/** 看檔頭判斷實際格式，不信任 Content-Type */
function sniff(b) {
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return '';
}

/* ---------------- 上傳票（後端 Upload.js 簽發） ---------------- */

const enc = new TextEncoder();

function b64url(bytes) {
  let s = '';
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s) {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
}

async function verifyTicket(token, secret) {
  if (!secret) throw new HttpError(500, '伺服器尚未設定');
  const [body, sig] = String(token).split('.');
  if (!body || !sig || token.length > 2000) throw new HttpError(401, '缺少上傳票');
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expect = b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body))));
  let p;
  try {
    p = JSON.parse(new TextDecoder().decode(b64urlDecode(body)));
  } catch {
    throw new HttpError(401, '上傳票無效（格式錯誤）');
  }
  if (!timingSafeEqual(expect, sig)) {
    // 指紋只是密碼雜湊的前 8 碼 + 長度，無法反推密碼，用來判斷兩邊密碼是否相同
    const mine = await secretPrint(secret);
    if (p && p.f && p.f !== mine) throw new HttpError(401, `上傳票無效：兩邊密碼不同（後端 ${p.f}，Worker ${mine}）`);
    throw new HttpError(401, `上傳票無效：簽章不符（密碼指紋 ${mine}）`);
  }
  if (p.v !== 1 || !KINDS.has(p.k) || !p.e || !p.u) throw new HttpError(401, '上傳票無效');
  if (!(p.exp > Date.now() / 1000)) throw new HttpError(401, '上傳票已過期，請重新上傳');
  return p;
}

async function secretPrint(s) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  return Array.from(d.slice(0, 4), (x) => x.toString(16).padStart(2, '0')).join('') + ':' + s.length;
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* ---------------- 讀圖 ---------------- */

async function serve(req, env, ctx, url) {
  const key = decodeURIComponent(url.pathname.slice(1));
  if (!/^e\/[A-Za-z0-9_-]+\/[A-Za-z]+\/[0-9a-f-]+\.(webp|png|jpg)$/.test(key)) return new Response('Not found', { status: 404 });

  // 先查邊緣快取，命中就不必讀 R2（省 Class B 讀取次數）
  const cache = caches.default;
  const cacheKey = new Request(url.toString(), { method: 'GET' });
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  const obj = await env.BUCKET.get(key);
  if (!obj) return new Response('Not found', { status: 404 });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('Access-Control-Allow-Origin', '*'); // 3D 貼圖需要跨網域讀取
  headers.set('X-Content-Type-Options', 'nosniff');
  const res = new Response(req.method === 'HEAD' ? null : obj.body, { headers });
  if (req.method === 'GET') ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}

/* ---------------- 用量計數（Durable Object） ---------------- */

/**
 * 全站只有一個實例（idFromName('global')），請求依序處理，計數不會因同時上傳而算錯。
 * 先記帳再寫 R2；寫入失敗也不退額度（寧可少算可用量）。
 */
export class Quota extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.s = await ctx.storage.get('s');
      if (!this.s) {
        // 從舊版存在 R2 的用量檔接續，避免歸零
        let legacy = {};
        try {
          const obj = await env.BUCKET.get(LEGACY_USAGE_KEY);
          if (obj) legacy = await obj.json();
        } catch {
          /* 沒有就從 0 開始 */
        }
        this.s = { totalBytes: Number(legacy.totalBytes) || 0, totalCount: Number(legacy.totalCount) || 0, day: '', todayCount: 0, users: {} };
        await ctx.storage.put('s', this.s);
      }
    });
  }

  async reserve({ bytes, user, maxTotal, maxDaily, maxUserDaily }) {
    const s = this.s;
    const today = new Date().toISOString().slice(0, 10);
    if (s.day !== today) {
      s.day = today;
      s.todayCount = 0;
      s.users = {};
    }
    if (s.totalBytes + bytes > maxTotal) return { ok: false, status: 507, error: '圖片空間已達上限，請聯絡擁有者' };
    if (s.todayCount >= maxDaily) return { ok: false, status: 429, error: '今天的上傳次數已達上限，明天再試' };
    if ((s.users[user] || 0) >= maxUserDaily) return { ok: false, status: 429, error: '你今天的上傳次數已達上限，明天再試' };
    s.totalBytes += bytes;
    s.totalCount += 1;
    s.todayCount += 1;
    s.users[user] = (s.users[user] || 0) + 1;
    await this.ctx.storage.put('s', s);
    return { ok: true };
  }

  async reserveFetch({ user, max }) {
    const s = this.s;
    const today = new Date().toISOString().slice(0, 10);
    if (s.fetchDay !== today) {
      s.fetchDay = today;
      s.fetches = {};
    }
    if ((s.fetches[user] || 0) >= max) return { ok: false, status: 429, error: '你今天代抓圖片的次數已達上限，請下載後用「選擇檔案」開啟' };
    s.fetches[user] = (s.fetches[user] || 0) + 1;
    await this.ctx.storage.put('s', s);
    return { ok: true };
  }
}
