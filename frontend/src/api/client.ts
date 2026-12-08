import { CONFIG } from '../config';
import { withRetry } from './retry';
import { IS_APP } from '../space';

export { onRetryWaiting } from './retry';

const TOKEN_KEY = 'kuji_session';
const STATE_KEY = 'kuji_oauth_state';
const RETURN_KEY = 'kuji_return_hash';
const RETRY_KEY = 'kuji_consent_retry';

/** 導回網址：目前頁面去掉 query、hash 與 index.html，需與 Discord 後台登記的一致 */
export const REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, '');

export class ApiError extends Error {
  code: string;
  /** BUSY／OVERLOADED 的原因：lock、discord、cooldown、user-limit、login-limit、google */
  reason?: string;
  constructor(message: string, code: string, reason?: string) {
    super(message);
    this.code = code;
    this.reason = reason;
  }
}

/** 登入失效（會自動導去登入）或使用者自己取消的錯誤，不需要另外顯示 */
export function isSilentError(e: unknown): boolean {
  const code = (e as ApiError)?.code || '';
  return /^AUTH_/.test(code) || code === 'CANCELLED';
}

export function cancelled(): ApiError {
  return new ApiError('cancelled', 'CANCELLED');
}

/* ---------------- token ---------------- */

/** 開發模式：網址加上 ?mock 就用假後端（正式版這段會被移除） */
const MOCK = import.meta.env.DEV && new URLSearchParams(location.search).has('mock');

export function getToken(): string | null {
  if (MOCK) return 'mock';
  // 新後端：登入憑證在 HttpOnly cookie（JS 讀不到），一律先試，後端說沒登入再顯示登入頁
  if (IS_APP) return 'cookie';
  const t = localStorage.getItem(TOKEN_KEY);
  if (!t) return null;
  try {
    const b64 = t.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
    const json = new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    if (JSON.parse(json).exp < Date.now() + 60_000) return null;
  } catch {
    return null;
  }
  return t;
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

/* ---------------- 登入失效通知 ---------------- */

let onAuthLost: (msg: string) => void = () => {};
export function setAuthLostHandler(fn: (msg: string) => void) {
  onAuthLost = fn;
}

function rememberReturn() {
  if (location.hash && location.hash.length > 2) sessionStorage.setItem(RETURN_KEY, location.hash);
}

/* ---------------- HTTP ---------------- */

async function post<T>(body: unknown): Promise<T> {
  let res: Response;
  try {
    res = IS_APP
      ? await fetch('/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' })
      : await fetch(CONFIG.API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // 避免 CORS 預檢
          body: JSON.stringify(body),
          credentials: 'omit',
        });
  } catch {
    throw new ApiError('連線失敗，請檢查網路後再試', 'NETWORK');
  }
  // Google 過載時會回 HTML 錯誤頁或 429/5xx，而不是我們的 JSON
  const j = await res.json().catch(() => ({ ok: false, error: '人潮擁擠，請稍後再試', code: 'OVERLOADED' }));
  if (j.ok) return j.data as T;
  throw new ApiError(j.error || '發生錯誤', j.code || 'ERROR', j.reason);
}

/** 帶登入憑證呼叫後端；憑證失效時自動登出並記住目前頁面 */
export async function api<T = unknown>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  if (import.meta.env.DEV && MOCK) return (await import('../dev/mock')).mockApi(action, payload) as Promise<T>;
  const token = getToken();
  if (!token) {
    rememberReturn();
    clearToken();
    onAuthLost('請重新登入');
    throw new ApiError('請重新登入', 'AUTH_REQUIRED');
  }
  try {
    return await withRetry(action, () => post<T>(IS_APP ? { action, payload } : { action, payload, token }));
  } catch (e) {
    if (e instanceof ApiError && /^AUTH_/.test(e.code)) {
      rememberReturn();
      clearToken();
      // 新後端第一次進站（還沒登入）直接顯示登入頁，不顯示錯誤訊息
      onAuthLost(IS_APP && e.code === 'AUTH_REQUIRED' ? '' : e.message);
    }
    throw e;
  }
}

export function logoutRemote() {
  if (IS_APP) {
    post({ action: 'logout', payload: {} }).catch(() => {});
    return;
  }
  const t = getToken();
  if (t) post({ action: 'logout', payload: {}, token: t }).catch(() => {});
  clearToken();
}

/* ---------------- Discord OAuth2（authorization code） ---------------- */

export function startLogin(forceConsent = false) {
  if (IS_APP) {
    // 新後端：由 Worker 處理整個 Discord 授權流程，完成後導回原本的頁面
    const back = location.hash && location.hash.length > 2 ? location.hash : '#/';
    location.href = '/auth/login?r=' + encodeURIComponent(back) + (forceConsent ? '&c=1' : '');
    return;
  }
  const st = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  sessionStorage.setItem(STATE_KEY, st);
  rememberReturn();
  const params = new URLSearchParams({
    client_id: CONFIG.DISCORD_CLIENT_ID,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: 'identify guilds.members.read',
    state: st,
    prompt: forceConsent ? 'consent' : 'none',
  });
  location.href = 'https://discord.com/oauth2/authorize?' + params.toString();
}

export type CallbackResult = { kind: 'none' } | { kind: 'redirecting' } | { kind: 'ok' } | { kind: 'error'; message: string };

/** 處理 Discord 導回來的 ?code=...&state=... */
export async function handleOAuthCallback(): Promise<CallbackResult> {
  const q = new URLSearchParams(location.search);
  if (IS_APP) {
    // Worker 登入失敗時導回 /?login_error=訊息#/
    const msg = q.get('login_error');
    if (msg === null) return { kind: 'none' };
    history.replaceState(null, '', location.pathname + (location.hash || '#/'));
    return { kind: 'error', message: msg.slice(0, 100) || '登入失敗，請再試一次' };
  }
  if (!q.has('code') && !q.has('error')) return { kind: 'none' };

  const returnHash = sessionStorage.getItem(RETURN_KEY) || '#/';
  sessionStorage.removeItem(RETURN_KEY);
  history.replaceState(null, '', REDIRECT_URI + returnHash); // 清掉網址上的 code
  const expected = sessionStorage.getItem(STATE_KEY);
  sessionStorage.removeItem(STATE_KEY);

  // prompt=none 失敗（尚未授權、瀏覽器沒登入 Discord 等）→ 改用會顯示畫面的方式重試一次
  if (q.has('error') && q.get('error') !== 'access_denied' && expected && q.get('state') === expected && !sessionStorage.getItem(RETRY_KEY)) {
    sessionStorage.setItem(RETRY_KEY, '1');
    sessionStorage.setItem(RETURN_KEY, returnHash);
    startLogin(true);
    return { kind: 'redirecting' };
  }
  sessionStorage.removeItem(RETRY_KEY);
  if (q.has('error')) return { kind: 'error', message: '已取消 Discord 授權' };
  if (!expected || q.get('state') !== expected) return { kind: 'error', message: '登入驗證失敗，請重新登入' };

  try {
    // 登入人數過多（BUSY）時自動排隊重試；授權碼在被後端用掉之前都還有效
    const data = await withRetry('login', () => post<{ token: string }>({ action: 'login', payload: { code: q.get('code'), redirectUri: REDIRECT_URI } }));
    localStorage.setItem(TOKEN_KEY, data.token);
    return { kind: 'ok' };
  } catch (e) {
    return { kind: 'error', message: (e as Error).message };
  }
}
