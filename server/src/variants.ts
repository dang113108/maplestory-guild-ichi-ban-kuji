/* 獎項款式（規格：design/prize-variants.md；規則與 GAS 版 backend/core/Models.js 相同） */
import { random52 } from './util.ts';

export const VARIANT_PENDING = '?';
export const VARIANT_LIMITS = { maxVariants: 20, maxPerDraw: 10, variantName: 100 };
const IMG_RE = /^https:\/\/[^\s"'<>\\]+$/i;

export interface Variant {
  id: string;
  imageUrl: string;
  remaining: number;
  teaserUrl?: string;
  name?: string;
}

/** 獎項上跟款式有關的欄位 */
export interface VariantPrize {
  variants: string;
  per_draw: number;
  is_distinct: number;
}

/** 款式 JSON → 陣列；格式不對的略過 */
export function parseVariants(json: unknown): Variant[] {
  let arr: unknown;
  try {
    arr = JSON.parse(String(json || '[]'));
  } catch {
    return [];
  }
  if (!Array.isArray(arr)) return [];
  return (arr as Record<string, unknown>[])
    .filter((v) => v && typeof v.id === 'string' && IMG_RE.test(String(v.imageUrl || '')))
    .map((v) => {
      const out: Variant = { id: v.id as string, imageUrl: String(v.imageUrl), remaining: Math.max(0, Math.floor(Number(v.remaining)) || 0) };
      if (IMG_RE.test(String(v.teaserUrl || ''))) out.teaserUrl = String(v.teaserUrl);
      if (v.name) out.name = String(v.name).slice(0, VARIANT_LIMITS.variantName);
      return out;
    });
}

/** 每張籤給幾個（1～maxPerDraw） */
export const perDraw = (p: { per_draw: number }) => Math.min(VARIANT_LIMITS.maxPerDraw, Math.max(1, Math.floor(Number(p.per_draw)) || 1));

/** 一張籤的多個不能同款（只有每張 2 個以上、有款式時有意義） */
export const isDistinct = (p: { per_draw: number; is_distinct: number }, vs: Variant[]) => !!p.is_distinct && perDraw(p) > 1 && vs.length > 0;

/**
 * 這些款式最多湊得出幾張籤（每張 n 個）。
 * 可重複：總數 ÷ n。不重複：最大的 t 使 Σ min(各款, t) ≥ t × n。
 */
export function variantCapacity(vs: { remaining: number }[], n: number, distinct: boolean): number {
  const sum = vs.reduce((s, v) => s + v.remaining, 0);
  const max = Math.floor(sum / n);
  if (!distinct) return max;
  let lo = 0, hi = max;
  while (lo < hi) {
    const t = Math.ceil((lo + hi) / 2);
    const got = vs.reduce((s, v) => s + Math.min(v.remaining, t), 0);
    if (got >= t * n) lo = t;
    else hi = t - 1;
  }
  return lo;
}

/** 依剩餘數量加權挑一款（都沒剩回傳 -1）；skip 裡的不挑 */
function pickOne(vs: { remaining: number }[], skip?: Set<number>): number {
  let pool = 0;
  vs.forEach((v, i) => { if (!skip?.has(i)) pool += v.remaining; });
  if (pool <= 0) return -1;
  let t = random52() % pool;
  for (let i = 0; i < vs.length; i++) {
    if (skip?.has(i)) continue;
    t -= vs[i].remaining;
    if (t < 0) return i;
  }
  return -1;
}

/**
 * 隨機給 n 個款式（回傳索引，可重複）。可重複：從所有剩下的「個」裡均勻抽 n 個。
 * 不重複：依剩餘數量加權、抽過的不再抽；need = 這次之後還要留幾張籤，抽出來會害後面湊不齊就重抽，
 * 試很多次都不行就給剩最多的 n 款（一定湊得齊）。湊不出來回傳 null。
 */
export function pickVariants(vs: Variant[], n: number, distinct: boolean, need: number): number[] | null {
  if (!distinct) {
    const work = vs.map((v) => ({ remaining: v.remaining }));
    const out: number[] = [];
    for (let k = 0; k < n; k++) {
      const i = pickOne(work);
      if (i < 0) return null;
      work[i].remaining -= 1;
      out.push(i);
    }
    return out;
  }
  const feasible = (idx: number[]) => variantCapacity(vs.map((v, i) => ({ remaining: v.remaining - (idx.includes(i) ? 1 : 0) })), n, true) >= need;
  for (let tries = 0; tries < 30; tries++) {
    const skip = new Set<number>();
    const got: number[] = [];
    for (let j = 0; j < n; j++) {
      const x = pickOne(vs, skip);
      if (x < 0) break;
      skip.add(x);
      got.push(x);
    }
    if (got.length === n && feasible(got)) return got;
  }
  const order = vs.map((_, i) => i).filter((i) => vs[i].remaining > 0).sort((a, b) => vs[b].remaining - vs[a].remaining);
  return order.length >= n ? order.slice(0, n) : null;
}

/** 待挑的籤刪掉但不放回：保留給他的份當作送出，從剩最多的款式扣 count 張（每張 n 個）。回傳新的款式 */
export function consumePending(vs: Variant[], n: number, distinct: boolean, count: number): Variant[] {
  const out = vs.map((v) => ({ ...v }));
  for (let k = 0; k < count; k++) {
    if (distinct) {
      const order = out.map((_, i) => i).filter((i) => out[i].remaining > 0).sort((a, b) => out[b].remaining - out[a].remaining);
      order.slice(0, n).forEach((i) => { out[i].remaining -= 1; });
    } else {
      for (let j = 0; j < n; j++) {
        const i = out.map((_, x) => x).sort((a, b) => out[b].remaining - out[a].remaining)[0];
        if (i === undefined || out[i].remaining <= 0) break;
        out[i].remaining -= 1;
      }
    }
  }
  return out;
}

/** 紀錄上的款式：variant_id 逗號分隔、variant_img 空白分隔 */
export function drawVariantIds(d: { variant_id?: string }): string[] {
  return d.variant_id && d.variant_id !== VARIANT_PENDING ? String(d.variant_id).split(',').filter(Boolean) : [];
}
export function drawVariantImgs(d: { variant_img?: string }): string[] {
  return String(d.variant_img || '').split(/\s+/).filter((u) => IMG_RE.test(u));
}

/** 這個活動所有款式的名字：{ variantId: name } */
export function variantNames(prizeRows: { variants?: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of prizeRows) for (const v of parseVariants(p.variants)) if (v.name) out[v.id] = v.name;
  return out;
}
