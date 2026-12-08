import type { Status } from '../types';

export const STATUS_LABEL: Record<Status, string> = {
  upcoming: '尚未開始',
  open: '販售中',
  ended: '已結束',
  closed: '已關閉',
};

export function fmtTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString('zh-TW', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function fmtDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

/** ISO → datetime-local 輸入框的值（使用者本地時區） */
export function toLocalInput(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fromLocalInput(v: string): string {
  const d = new Date(v);
  return isNaN(d.getTime()) ? '' : d.toISOString();
}

/** 只允許 https 圖片網址 */
export function safeImg(url?: string): string {
  return /^https:\/\/[^\s"'<>\\]+$/i.test(url || '') ? (url as string) : '';
}

/** 獎項封面：沒設封面但有款式時，用第 1 款的圖 */
export function prizeCover(p: { imageUrl?: string; variants?: { imageUrl: string }[] }): string {
  return safeImg(p.imageUrl) || safeImg(p.variants?.find((v) => safeImg(v.imageUrl))?.imageUrl);
}

/** 字串雜湊 → 0~1，用來讓中獎牆的歪斜角度每次都一樣 */
export function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

/** 賞別顏色：依獎品順序循環使用印刷四色 */
const TIER_COLORS = ['var(--vermilion)', 'var(--indigo)', 'var(--mustard)', 'var(--pine)', 'var(--plum)', 'var(--sky)'];
export function tierColor(index: number): string {
  return TIER_COLORS[((index % TIER_COLORS.length) + TIER_COLORS.length) % TIER_COLORS.length];
}

/** 賞別的代表字：「A賞」→「A」，其他取第一個字 */
export function tierMark(tier: string): string {
  const t = (tier || '').trim();
  const m = t.match(/^[A-Za-z0-9]+/);
  return m ? m[0].toUpperCase() : t.charAt(0) || '?';
}
