/* ------------------------------------------------------------------ */
/* 活動外觀規格：每個部位的尺寸、版型與給 AI 的提示詞。                    */
/* 預設風格也照這份規格畫，所以預設圖本身就是範本。                         */
/* ------------------------------------------------------------------ */

export type ThemeKey = 'boxNet' | 'ticket' | 'seal' | 'posterHead' | 'boardBg';
export type Theme = Partial<Record<ThemeKey, string>>;

/** 籤箱尺寸（3D 單位），與 physics.ts 的 BOX 相同 */
export const BOX_DIM = { w: 2.4, h: 1.7, d: 1.7, hole: 0.42 };
/** 展開圖每單位多少像素 */
export const NET_PX = 400;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 展開圖（十字形）：上排頂面；中排 左側｜正面｜右側｜背面；下排底面 */
export function netLayout(scale = 1) {
  const W = BOX_DIM.w * NET_PX * scale;
  const H = BOX_DIM.h * NET_PX * scale;
  const D = BOX_DIM.d * NET_PX * scale;
  const width = 2 * D + 2 * W;
  const height = 2 * D + H;
  const faces: Record<'top' | 'left' | 'front' | 'right' | 'back' | 'bottom', Rect> = {
    top: { x: D, y: 0, w: W, h: D },
    left: { x: 0, y: D, w: D, h: H },
    front: { x: D, y: D, w: W, h: H },
    right: { x: D + W, y: D, w: D, h: H },
    back: { x: 2 * D + W, y: D, w: W, h: H },
    bottom: { x: D, y: D + H, w: W, h: D },
  };
  const holeR = BOX_DIM.hole * NET_PX * scale;
  // 正面建議的透明窗（可看到箱內的籤）
  const win = { x: faces.front.x + 0.07 * W, y: faces.front.y + 0.28 * H, w: 0.86 * W, h: 0.52 * H };
  return { width, height, faces, holeR, win };
}

export type FaceName = keyof ReturnType<typeof netLayout>['faces'];

export interface AssetSpec {
  key: ThemeKey;
  label: string;
  where: string;
  width: number;
  height: number;
  format: string;
  notes: string[];
  /** 給 AI 生圖用的提示詞（{event} 會換成活動名稱） */
  prompt: string;
  /** 3D 使用：圖床必須允許跨網域讀取 */
  webgl?: boolean;
}

const net = netLayout();

export const ASSET_SPECS: AssetSpec[] = [
  {
    key: 'boxNet',
    label: '籤箱展開圖',
    where: '活動頁的 3D 籤箱',
    width: net.width,
    height: net.height,
    format: 'PNG（正面要開窗就用透明背景）',
    webgl: true,
    notes: [
      `十字形展開：上排是頂面，中排由左到右是 左側｜正面｜右側｜背面，下排是底面`,
      `每一面的尺寸：正面／背面 ${net.faces.front.w}×${net.faces.front.h}，左右側 ${net.faces.left.w}×${net.faces.left.h}，頂面／底面 ${net.faces.top.w}×${net.faces.top.h}`,
      `頂面正中央是直徑 ${Math.round(net.holeR * 2)}px 的抽籤孔，那裡的圖不會顯示`,
      '正面想看到箱子裡的籤：把窗戶的區域做成透明（範本上的虛線框是建議位置）',
      '十字形以外的區域不會用到，可以留白',
    ],
    prompt:
      '請依照附上的展開圖範本，設計一個「{event}」主題的一番賞抽籤紙箱印刷圖。' +
      '保持完全相同的畫布尺寸與每一面的位置：上排頂面、中排由左到右為左側、正面、右側、背面，下排底面。' +
      '每一面都要是正立的，相鄰的面圖案可以在摺線處連續。正面上方放大大的活動標題，正面中間的虛線框區域保持透明（之後會看到箱子裡的籤）。' +
      '頂面中央的圓形是抽籤孔，不要放重要內容。風格：日本一番賞店頭紙箱、印刷質感、鮮明的配色。不要有任何範本上的輔助線或文字說明。',
  },
  {
    key: 'ticket',
    label: '籤面',
    where: '籤箱裡的每一張籤',
    width: 680,
    height: 440,
    format: 'PNG 或 JPG',
    webgl: true,
    notes: ['所有籤都用同一張圖，正反面相同', '籤在畫面上很小，用大色塊與簡單圖案會比細節清楚', '中間有一條摺線的設計會更像真的籤'],
    prompt:
      '設計一張「{event}」一番賞的籤紙正面圖，尺寸 680×440 像素，橫式。' +
      '風格是摺起來的紙籤：大面積的單一底色、一條醒目的斜向色帶或花紋、中央一條垂直的摺線。' +
      '不要放文字，不要放獎項資訊，圖縮小到 3 公分寬也要看得清楚。',
  },
  {
    key: 'seal',
    label: '開籤封條',
    where: '抽完後要撕開的封條',
    width: 680,
    height: 440,
    format: 'PNG 或 JPG',
    notes: ['使用者會把這張往左撕開，看到底下的結果', '右側 1/4 是手指抓的地方，可以畫撕開的提示或箭頭'],
    prompt:
      '設計一張「{event}」一番賞的封條圖，尺寸 680×440 像素，橫式。' +
      '看起來像要撕開的紙封條：印刷紙質感、活動的主題圖案、右側邊緣有「撕開」的鋸齒或箭頭提示。不要放獎項資訊。',
  },
  {
    key: 'posterHead',
    label: '海報標題區',
    where: '獎品海報最上方的主視覺',
    width: 2400,
    height: 800,
    format: 'PNG 或 JPG',
    notes: ['整張圖會直接當作海報的標題區，請自行把活動名稱放進圖裡', '手機上會等比縮小，重要文字不要太靠邊（左右各留 5%）'],
    prompt:
      '設計「{event}」一番賞獎品海報的標題橫幅，尺寸 2400×800 像素。' +
      '日本一番賞店頭海報風格：超大的標題文字「{event}」、「一番賞」字樣、主題插圖、強烈的印刷配色與網點質感。左右各留 5% 不放重要文字。',
  },
  {
    key: 'boardBg',
    label: '中獎牆背景',
    where: '貼大家抽到的籤的牆',
    width: 1024,
    height: 1024,
    format: 'JPG（可無縫拼接）',
    notes: ['會重複鋪滿整面牆，請做成上下左右都能無縫拼接的圖', '上面會貼很多籤，背景不要太花，以免看不清楚'],
    prompt:
      '產生一張 1024×1024 像素、上下左右都能無縫拼接的材質圖，作為「{event}」活動的中獎公告牆背景。' +
      '低對比、不搶眼的質感（例如軟木板、布告欄、和紙），可以隱約帶一點主題圖案。',
  },
];

export function specFor(key: ThemeKey): AssetSpec {
  return ASSET_SPECS.find((s) => s.key === key)!;
}

/** 所有提示詞共用的畫風說明 */
export const STYLE_NOTE =
  '畫風：新楓之谷（MapleStory）風格的 2D 遊戲美術，Q 版可愛的角色比例、明亮飽和的配色、乾淨的描邊，' +
  '可以使用楓葉、菇菇、史萊姆等楓之谷常見元素，整體要像楓之谷官方活動的宣傳圖。';

/** 組出完整提示詞：模板＋畫風＋本次獎項（有獎項時列出，讓 AI 把獎品畫進主視覺） */
export function buildPrompt(template: string, eventName: string, prizes: { tier: string; name: string }[] = []): string {
  const parts = [template.replace(/\{event\}/g, eventName || '公會活動'), STYLE_NOTE];
  if (prizes.length) parts.push('本次獎項：' + prizes.map((p) => ` ${p.name}`).join('、') + '。可以把這些獎品的樣子融入畫面。');
  return parts.join('\n');
}

export function promptFor(spec: AssetSpec, eventName: string, prizes: { tier: string; name: string }[] = []): string {
  // 籤紙與封條在開籤前不能透露獎項，所以不帶獎品清單
  const hidePrizes = spec.key === 'ticket' || spec.key === 'seal';
  return buildPrompt(spec.prompt, eventName, hidePrizes ? [] : prizes);
}

/** 活動封面：活動一覽的票根與活動頁標題旁都會用到（直式 3:4） */
export const COVER_SPEC = {
  width: 900,
  height: 1200,
  note: '直式 3:4（900×1200 以上），JPG 或 PNG。活動一覽會縮成小張，重要的字與圖請放大、置中。',
  prompt:
    '設計一張「{event}」的一番賞海報風格封面，尺寸 900×1200 像素，直式 3:4。' +
    '日本一番賞店頭海報風格：上方超大的標題「{event}」與「一番賞」字樣、中間是主題插圖或獎品主視覺、' +
    '強烈的紅黃藍印刷配色、網點與舊紙質感、邊框裝飾。文字與主體集中在中間 80% 範圍內，縮小成小圖時仍清楚可讀。',
};