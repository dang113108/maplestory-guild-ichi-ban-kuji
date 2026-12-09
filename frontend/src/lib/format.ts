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

/**
 * 抽到的獎品要顯示的名稱：只有一種、抽到才揭曉的獎品可以另外設「抽到時的名稱」（存在唯一那款的名字），
 * 有設就用它，否則用獎品名稱。prizeName 本身不改（比對獎品用）。
 */
export function shownPrizeName(d: { prizeName: string; variantNames?: string[] }, prize?: { variantCount?: number; variants?: unknown[] } | null): string {
  const single = prize ? (prize.variantCount ?? prize.variants?.length ?? 0) === 1 : false;
  return (single && d.variantNames?.length === 1 && d.variantNames[0]) || d.prizeName;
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

/**
 * 名次：1 獎 = 第一個非 SP 的獎（獎品兩種以上才算）、2 獎 = 第二個非 SP 的獎（非 SP 三種以上才算）、
 * SP 賞特效和 2 獎同級（銅色）。SP 賞固定排在最後，所以不影響其他獎的順序與顏色。
 */
export type Rank = 'first' | 'second' | 'sp' | '';
export function prizeRanks(prizes: { sp?: boolean }[]): Rank[] {
  const normals = prizes.filter((p) => !p.sp).length;
  let n = 0;
  return prizes.map((p) => {
    if (p.sp) return 'sp';
    const i = n++;
    return i === 0 && prizes.length > 1 ? 'first' : i === 1 && normals > 2 ? 'second' : '';
  });
}
/** 名次對應的 class：SP 沿用 2 獎的樣式，再加銅色 */
export const RANK_CLASS: Record<Rank, string> = { first: 'is-first', second: 'is-second', sp: 'is-second is-sp', '': '' };
/** 賞別顏色：SP 賞銅色，其他依獎品順序 */
export function prizeColor(prizes: { sp?: boolean }[], index: number): string {
  if (index < 0) return 'var(--ink)';
  return prizes[index]?.sp ? 'var(--bronze)' : tierColor(index);
}

/** 賞別的代表字：「A賞」→「A」，其他取第一個字 */
export function tierMark(tier: string): string {
  const t = (tier || '').trim();
  const m = t.match(/^[A-Za-z0-9]+/);
  return m ? m[0].toUpperCase() : t.charAt(0) || '?';
}

/**
 * 款式數量最多湊得出幾張籤（每張 n 個），規則與後端 variantCapacity_ 相同。
 * 可重複：總數 ÷ n。不重複：最大的 t 使 Σ min(各款, t) ≥ t × n。
 */
export function variantCapacity(counts: number[], n: number, distinct: boolean): number {
  const sum = counts.reduce((s, c) => s + c, 0);
  const max = Math.floor(sum / Math.max(1, n));
  if (!distinct) return max;
  let lo = 0;
  let hi = max;
  while (lo < hi) {
    const t = Math.ceil((lo + hi) / 2);
    if (counts.reduce((s, c) => s + Math.min(c, t), 0) >= t * n) lo = t;
    else hi = t - 1;
  }
  return lo;
}
