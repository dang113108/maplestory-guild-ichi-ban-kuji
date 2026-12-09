/* ------------------------------------------------------------------ */
import { SPACE } from '../space';
/* 活動外觀規格：每個部位的尺寸、版型與給 AI 的提示詞。                    */
/* 預設風格也照這份規格畫，所以預設圖本身就是範本。                         */
/* ------------------------------------------------------------------ */

export type ThemeKey = 'boxNet' | 'ticket' | 'seal' | 'posterHead' | 'boardBg' | 'stageBg';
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
  /** 提示詞模板：{event} 活動名稱、{size} 尺寸、{window} 正面透明窗說明 */
  prompt: string;
  /** 3D 使用：圖床必須允許跨網域讀取 */
  webgl?: boolean;
}

const net = netLayout();

export const ASSET_SPECS: AssetSpec[] = [
  {
    key: 'boxNet',
    label: '籤箱展開圖',
    where: '3D 籤箱',
    width: net.width,
    height: net.height,
    format: 'PNG',
    webgl: true,
    notes: [
      '上排頂面；中排 左側｜正面｜右側｜背面；下排底面',
      `正面／背面 ${net.faces.front.w}×${net.faces.front.h}、左右側 ${net.faces.left.w}×${net.faces.left.h}、頂面／底面 ${net.faces.top.w}×${net.faces.top.h}`,
      `頂面中央直徑 ${Math.round(net.holeR * 2)}px 是抽籤孔`,
      '正面透明窗：該區域透明就能看到箱內的籤',
    ],
    prompt:
      '請依照附上的展開圖範本，設計「{event}」的抽籤紙箱印刷圖，畫布尺寸 {size}。' +
      '保持每一面的位置不變：上排頂面；中排由左到右為左側、正面、右側、背面；下排底面。每一面都要正立，相鄰面的圖案可在摺線處連續。' +
      '正面上方放活動標題「{event}」。頂面中央的圓形是抽籤孔，不要放重要內容。不要畫出範本上的輔助線與說明文字。{window}',
  },
  {
    key: 'ticket',
    label: '籤面',
    where: '箱內每一張籤',
    width: 680,
    height: 440,
    format: 'PNG 或 JPG',
    webgl: true,
    notes: ['所有籤共用、正反面相同', '畫面上很小，用大色塊與簡單圖案'],
    prompt:
      '設計「{event}」抽籤活動的籤紙圖，尺寸 {size}，橫式。' +
      '摺起來的紙籤：大面積單一底色、一條醒目的色帶或花紋、中央一條垂直摺線。不要文字，縮小到 3 公分寬也要清楚。',
  },
  {
    key: 'seal',
    label: '開籤封條',
    where: '開籤時撕開的封條',
    width: 680,
    height: 440,
    format: 'PNG 或 JPG',
    notes: ['往左撕開', '右側 1/4 是手指抓的地方'],
    prompt:
      '設計「{event}」抽籤活動的封條圖，尺寸 {size}，橫式。' +
      '看起來像要撕開的紙封條，帶活動主題圖案，右側邊緣有鋸齒或箭頭提示「撕開」。不要透露任何獎項。',
  },
  {
    key: 'posterHead',
    label: '海報標題區',
    where: '獎品海報最上方',
    width: 2400,
    height: 800,
    format: 'PNG 或 JPG',
    notes: ['活動名稱請放進圖裡', '左右各留 5% 不放重要文字'],
    prompt:
      '設計「{event}」獎品海報的標題橫幅，尺寸 {size}。' +
      `大標題「{event}」、副標「${SPACE.name} × 新楓之谷：經典版」、主題插圖。左右各留 5% 不放重要文字。`,
  },
  {
    key: 'stageBg',
    label: '籤箱背景',
    where: '抽籤區（籤箱後面）',
    width: 1600,
    height: 1000,
    format: 'JPG 或 PNG',
    notes: ['中央是籤箱的位置，會被擋住', '依螢幕寬度裁切，四邊可能被切掉約 10%', '背景不要太花，籤箱要看得清楚'],
    prompt:
      '設計「{event}」抽籤區的背景圖，尺寸 {size}，橫式。這是一個 3D 抽籤紙箱後面的場景（像舞台、櫃台或桌面加背景牆）。' +
      '畫面中央（左右 25%～75%、上下 25%～85%）會被籤箱擋住：這一塊保持乾淨、偏亮、低對比，主題元素放在四周。' +
      '四邊可能被裁切約 10%，重要元素不要貼邊。不要畫出箱子，不要文字。',
  },
  {
    key: 'boardBg',
    label: '中獎牆背景',
    where: '中獎牆',
    width: 1024,
    height: 1024,
    format: 'JPG',
    notes: ['會重複鋪滿，需可無縫拼接', '背景不要太花'],
    prompt:
      '產生 {size}、上下左右可無縫拼接的材質圖，作為「{event}」的中獎公告牆背景。' +
      '低對比、不搶眼（例如木板、布告欄、紙張），隱約帶一點主題圖案。不要文字。',
  },
];

export function specFor(key: ThemeKey): AssetSpec {
  return ASSET_SPECS.find((s) => s.key === key)!;
}

/* ---------------- 提示詞 ---------------- */

export interface PrizeRef {
  tier: string;
  name: string;
}

/** 風格組合的各個維度；每個活動抽一組，所有素材共用，讓同一活動風格一致、不同活動各有特色 */
export const STYLE_AXES: { key: string; label: string; options: string[] }[] = [
  {
    key: 'scene',
    label: '場景',
    options: [
      '維多利亞島的楓葉森林', '弓箭手村的樹屋與藤蔓', '魔法森林的發光蘑菇', '天空之城的雲朵浮島',
      '冰原雪域的雪花與冰晶', '勇士之部落的岩山與營火', '玩具城的積木與時鐘塔', '海邊港口的帆船與燈塔',
      '墮落城市的霓虹巷弄', '螞蟻廣場的地下洞窟', '神木村的巨樹與龍蛋', '水世界的珊瑚與泡泡',
      '桃花仙境的竹林與燈籠', '納希沙漠的綠洲與駱駝', '時間神殿的星空迴廊', '楓之島的新手海灘',
      '夜晚的公會廣場與煙火', '下雪的聖誕村莊', '秋天的豐收市集', '萬聖夜的南瓜森林',
    ],
  },
  {
    key: 'palette',
    label: '配色',
    options: [
      '楓葉紅＋奶油白＋金黃', '薄荷綠＋天空藍＋白', '夜空深藍＋星光金＋紫', '櫻花粉＋奶茶色＋可可棕',
      '南瓜橘＋葡萄紫＋黑', '雪白＋冰藍＋銀', '檸檬黃＋湖水綠＋白', '酒紅＋墨綠＋金',
      '珊瑚粉＋海軍藍＋米白', '抹茶綠＋紅豆紫＋米色', '復古三原色（紅黃藍）', '黑白＋單一亮紅點綴',
      '馬卡龍粉彩（粉紫綠黃）', '霓虹粉＋電光藍＋深紫', '大地色（土黃、赭紅、橄欖綠）', '琥珀橘＋深咖啡＋奶油',
    ],
  },
  {
    key: 'layout',
    label: '構圖',
    options: [
      '置中對稱，主角在正中央', '斜角動態，角色從左下躍向右上', '上下分欄，上方標題、下方角色群像', '滿版插畫，標題壓在上緣',
      '復古邊框包住主插畫', '大特寫，一個角色佔滿半個畫面', '俯瞰視角的小地圖場景', '獎品像寶物般排成金字塔',
      '漫畫分格，多格小故事', '圓形徽章式構圖', '對角線切開兩種配色', '角色們排排站的團體照',
      '從寶箱中噴出獎品的瞬間', '從窗戶看進場景的窗框視角', '舞台與聚光燈',
    ],
  },
  {
    key: 'finish',
    label: '質感',
    options: [
      '復古印刷網點與紙張質感', '像素點陣風（呼應經典版）', '水彩手繪暈染', '厚塗卡通光影',
      '剪紙拼貼', '粉蠟筆手繪', '木刻版畫', '絹印套色（輕微錯版）',
      '黏土模型質感', '霓虹燈管', '貼紙風（白邊加陰影）', '刺繡布章',
      '玻璃彩繪', '蠟筆童趣塗鴉', '舊遊戲說明書插畫',
    ],
  },
  {
    key: 'mood',
    label: '氣氛',
    options: [
      '熱鬧歡樂的慶典', '溫馨懷舊', '神秘冒險', '可愛療癒',
      '熱血戰鬥', '悠閒午後', '盛大頒獎典禮', '夜晚的祭典',
      '寶藏獵人的興奮', '冬日暖爐般的溫暖', '搞笑亂入的混亂感', '夢幻童話',
      '星空下的浪漫', '開學般的新鮮期待',
    ],
  },
];


/** 每個維度選第幾個 */
export type StyleCombo = number[];

export function comboFromSeed(seed: number): StyleCombo {
  let s = seed >>> 0 || 1;
  return STYLE_AXES.map((a) => {
    s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
    return s % a.options.length;
  });
}

export function comboText(c: StyleCombo): string {
  return STYLE_AXES.map((a, i) => `${a.label}：${a.options[c[i] % a.options.length]}`).join('；');
}

export interface PromptCtx {
  eventName: string;
  prizes?: PrizeRef[];
  combo: StyleCombo;
  /** 籤箱正面要不要透明窗 */
  transparentWindow?: boolean;
  /** 活動期間文字，例如 2026/12/7–12/15 */
  period?: string;
}

// 聯盟（有多個公會）：把成員公會也告訴 AI
const MEMBERS = SPACE.guildTags.map((g) => g.label).filter(Boolean);
const COLLAB = `這是「${SPACE.org} × 新楓之谷：經典版」的聯名抽獎活動${MEMBERS.length ? `（聯盟成員：${MEMBERS.join('、')}）` : ''}`;
const ART =
  '畫風：新楓之谷：經典版的 2D 遊戲美術（懷舊、Q 版角色比例、乾淨描邊），可用楓葉、菇菇寶貝、嫩寶、史萊姆等經典元素。畫面文字一律用繁體中文（「貓」不可寫成「猫」）。';

const WINDOW_ON =
  '正面中間（範本虛線框）是透明窗：請把這個區域整塊填滿純綠色 #00FF00，不要漸層、陰影、圖案或文字；' +
  '整張圖的其他地方都不要使用綠色系，讓窗戶與周圍形成強烈對比，方便之後去背成透明。';
const WINDOW_OFF = '正面全部畫滿圖案，不需要透明窗。';

function prizeLine(prizes: PrizeRef[]): string {
  return prizes.length ? '本次獎項：' + prizes.map((p) => `${p.tier} ${p.name}`).join('、') + '。' : '';
}

function fill(template: string, ctx: PromptCtx, size: string): string {
  return template
    .replace(/\{event\}/g, ctx.eventName || '公會活動')
    .replace(/\{size\}/g, size)
    .replace(/\{window\}/g, ctx.transparentWindow ? WINDOW_ON : WINDOW_OFF);
}

function assemble(body: string, ctx: PromptCtx, prizes: PrizeRef[]): string {
  return [COLLAB + '。', body, ART, '風格組合：' + comboText(ctx.combo) + '。', prizeLine(prizes)].filter(Boolean).join('\n');
}

export function promptFor(spec: AssetSpec, ctx: PromptCtx): string {
  // 籤紙與封條在開籤前不能透露獎項；籤箱背景不要文字，也不列獎項
  const hide = spec.key === 'ticket' || spec.key === 'seal' || spec.key === 'stageBg';
  return assemble(fill(spec.prompt, ctx, `${spec.width}×${spec.height} 像素`), ctx, hide ? [] : ctx.prizes || []);
}

/** 活動封面＝活動的主視覺海報（直式 3:4），活動一覽只會在旁邊放很少的文字 */
export const COVER_SPEC = {
  width: 900,
  height: 1200,
  note: '直式 3:4，900×1200 以上',
};

export function coverPrompt(ctx: PromptCtx): string {
  const name = ctx.eventName || '公會活動';
  // 只列出要印在海報上的字；版面要求另外講，避免 AI 把說明文字也畫上去
  const texts = [`大標題「${name}」`, `副標「${SPACE.name} × 新楓之谷：經典版」`];
  if (ctx.period) texts.push(`「活動期間 ${ctx.period}」`);
  if (ctx.prizes?.length) texts.push('獎品一覽：' + ctx.prizes.map((p) => `「${p.tier} ${p.name}」`).join(''));
  const body =
    `設計「${name}」的活動主視覺海報，直式 3:4（900×1200）。` +
    `海報上只出現這些文字：${texts.join('；')}。除此之外不要有其他文字。` +
    '大標題最大最醒目；標題與主體放在畫面中央，縮成小圖也看得清楚。';
  return assemble(body, ctx, []);
}

export function prizePrompt(ctx: PromptCtx, prize: PrizeRef): string {
  const body =
    `為「${ctx.eventName || '公會活動'}」設計獎品「${prize.tier} ${prize.name}」的展示圖，正方形 1024×1024 像素。` +
    `物品置中、佔畫面約 75%，純白背景、不要地板陰影；左上角放「${prize.tier}」的圓形徽章。`;
  return assemble(body, ctx, []);
}
