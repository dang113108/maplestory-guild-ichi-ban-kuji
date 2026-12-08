/* 共用：錯誤、輸入驗證、小工具 */

export class ApiError extends Error {
  code: string;
  reason?: string;
  constructor(code: string, message: string, reason?: string) {
    super(message);
    this.code = code;
    this.reason = reason;
  }
}

export const err = (code: string, message: string, reason?: string) => new ApiError(code, message, reason);

export const DISCORD_ID_RE = /^\d{15,21}$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const REQ_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export const LIMITS = {
  name: 60, tier: 20, prizeName: 100, description: 1000, url: 500, roleLabel: 40, reason: 200,
  maxRoles: 20, maxPrizes: 100, maxRemaining: 100000, maxDraws: 100,
};

/** 移除控制字元、零寬字元與雙向文字控制字元（避免名稱偽裝） */
export function cleanText(v: unknown): string {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F؜​-‏‪-‮⁠-⁩﻿]/g, '')
    .trim();
}

export function str(v: unknown, max: number, label: string, optional = false): string {
  const s = cleanText(v);
  if (!s && !optional) throw err('BAD_REQUEST', '請填寫' + label);
  if (s.length > max) throw err('BAD_REQUEST', `${label}太長了（最多 ${max} 字）`);
  return s;
}

export function int(v: unknown, min: number, max: number, label: string): number {
  const n = v as number;
  if (typeof v !== 'number' || !Number.isFinite(n) || Math.floor(n) !== n || n < min || n > max) {
    throw err('BAD_REQUEST', `${label}必須是 ${min}～${max} 的整數`);
  }
  return n;
}

export function url(v: unknown, label: string): string {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (s.length > LIMITS.url || !/^https:\/\/[^\s"'<>\\]+$/i.test(s)) throw err('BAD_REQUEST', label + '必須是 https 開頭的網址');
  return s;
}

/** 日期 → UTC 毫秒 */
export function dateMs(v: unknown, label: string): number {
  const t = new Date(String(v || '')).getTime();
  if (Number.isNaN(t)) throw err('BAD_REQUEST', '請填寫正確的' + label);
  return t;
}

export const clip = (s: unknown, max: number) => String(s == null ? '' : s).slice(0, max);
export const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : '');
export const uuid = () => crypto.randomUUID();

export function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 非負 52 位元密碼學亂數（抽獎用；不經過 JS 32 位元位元運算） */
export function random52(): number {
  const a = new Uint32Array(2);
  crypto.getRandomValues(a);
  return (a[0] % 0x100000) * 0x100000000 + a[1];
}

export function parseJson<T>(s: unknown, fallback: T): T {
  try {
    const v = JSON.parse(String(s || ''));
    return v == null ? fallback : (v as T);
  } catch {
    return fallback;
  }
}

export const bool = (v: unknown) => v === 1 || v === true;
