/* ------------------------------------------------------------------ */
/* 特效廣播的文字排版：框裡是固定的四行格子（第一行名字、二到四行留言）。 */
/* 用「寬度單位」算：中文、全形、表情 5 單位（1em），英數半形 3 單位（0.6em，*/
/* 用等寬字型才不會超出），一行 40 單位＝8 個中文字或 13 個英數字。          */
/* 後端 Events.js 的 wrapBroadcast_ 用同一套規則檢查。                   */
/* ------------------------------------------------------------------ */

export const BCAST_LINE_UNITS = 40;
export const BCAST_MSG_LINES = 3;

/* 一個「字」＝使用者看到的一個字（grapheme）：❤️、👨‍👩‍👧、🇹🇼、1️⃣ 這類多個碼位組成的 emoji 算一個字 */
const SEG = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
export function graphemes(text: string): string[] {
  return SEG ? Array.from(SEG.segment(text), (s) => s.segment) : Array.from(text);
}

/** 字裡有任一碼位 > 0xff 就是寬字（5 單位） */
export function charUnits(ch: string): number {
  for (const c of ch) if ((c.codePointAt(0) || 0) > 0xff) return 5;
  return 3;
}

/** 彩色 emoji：字型畫出來比 1em 寬，顯示時要縮小塞進格子 */
export function isEmoji(ch: string): boolean {
  return charUnits(ch) > 3 && /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u.test(ch);
}

/** 整理留言：統一換行、去掉每行頭尾空白與連續空白、去掉空行 */
export function normalizeMsg(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[^\S\n]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** 切成廣播框裡的行：保留使用者自己的換行，太長的自動折行 */
export function wrapMsg(text: string, max = BCAST_LINE_UNITS): string[] {
  const out: string[] = [];
  normalizeMsg(text)
    .split('\n')
    .forEach((para) => {
      let line = '';
      let w = 0;
      for (const ch of graphemes(para)) {
        const u = charUnits(ch);
        if (w + u > max) {
          out.push(line.trimEnd());
          line = ch === ' ' ? '' : ch;
          w = ch === ' ' ? 0 : u;
        } else {
          line += ch;
          w += u;
        }
      }
      if (line) out.push(line);
    });
  return out;
}

/** 名字太長就截斷加「…」（第一行前面還有賞別徽章，約佔 7 單位） */
export function fitName(name: string, max = BCAST_LINE_UNITS - 7): string {
  const chars = graphemes(name);
  if (chars.reduce((w, ch) => w + charUnits(ch), 0) <= max) return name;
  let w = charUnits('…');
  let s = '';
  for (const ch of chars) {
    w += charUnits(ch);
    if (w > max) break;
    s += ch;
  }
  return s + '…';
}