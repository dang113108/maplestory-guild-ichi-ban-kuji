/*
 * 加抽祝賀訊息（每個活動自訂）。
 * 這個檔案前後端共用：frontend/src/lib/giftMsg.ts 是一模一樣的副本（測試會比對兩邊內容），改這裡要一起改那裡。
 *
 * 安全：訊息只會當純文字顯示（React 文字節點、canvas 量字），寫進資料庫一律用參數綁定，
 * 所以不會有 SQL／HTML 注入；這裡擋的是版面（長度、換行）與看不見的字元（零寬、改文字方向）。
 */

/** 可以用的變數：{{發放人}} 這樣寫 */
export const GIFT_TOKENS = ['發放人', '抽獎人', '加幾抽', '還能抽', '最大獎'] as const;
export type GiftToken = (typeof GIFT_TOKENS)[number];
export type GiftVars = Record<GiftToken, string>;

export const GIFT_MAX_LINES = 10;
/** 原文最多幾個字（含變數本身的字） */
export const GIFT_MAX_RAW = 60;
/** 名字代入最長時最多幾個字寬：手機寬度下 90 種訊息框有 85 種放得下（放不下的框播放時會避開） */
export const GIFT_MAX_SHOWN = 30;
/** 名字最多顯示幾個字（超過截短加「…」）；最大獎名稱最多幾個字 */
export const GIFT_NAME_MAX = 8;
export const GIFT_TOP_MAX = 4;
/** 預設跟自訂都用時，挑自訂的機率 */
export const GIFT_CUSTOM_WEIGHT = 0.7;

/** 變數代入最長時佔幾個字寬 */
const WORST: GiftVars = {
  發放人: 'あ'.repeat(GIFT_NAME_MAX) + '…',
  抽獎人: 'あ'.repeat(GIFT_NAME_MAX) + '…',
  加幾抽: '100',
  還能抽: '100',
  最大獎: 'あ'.repeat(GIFT_TOP_MAX) + '…',
};

/** off：不要用的預設訊息（原文）；lines：自訂訊息 */
export type GiftMsgs = { off: string[]; lines: string[] };
export const GIFT_DEFAULT_MSGS: GiftMsgs = { off: [], lines: [] };

/** 預設訊息 */
export const GIFT_DEFAULT_LINES = [
  '{{發放人}} 說：這 {{加幾抽}} 抽我請客，衝 {{最大獎}}！',
  '{{發放人}}：{{最大獎}} 還在，再給你 {{加幾抽}} 次機會',
  '{{發放人}}：{{最大獎}} 在等你，{{加幾抽}} 抽拿去',
  '{{發放人}} 偷偷往你的背包塞了 {{加幾抽}} 次抽獎機會',
  '{{發放人}} 撒了一把幸運草，再抽 {{加幾抽}} 次',
  '叮咚～{{發放人}} 寄來 {{加幾抽}} 抽，請簽收',
  '{{發放人}}：運氣不夠？借你 {{加幾抽}} 抽',
  '{{發放人}} 包了個紅包，裡面是 {{加幾抽}} 抽',
  '{{發放人}} 把好運分你 {{加幾抽}} 抽',
  '{{發放人}} 送你 {{加幾抽}} 抽，抽到大獎記得分',
  '{{發放人}}：手氣借你，{{加幾抽}} 抽拿去',
  '{{發放人}} 拍拍你的肩：再抽 {{加幾抽}} 次吧',
  '{{發放人}} 送的 {{加幾抽}} 抽到貨了，歐氣滿滿',
  '{{發放人}}：抽不到別哭，再 {{加幾抽}} 抽',
  '{{發放人}} 加碼！你多了 {{加幾抽}} 抽',
  '{{發放人}} 投餵了 {{加幾抽}} 抽',
  '{{發放人}} 幫你點了 {{加幾抽}} 抽外送',
  '{{發放人}} 說今天是你的日子，{{加幾抽}} 抽給你',
  '{{發放人}} 的祝福到了：多抽 {{加幾抽}} 次',
  '{{發放人}} 默默替你加了 {{加幾抽}} 抽就走了',
  '{{發放人}}：再試 {{加幾抽}} 次，這次一定行',
  '{{發放人}} 幫你的抽數 +{{加幾抽}}',
  '{{發放人}} 又給了你 {{加幾抽}} 次手氣',
];

// 看不見或會擾亂版面的字元：控制字元、格式字元（零寬、改文字方向、Tag 字元）、私用區、單獨的 surrogate、
// 變體選擇器（保留 FE0F：emoji 樣式）、看起來是空白的字（韓文填充字、點字空白、組合用字形連接符）
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u{E0100}-\u{E01EF}\uFE00-\uFE0E\u3164\uFFA0\u115F\u1160\u2800\u034F\u180B-\u180D]/gu;
/** 疊字（同一個字上疊很多組合符號）：最多留 4 個（緬甸文等正常文字最多用到 4 個） */
const STACKED = /(\p{M}{4})\p{M}+/gu;
const ZWJ = '\u200D';
const TOKEN = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** 整理一句：去掉看不見的字元（換行當空白）、連續空白合併、{{ 發放人 }} 寫法統一成 {{發放人}} */
export function cleanGiftLine(input: unknown): string {
  return [...String(input ?? '')]
    .slice(0, 500) // 照字切，不會把 emoji 切成一半
    .join('')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(INVISIBLE, (c) => (c === ZWJ ? c : '')) // 保留 ZWJ：把幾個 emoji 接成一個（👨‍👩‍👧）
    .normalize('NFC')
    .replace(STACKED, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(TOKEN, (_, k: string) => `{{${k.replace(/\s+/g, '')}}}`);
}

/** 字寬（約略，以中文字為 1）：英文字母 0.7，數字、空白、半形符號 0.5 */
export function textUnits(s: string): number {
  let u = 0;
  for (const ch of s) u += /[A-Za-z]/.test(ch) ? 0.7 : /[\u0000-\u00ff\uff61-\uff9f]/.test(ch) ? 0.5 : 1;
  return u;
}

/** 名字代入最長時的字寬 */
export function giftShownUnits(line: string): number {
  return textUnits(renderGift(line, WORST));
}

/** 這句有什麼問題（已整理過的句子）；沒問題回傳空字串 */
export function giftLineError(line: string): string {
  if (!line) return '是空的';
  if ([...line].length > GIFT_MAX_RAW) return `太長了（最多 ${GIFT_MAX_RAW} 字）`;
  for (const m of line.matchAll(TOKEN)) {
    if (!(GIFT_TOKENS as readonly string[]).includes(m[1])) return `沒有「{{${m[1]}}}」這個變數`;
  }
  if (/[{}]/.test(line.replace(TOKEN, ''))) return '大括號要成對：變數請寫成 {{發放人}} 這樣';
  if (giftShownUnits(line) > GIFT_MAX_SHOWN) return '名字很長時會放不下，請縮短一點';
  return '';
}

/** 代入變數 */
export function renderGift(line: string, vars: GiftVars): string {
  return line.replace(TOKEN, (all, k: string) => ((GIFT_TOKENS as readonly string[]).includes(k) ? vars[k as GiftToken] : all));
}

/** 名字太長截短 */
export function clipName(s: string, max = GIFT_NAME_MAX): string {
  const a = [...(s || '')];
  return a.length > max ? a.slice(0, max).join('') + '…' : a.join('');
}

/** 有勾選的預設訊息 */
export function activeDefaults(msgs: GiftMsgs): string[] {
  return GIFT_DEFAULT_LINES.filter((l) => !msgs.off.includes(l));
}

/** 資料庫存的 JSON → 設定（壞掉、沒設定、或什麼都沒勾 = 全部預設） */
export function parseGiftMsgs(raw: unknown): GiftMsgs {
  try {
    const o = (typeof raw === 'string' ? JSON.parse(raw || '{}') : raw) as Partial<GiftMsgs> | null;
    if (!o || typeof o !== 'object') return { off: [], lines: [] };
    // 讀回來也重新整理、檢查、去重（不只靠寫入時的檢查）
    const lines = Array.isArray(o.lines)
      ? [...new Set(o.lines.map((x) => (typeof x === 'string' ? cleanGiftLine(x) : '')))].filter((x) => x && !giftLineError(x)).slice(0, GIFT_MAX_LINES)
      : [];
    const off = Array.isArray(o.off) ? GIFT_DEFAULT_LINES.filter((l) => o.off!.includes(l)) : [];
    return off.length >= GIFT_DEFAULT_LINES.length && !lines.length ? { off: [], lines } : { off, lines };
  } catch {
    return { off: [], lines: [] };
  }
}

/** 實際會用到的句子：自訂、預設各一組。沒有最大獎時跳過提到最大獎的句子；兩組都空就退回全部預設 */
export function giftPool(msgs: GiftMsgs, hasTop: boolean): { custom: string[]; def: string[] } {
  const ok = (l: string) => hasTop || !l.includes('{{最大獎}}');
  const custom = msgs.lines.filter(ok);
  let def = activeDefaults(msgs).filter(ok);
  if (!custom.length && !def.length) def = GIFT_DEFAULT_LINES.filter(ok);
  return { custom, def };
}

/** 從設定裡隨機挑一句（rand 方便測試）：兩組都有時自訂約 7 成 */
export function pickGiftLine(msgs: GiftMsgs, hasTop: boolean, rand = Math.random): string {
  const { custom, def } = giftPool(msgs, hasTop);
  const pool = custom.length && (!def.length || rand() < GIFT_CUSTOM_WEIGHT) ? custom : def;
  return pool[Math.floor(rand() * pool.length)] || GIFT_DEFAULT_LINES[0];
}
