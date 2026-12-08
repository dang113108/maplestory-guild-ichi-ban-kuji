/**
 * 貓尾草一番賞：圖片上傳與讀取（Cloudflare Worker + R2）
 *
 * POST /upload   Authorization: Bearer <後端簽的上傳票>，body 為圖片本體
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
const KINDS = new Set(['cover', 'prize', 'boxNet', 'ticket', 'seal', 'posterHead', 'boardBg']);
const USAGE_KEY = '_meta/usage.json';

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const cors = allowed.includes(origin)
      ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' }
      : {};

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

  // 硬上限：總容量、每日次數（用 R2 裡的一個小檔記錄；偶發的同時上傳誤差可接受）
  const usage = await readUsage(env);
  const today = new Date().toISOString().slice(0, 10);
  if (usage.day !== today) {
    usage.day = today;
    usage.todayCount = 0;
  }
  const maxTotal = Number(env.MAX_TOTAL_BYTES || 5 * 1024 ** 3);
  const maxDaily = Number(env.MAX_UPLOADS_PER_DAY || 300);
  if (usage.totalBytes + bytes.length > maxTotal) throw new HttpError(507, '圖片空間已達上限，請聯絡擁有者');
  if (usage.todayCount >= maxDaily) throw new HttpError(429, '今天的上傳次數已達上限，明天再試');

  const key = `e/${safeSeg(ticket.e)}/${ticket.k}/${crypto.randomUUID()}.${ext}`;
  await env.BUCKET.put(key, bytes, {
    httpMetadata: { contentType: type, cacheControl: 'public, max-age=31536000, immutable' },
    customMetadata: { uploader: String(ticket.u), event: String(ticket.e), kind: ticket.k },
  });

  usage.totalBytes += bytes.length;
  usage.totalCount += 1;
  usage.todayCount += 1;
  await env.BUCKET.put(USAGE_KEY, JSON.stringify(usage), { httpMetadata: { contentType: 'application/json' } });

  const base = (env.PUBLIC_BASE || new URL(req.url).origin).replace(/\/+$/, '');
  return { url: `${base}/${key}`, bytes: bytes.length };
}

async function readUsage(env) {
  const obj = await env.BUCKET.get(USAGE_KEY);
  const blank = { totalBytes: 0, totalCount: 0, day: '', todayCount: 0 };
  if (!obj) return blank;
  try {
    return { ...blank, ...(await obj.json()) };
  } catch {
    return blank;
  }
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
