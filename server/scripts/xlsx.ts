/*
 * 讀 Google 試算表下載的 .xlsx（只取值，不管格式）。不用外部套件：xlsx = zip 裡的幾個 XML。
 * 回傳 { 工作表名稱: 第一列當欄名的物件陣列 }。日期欄位是 Excel 序號（數字），由呼叫端轉換。
 */
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

type Cell = string | number | boolean;
export type SheetRows = Record<string, Cell>[];

function unzip(buf: Buffer): Map<string, Buffer> {
  // 找 End of Central Directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是 xlsx（找不到 zip 目錄）');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip 目錄損壞');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    if (method !== 0 && method !== 8) throw new Error(`zip 壓縮方式 ${method} 不支援（${name}）`);
    out.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');

/** <si> 或 <is> 裡所有 <t> 的文字接起來（有格式的字會拆成好幾段） */
const texts = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map((m) => decode(m[1] || '')).join('');

const colIndex = (ref: string) => {
  const letters = ref.replace(/\d+/g, '');
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

/**
 * headers：指定工作表的欄名（依欄位位置），不用第一列的標題。
 * GAS 版就是照位置讀的，後來加的欄位第一列不一定有標題。
 */
export function readXlsx(path: string, headers: Record<string, string[]> = {}): Record<string, SheetRows> {
  const files = unzip(readFileSync(path));
  const str = (name: string) => files.get(name)?.toString('utf8') || '';
  const shared = [...str('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]));
  // 工作表名稱 → 檔案
  const rels = new Map([...str('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s[^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const relsAlt = new Map([...str('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s[^>]*?Target="([^"]+)"[^>]*?Id="([^"]+)"/g)].map((m) => [m[2], m[1]]));
  const out: Record<string, SheetRows> = {};
  // 屬性順序不固定：整個 <sheet …> 抓出來再各自找 name、r:id
  for (const tag of str('xl/workbook.xml').match(/<sheet\s[^>]*>/g) || []) {
    const m = [tag, /\sname="([^"]+)"/.exec(tag)?.[1] ?? '', /\sr:id="([^"]+)"/.exec(tag)?.[1] ?? ''];
    if (!m[1] || !m[2]) continue;
    const target = rels.get(m[2]) || relsAlt.get(m[2]);
    if (!target) continue;
    const file = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
    const grid: Cell[][] = [];
    for (const row of str(file).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: Cell[] = [];
      for (const c of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1];
        const body = c[2] || '';
        const ref = /\sr="([A-Z]+\d+)"/.exec(attrs)?.[1];
        const t = /\st="([^"]+)"/.exec(attrs)?.[1] || 'n';
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let val: Cell = '';
        if (t === 's') val = shared[Number(v)] ?? '';
        else if (t === 'inlineStr') val = texts(body);
        else if (t === 'str' || t === 'e') val = v === undefined ? '' : decode(v);
        else if (t === 'b') val = v === '1';
        else val = v === undefined || !Number.isFinite(Number(v)) ? (v ?? '') : Number(v);
        cells[ref ? colIndex(ref) : cells.length] = val;
      }
      grid.push(cells);
    }
    const head = headers[decode(m[1])] || (grid[0] || []).map((h) => String(h ?? ''));
    out[decode(m[1])] = grid
      .slice(1)
      .filter((r) => r.some((x) => x !== '' && x !== undefined))
      .map((r) => Object.fromEntries(head.map((h, j) => [h, r[j] ?? ''])));
  }
  return out;
}
