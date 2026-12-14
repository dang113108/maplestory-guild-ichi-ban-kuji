/* 簽章與加密（Web Crypto，Workers 與 Node 都有） */

const te = new TextEncoder();
const td = new TextDecoder();

export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

const hmacKeys = new Map<string, Promise<CryptoKey>>();
function hmacKey(secret: string): Promise<CryptoKey> {
  let k = hmacKeys.get(secret);
  if (!k) {
    k = crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    hmacKeys.set(secret, k);
  }
  return k;
}

export async function hmac(secret: string, data: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), te.encode(data));
  return b64url(new Uint8Array(sig));
}

/** 簽一個 JSON：base64url(payload).base64url(HMAC)；purpose 讓不同用途的簽章不能互換 */
export async function signJson(secret: string, purpose: string, payload: unknown): Promise<string> {
  const body = b64url(te.encode(JSON.stringify(payload)));
  return body + '.' + (await hmac(secret, purpose + '.' + body));
}

export async function verifyJson<T>(secret: string, purpose: string, token: unknown): Promise<T | null> {
  if (typeof token !== 'string' || token.length > 4000) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(parts[1]) as BufferSource, te.encode(purpose + '.' + parts[0]));
  } catch {
    return null; // 格式壞掉（非 base64url）
  }
  if (!ok) return null;
  try {
    return JSON.parse(td.decode(fromB64url(parts[0]))) as T;
  } catch {
    return null;
  }
}

/* ---------------- Discord access token 加密（AES-256-GCM，AAD 綁定空間／使用者／登入） ---------------- */

const aesKeys = new Map<string, Promise<CryptoKey>>();
function aesKey(b64: string): Promise<CryptoKey> {
  let k = aesKeys.get(b64);
  if (!k) {
    const raw = Uint8Array.from(atob(b64.trim()), (c) => c.charCodeAt(0));
    if (raw.length !== 32) throw new Error('TOKEN_ENC_KEY 必須是 32 bytes 的 base64');
    k = crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    aesKeys.set(b64, k);
  }
  return k;
}

export async function encryptToken(keyB64: string, plain: string, aad: string): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, await aesKey(keyB64), te.encode(plain));
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv);
  out.set(new Uint8Array(ct), 12);
  return b64url(out);
}

export async function decryptToken(keyB64: string, enc: string, aad: string): Promise<string | null> {
  try {
    const all = fromB64url(enc);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12), additionalData: te.encode(aad) }, await aesKey(keyB64), all.slice(12));
    return td.decode(pt);
  } catch {
    return null;
  }
}

/** 密碼指紋（SHA-256 前 8 碼 + 長度），只用來診斷兩邊密碼是否相同 */
export async function secretPrint(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(s)));
  return Array.from(d.slice(0, 4), (b) => b.toString(16).padStart(2, '0')).join('') + ':' + s.length;
}

/** 圖片上傳票：與 kuji-img Worker 相同格式（base64url(JSON).base64url(HMAC(body))） */
export async function signUploadTicket(secret: string, payload: unknown): Promise<string> {
  const body = b64url(te.encode(JSON.stringify(payload)));
  return body + '.' + (await hmac(secret, body));
}
