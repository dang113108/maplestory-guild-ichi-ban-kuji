import { b64url, hmacSha256 } from './hmac';
import { GIFT_DEFAULT_LINES, GIFT_MAX_LINES, type GiftMsgs, cleanGiftLine, giftLineError } from '../lib/giftMsg';
/* 只在 `npm run dev` 並加上 ?mock 時使用的假後端，正式版不會打包進去 */
/* eslint-disable @typescript-eslint/no-explicit-any */

const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const ME = { id: '282776073937223690', name: new URLSearchParams(location.search).has('longname') ? '超級無敵長的冒險者名字' : '測試擁有者', avatar: '' };

const prizes = [
  { id: 'p1', tier: 'A賞', name: '楓葉金幣大抱枕', remaining: 1, total: 2, imageUrl: 'https://kuji.common-cats-tail.fyi/apple-touch-icon-180.png' },
  { id: 'p2', tier: 'B賞', name: '菇菇寶貝公仔', remaining: 3, total: 4, imageUrl: '' },
  { id: 'p3', tier: 'C賞', name: '公會限定徽章', remaining: 8, total: 10, imageUrl: '' },
  { id: 'p4', tier: 'D賞', name: '貓尾草貼紙組', remaining: 20, total: 24, imageUrl: '' },
  { id: 'p5', tier: 'E賞', name: '收藏卡', remaining: 0, total: 6, imageUrl: '' },
];
const draws: any[] = Array.from({ length: 11 }, (_, i) => ({
  id: 'd' + i,
  eventId: 'ev1',
  time: iso(now - (i + 1) * 3600_000),
  discordId: '1000000000000000' + String(i).padStart(2, '0'),
  name: ['小楓', '菇菇', '阿草', '貓貓', '路人甲', '冒險者', '星星', '藍蝸牛', '綠水靈', '肥肥', '弓箭手'][i],
  prizeId: prizes[i % 5].id,
  tier: prizes[i % 5].tier,
  prizeName: prizes[i % 5].name,
}));
// ?rich：接近正式活動的資料（頭獎／二獎／SP 賞都有圖和款式、中獎留言跑特效廣播），檢查版面與效能用
if (location.search.includes('rich')) {
  const pic = (seed: string, w: number, h: number) => `https://picsum.photos/seed/${seed}/${w}/${h}`;
  const vs = (key: string, n: number, w: number, h: number) =>
    Array.from({ length: n }, (_, k) => ({ id: `${key}v${k}`, imageUrl: pic(`${key}${k}`, w, h), name: `第 ${k + 1} 款`, remaining: (k % 3) + 1, total: 3 }));
  prizes.splice(
    0,
    prizes.length,
    { id: 'p1', tier: 'A賞', name: '楓葉金幣超大抱枕（附收納袋）', remaining: 1, total: 2, imageUrl: pic('hero', 900, 600), variants: vs('a', 7, 400, 400), variantCount: 7 } as never,
    { id: 'p2', tier: 'B賞', name: '菇菇寶貝公仔', remaining: 3, total: 4, imageUrl: pic('second', 400, 640), variants: vs('b', 4, 300, 500), variantCount: 4 } as never,
    { id: 'p3', tier: 'C賞', name: '公會限定徽章', remaining: 8, total: 10, imageUrl: pic('c', 500, 500), variants: vs('c', 9, 300, 300), variantCount: 9, perDraw: 3, choose: true } as never,
    { id: 'p4', tier: 'D賞', name: '貓尾草貼紙組', remaining: 20, total: 24, imageUrl: pic('d', 640, 400) },
    { id: 'p5', tier: 'E賞', name: '收藏卡', remaining: 0, total: 6, imageUrl: pic('e', 500, 500) },
    { id: 'p6', tier: 'SP賞', name: '會長親筆簽名海報', remaining: 1, total: 1, imageUrl: pic('sp', 700, 500), sp: true, hidden: true, teaser: true, variants: vs('s', 5, 300, 300).map((v) => ({ ...v, imageUrl: '', teaserUrl: '' })), variantCount: 5 } as never,
  );
  // 多一些抽獎紀錄，左下角的廣播紀錄才看得到各種喇叭樣式
  const more = ['楓之谷小白', 'ArcherKing', '藍色蝸牛王', '菇菇寶貝', '弓箭手阿明', '凱撒', '夜光法師', '冰雷大魔導', '火毒', '神射手', '暗影神偷', '聖騎士'];
  more.forEach((name, k) => draws.push({ id: 'x' + k, eventId: 'ev1', time: iso(now - (12 + k) * 3600_000), discordId: '2000000000000000' + String(k).padStart(2, '0'), name }));
  const guilds = ['tavern', 'penguin', 'cat'];
  draws.forEach((d, i) => (d.guild = guilds[i % 3]));
  const msgs = ['恭喜恭喜！終於抽到了', '我的手氣也太好了吧哈哈哈', '感謝會長大方', '', '下次一定要中 A 賞', '這公仔好可愛！！', '', '留個紀念'];
  draws.forEach((d, i) => {
    const p = prizes[i % prizes.length];
    Object.assign(d, { prizeId: p.id, tier: p.tier, prizeName: p.name }, msgs[i % msgs.length] ? { message: msgs[i % msgs.length] } : {});
    // C 賞一抽可以挑 3 個款式：中獎牆、特效廣播要顯示抽到的那幾款；i=8 那張留了言但還沒挑款式
    if (p.id === 'p3' && i === 8) d.variantPending = true;
    else if (p.id === 'p3') {
      const vv = (p as any).variants.slice(i % 3, (i % 3) + 3);
      Object.assign(d, { imageUrl: vv[0].imageUrl, imageUrls: vv.map((v: any) => v.imageUrl), variantNames: vv.map((v: any) => v.name) });
    }
  });
}
// 領獎狀態：幾張已領／已寄出，小楓多抽了兩張（領獎頁看一個人多張）
draws.push(
  { id: 'd11', eventId: 'ev1', time: iso(now - 30 * 60_000), discordId: draws[0].discordId, name: draws[0].name, prizeId: 'p4', tier: prizes[3].tier, prizeName: prizes[3].name },
  { id: 'd12', eventId: 'ev1', time: iso(now - 20 * 60_000), discordId: draws[0].discordId, name: draws[0].name, prizeId: 'p5', tier: prizes[4].tier, prizeName: prizes[4].name },
);
// 還沒開的籤（只有管理頁看得到，不上中獎牆、不能標領獎）
draws.push({ id: 'd13', eventId: 'ev1', time: iso(now - 2 * 60_000), discordId: draws[10].discordId, name: draws[10].name, prizeId: 'p2', tier: prizes[1].tier, prizeName: prizes[1].name, held: true });
for (const [i, c] of [[1, 'done'], [2, 'sent'], [5, 'done'], [11, 'done']] as const) Object.assign(draws[i], { claim: c, claimAt: iso(now - 600_000), claimBy: '副會長' });
const publicDraws = () =>
  [...myDraws, ...draws]
    .filter((d) => !d.held)
    .sort((a, b) => (a.time < b.time ? 1 : -1))
    .map((d) => ({ time: d.time, name: d.name, tier: d.tier, prizeName: d.prizeName, ...(d.message ? { message: d.message } : {}), ...(d.claim ? { claim: d.claim } : {}), ...(d.imageUrls ? { imageUrl: d.imageUrl, imageUrls: d.imageUrls, variantNames: d.variantNames } : {}), ...(d.variantPending ? { variantPending: true } : {}), ...(d.guild ? { guild: d.guild } : {}) }));

/**
 * ?mock&live：假裝有別人在抽，每 6 秒一則新廣播推過來（模擬伺服器的即時推送），
 * 看廣播紀錄即時新增、收起時的未讀數。偶爾一張籤抽到多款、偶爾一則很長的留言。
 */
export function mockLive(onMsg: (m: any) => void): () => void {
  const names = ['路過的冒險家', '蝸牛殺手', 'MapleFan', '小菇菇', '楓葉收藏家', '黑騎士阿華'];
  const lines = ['我也來湊熱鬧', '終於輪到我了！', '這次一定要中大獎', '哇哇哇 抽到了耶～～ 感謝會長、感謝副會長、感謝所有出錢出力的大家，這個公會真的太棒了，明年還要繼續辦！', '+1', '求 A 賞保佑'];
  let k = 0;
  const t = window.setInterval(() => {
    const pool = prizes.filter((x: any) => !x.hidden); // 保密的賞名字不能公開
    const p: any = pool[(k * 2 + 1) % pool.length];
    const d: any = { id: 'live' + k, eventId: 'ev1', time: iso(Date.now()), name: names[k % names.length], prizeId: p.id, tier: p.tier, prizeName: p.name, message: lines[k % lines.length], guild: ['tavern', 'penguin', 'cat'][k % 3] };
    if (p.variants?.length && !p.hidden) {
      const vv = p.variants.slice(k % 2, (k % 2) + (p.perDraw || 1));
      Object.assign(d, { imageUrl: vv[0].imageUrl, imageUrls: vv.map((v: any) => v.imageUrl), variantNames: vv.map((v: any) => v.name) });
    }
    draws.unshift(d);
    k++;
    onMsg({ v: Date.now(), refetch: false, pub: { prizes, admins, publicLog: logs, publicDraws: publicDraws() } });
  }, 6000);
  return () => window.clearInterval(t);
}
let theme: Record<string, string> = {};
let myDraws: any[] = []; // 新的在前
let perUser = 3;
let extra: Record<string, { n: number; name: string }> = { '100000000000000002': { n: 2, name: '小楓' } };
// ?many：模擬已經抽了很多張（檢查版面）
if (location.search.includes('many')) {
  perUser = 30;
  myDraws = Array.from({ length: 14 }, (_, i) => { const pz = prizes[(i * 3 + 1) % prizes.length]; return { id: 'm' + i, eventId: 'ev1', time: iso(now - i * 60_000), discordId: ME.id, name: ME.name, prizeId: pz.id, tier: pz.tier, prizeName: pz.name }; });
}
const bestMine = () => [...myDraws].sort((a, b) => prizes.findIndex((p) => p.id === a.prizeId) - prizes.findIndex((p) => p.id === b.prizeId))[0];
// 全體加抽（本機模擬：「N 分鐘後」縮成 N 秒，方便看生效）
const bonusRounds: import('../types').BonusRound[] = [];
const allDraws = (): any[] => [...myDraws, ...draws];
const mineOf = (id: string) => allDraws().filter((d) => d.discordId === id);
const activeRounds = () => bonusRounds.filter((r) => !r.revokedAt && Date.parse(r.at) <= Date.now());
const skippedBy = (r: import('../types').BonusRound, id: string) => mineOf(id).some((d) => r.prizeIds.includes(d.prizeId) && Date.parse(d.time) < Date.parse(r.at));
const bonusOf = (id: string) => activeRounds().reduce((n, r) => (skippedBy(r, id) ? n : n + r.n), 0);
const quotaOf = (id: string) => Math.max(0, perUser + (extra[id]?.n || 0) + bonusOf(id));
const myQuota = () => quotaOf(ME.id);
const myLeft = () => Math.max(0, myQuota() - myDraws.length);
const myGift = () => {
  const rs = activeRounds().filter((r) => !skippedBy(r, ME.id));
  const last = [...rs].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[rs.length - 1];
  const left = Math.min(rs.reduce((n, r) => n + r.n, 0), myLeft());
  return last && left > 0 ? { id: last.id, at: Date.parse(last.at), n: last.n, by: last.byName, left, ...(giftMsgs.lines.length || giftMsgs.off.length ? { msgs: giftMsgs } : {}) } : null;
};
// 祝賀訊息（?giftmsg：一開始就有兩句自訂）
let giftMsgs: GiftMsgs = new URLSearchParams(location.search).has('giftmsg')
  ? { off: [], lines: ['{{發放人}} 請 {{抽獎人}} 再抽 {{加幾抽}} 次', '{{抽獎人}}，{{最大獎}} 還在等你'] }
  : new URLSearchParams(location.search).has('giftlong')
  ? { off: [...GIFT_DEFAULT_LINES], lines: ['{{發放人}}請{{抽獎人}}再抽{{加幾抽}}次衝{{最大獎}}'] }
  : { off: [], lines: [] };
let closed = false;
// 測試模式（網址加 &test 一開始就是測試模式）
let testMode = new URLSearchParams(location.search).has('test');
let roles = [{ id: '1579532622378303999', label: '公會成員' }];
let showToAll = false;
let savedRoles: { id: string; label: string }[] = [{ id: '111111111111111111', label: '公會成員' }, { id: '222222222222222222', label: '幹部' }, ...['會長', '副會長', '新手村居民', '超級無敵長的身分組名稱測試用一二三四五', '活動組', '美術組', '公會戰主力', '退休成員'].map((label, i) => ({ id: String(333333333333333333n + BigInt(i)), label }))];
const remember = (rs: { id: string; label: string }[]) => rs.forEach((r) => { const h = savedRoles.find((x) => x.id === r.id); if (h) h.label = r.label; else savedRoles.push({ ...r }); });

const event = () => ({
  ...(testMode ? { testMode: true } : {}),
  id: 'ev1',
  name: '2026 冬季公會一番賞',
  description: '感謝大家這一季的努力！每人一抽，抽完為止。',
  coverUrl: 'https://kuji.common-cats-tail.fyi/apple-touch-icon-180.png',
  startAt: iso(now - 86400_000),
  endAt: iso(now + 7 * 86400_000),
  status: closed ? 'closed' : 'open',
  theme,
  drawsPerUser: perUser,
});
const admins = [
  { discordId: ME.id, name: ME.name, canPrize: true, canAccess: true, isOwner: true },
  { discordId: '100000000000000001', name: '副會長', canPrize: true, canAccess: false, isOwner: false },
];
const users = [
  { discordId: '100000000000000001', name: '副會長', username: 'vice' },
  { discordId: '100000000000000002', name: '小楓', username: 'maple' },
];
const logs = { items: [
  { time: iso(now - 1800_000), actorName: '小楓', action: 'draw.redo', detail: JSON.stringify({ name: '小楓', tier: 'C賞', prizeName: '公會限定徽章', times: 1 }) },
  { time: iso(now - 3600_000), actorName: ME.name, action: 'draw.delete', detail: JSON.stringify({ draw: { name: '小楓', tier: 'A賞', prizeName: '楓葉金幣大抱枕' }, restocked: true, reason: '抽獎時網路中斷，經討論同意重抽', times: 1 }) },
  { time: iso(now - 7200_000), actorName: ME.name, action: 'prize.update', detail: JSON.stringify({ before: { tier: 'A賞', name: '楓葉金幣大抱枕', remaining: 3 }, after: { tier: 'A賞', name: '楓葉金幣大抱枕', remaining: 2 } }) },
  { time: iso(now - 9000_000), actorName: ME.name, action: 'prize.reorder', detail: JSON.stringify({ after: ['A賞 楓葉金幣大抱枕', 'B賞 菇菇寶貝公仔'] }) }], total: 4, offset: 0, pageSize: 100 };

const quotaTable = () => {
  const who = new Map<string, string>();
  for (const u of users) who.set(u.discordId, u.name);
  for (const d of allDraws()) if (d.discordId && !who.has(d.discordId)) who.set(d.discordId, d.name);
  for (const [id, x] of Object.entries(extra)) if (!who.has(id)) who.set(id, x.name);
  return {
    base: perUser,
    fresh: perUser + activeRounds().reduce((n, r) => n + r.n, 0),
    rows: [...who].map(([id, name]) => ({ discordId: id, name, base: perUser, bonus: bonusOf(id), skipped: activeRounds().filter((r) => skippedBy(r, id)).map((r) => r.id), personal: extra[id]?.n || 0, quota: quotaOf(id), used: mineOf(id).length })),
  };
};
const publicBonus = () =>
  bonusRounds
    .filter((r) => !r.revokedAt && (r.announce || Date.parse(r.at) <= Date.now()))
    .map((r) => {
      const live = Date.parse(r.at) <= Date.now();
      const ex = new Map<string, string>();
      if (live) for (const d of allDraws()) if (r.prizeIds.includes(d.prizeId) && Date.parse(d.time) < Date.parse(r.at)) ex.set(d.discordId, d.name);
      return { n: r.n, tiers: r.tiers, at: r.at, live, excluded: [...ex.values()] };
    });
const adminData = () => ({ event: { ...event(), allowedRoles: roles, showToAll, closed }, perms: new URLSearchParams(location.search).has('ro') ? { prize: false, access: false, readOnly: true } : { prize: true, access: true }, prizes, draws: [...myDraws, ...draws], admins, users, logs, guildRoles: null, savedRoles: [...savedRoles], extraDraws: Object.entries(extra).map(([id, x]) => ({ discordId: id, name: x.name, extra: x.n, used: mineOf(id).length, quota: quotaOf(id) })), bonusRounds: bonusRounds.map((r) => ({ ...r, live: Date.parse(r.at) <= Date.now() })), quotaTable: quotaTable(), giftMsgs });

export async function mockApi(action: string, p: any): Promise<any> {
  await new Promise((r) => setTimeout(r, 250));
  switch (action) {
    case 'me':
      return { user: ME, isOwner: true, canManageSessions: true, canCreateEvents: true, uploadEnabled: true };
    case 'upload.ticket': {
      // 本機 wrangler dev 的 Worker（.dev.vars 的 UPLOAD_SECRET）
      const body = b64url(JSON.stringify({ v: 1, e: p.eventId || '_new', k: p.kind, u: ME.id, exp: Math.floor(Date.now() / 1000) + 600, n: String(Math.random()) }));
      return { ticket: body + '.' + b64url(hmacSha256('dev-upload-secret', body)), uploadUrl: location.origin + '/__img' };
    }
    case 'events.list':
    {
      const all = Array.from({ length: 15 }, (_, i) => ({ ...event(), id: i ? 'ev' + (i + 1) : 'ev1', name: i ? `測試活動 ${15 - i}` : event().name, no: 15 - i, canEnter: true, hasRole: true, isAdmin: true, admins, myDraw: i || !myDraws.length ? null : { tier: bestMine().tier, prizeName: bestMine().prizeName }, myDrawCount: i ? 0 : myDraws.length, drawsLeft: i ? 1 : myLeft() }));
      // 測試模式只有第 1 個（ev1）
      all.slice(1).forEach((x: any) => delete x.testMode);
      // 第 2 個：還沒開始、一般人進不去（點卡片看海報）
      Object.assign(all[1], { status: 'upcoming', canEnter: false, canView: false, isAdmin: false, coverUrl: 'https://picsum.photos/seed/upcoming/600/850' });
      const pg = Number(p.page) || 0;
      return p.page === undefined ? all : { items: all.slice(pg * 12, pg * 12 + 12), total: all.length, page: pg, pageSize: 12 };
    }
    case 'event.get':
      return {
        event: event(),
        prizes,
        admins,
        myDraw: myDraws[0] || null,
        myDraws: [...myDraws],
        drawQuota: myQuota(),
        drawsLeft: myLeft(),
        canDraw: myLeft() > 0,
        hasRole: true,
        perms: { prize: true, access: true },
        publicLog: logs,
        publicDraws: publicDraws(),
        bonus: publicBonus(),
        bonusGift: myGift(),
      };
    case 'event.draw': {
      await new Promise((r) => setTimeout(r, 700));
      const pool = prizes.flatMap((x) => Array(x.remaining).fill(x));
      // ?pick=B：固定抽到某個賞別（預覽開籤畫面用）
      const want = new URLSearchParams(location.search).get('pick');
      const picked = (want && prizes.find((x) => x.tier.startsWith(want))) || pool[Math.floor(Math.random() * pool.length)];
      const seen = myDraws.find((x) => x.reqId && x.reqId === p.reqId);
      if (seen) return { draw: seen, imageUrl: '', prizes, drawsLeft: myLeft() };
      if (!myLeft()) throw Object.assign(new Error('你的抽獎次數已經用完了'), { code: 'ALREADY_DRAWN' });
      picked.remaining--;
      const dr = { id: 'me' + Date.now(), reqId: p.reqId, eventId: 'ev1', time: iso(Date.now()), discordId: ME.id, name: ME.name, prizeId: picked.id, tier: picked.tier, prizeName: picked.name, guild: 'penguin' };
      // 自己挑款式的賞（?rich 的 C賞）：先不給款式，等 draw.chooseVariant
      // 跟正式後端一樣：一張籤挑 perDraw 個；?distinct 時不能重複挑同一款
      const pv = picked as unknown as { choose?: boolean; perDraw?: number; variants?: { id: string; imageUrl: string; remaining: number; name?: string }[] };
      const per = pv.perDraw || 1;
      if (pv.choose && pv.variants?.length) Object.assign(dr, { variantPending: true, choices: pv.variants, chooseCount: per, chooseDistinct: per > 1 && new URLSearchParams(location.search).has('distinct') });
      myDraws.unshift(dr);
      return { draw: dr, imageUrl: picked.imageUrl, prizes, drawsLeft: myLeft() };
    }
    case 'draw.chooseVariant': {
      type Ch = { id: string; imageUrl: string; name?: string };
      const d = myDraws.find((x) => x.id === p.drawId) as unknown as Record<string, unknown> & { choices?: Ch[] };
      if (!d?.choices) throw Object.assign(new Error('找不到這張籤'), { code: 'NOT_FOUND' });
      const ids = p.variantIds === 'random' ? d.choices.slice(0, Number(d.chooseCount) || 1).map((c: Ch) => c.id) : (p.variantIds as string[]);
      const got = ids.map((id) => d.choices!.find((c: Ch) => c.id === id)).filter((c): c is Ch => !!c);
      Object.assign(d, { variantPending: false, choices: undefined, imageUrl: got[0]?.imageUrl, imageUrls: got.map((c: Ch) => c.imageUrl), variantNames: got.map((c: Ch) => c.name) });
      // 正式後端每次回傳新物件：這裡也複製一份，避免和畫面上的狀態共用同一個物件
      return { draw: { ...d }, prizes };
    }
    case 'draw.message': {
      // 抽完留言廣播：記在自己那張籤上，之後讀活動時廣播紀錄、特效廣播都看得到
      const d = myDraws.find((x) => x.id === p.drawId);
      if (!d) throw Object.assign(new Error('找不到這張籤'), { code: 'NOT_FOUND' });
      d.message = String(p.message || '').slice(0, 120);
      return { message: d.message };
    }
    case 'event.setTestMode':
      // 假資料：開關、清掉自己抽的（正式伺服器只在沒人抽過時能開，這裡不檢查）
      testMode = !!p.on;
      if (!p.on && p.clear !== false) myDraws = [];
      return adminData();
    case 'event.adminData':
      return adminData();
    case 'event.setTheme':
      theme = Object.fromEntries(Object.entries(p.theme || {}).filter(([, v]) => v)) as Record<string, string>;
      return adminData();
    case 'event.setDrawsPerUser':
      perUser = Number(p.n);
      return adminData();
    case 'draws.bonus': {
      const ids: string[] = p.prizeIds || [];
      const at = p.at ? Date.parse(p.at) : Date.now() + Number(p.delayMin) * 1000;
      const key = p.n + ':' + [...ids].sort().join(',');
      if (bonusRounds.some((r) => !r.revokedAt && (r as any).key === key && (Date.parse(r.at) > Date.now() || Date.parse(r.createdAt) > Date.now() - 5000))) throw Object.assign(new Error('已經有相同的預約了'), { code: 'BAD_REQUEST' });
      const picked = prizes.filter((x) => ids.includes(x.id));
      bonusRounds.push({ id: String(Date.now()), n: Number(p.n), prizeIds: ids, tiers: [...new Set(picked.map((x) => x.tier))], prizes: picked.map((x) => ({ tier: x.tier, name: x.name })), at: iso(at), createdAt: iso(Date.now()), byName: ME.name, announce: !!p.announce, live: false, revokedAt: null, key } as any);
      return adminData();
    }
    case 'event.setGiftMsgs': {
      // 跟正式後端同一套規則
      const lines: string[] = [];
      for (const [i, raw] of ((p.lines as unknown[]) || []).entries()) {
        const l = cleanGiftLine(raw);
        if (!l) continue;
        const bad = giftLineError(l);
        if (bad) throw Object.assign(new Error(`第 ${i + 1} 句${bad}`), { code: 'BAD_REQUEST' });
        if (!lines.includes(l)) lines.push(l);
      }
      if (lines.length > GIFT_MAX_LINES) throw Object.assign(new Error(`自訂訊息最多 ${GIFT_MAX_LINES} 句`), { code: 'BAD_REQUEST' });
      const off = GIFT_DEFAULT_LINES.filter((l) => ((p.off as string[]) || []).includes(l));
      if (off.length >= GIFT_DEFAULT_LINES.length && !lines.length) throw Object.assign(new Error('至少要留一句訊息：勾一句預設訊息，或加一句自訂訊息'), { code: 'BAD_REQUEST' });
      giftMsgs = { off, lines };
      return adminData();
    }
    case 'draws.bonusRevoke': {
      const r = bonusRounds.find((x) => x.id === p.roundId);
      if (r) r.revokedAt = iso(Date.now());
      return adminData();
    }
    case 'draws.bonusAnnounce': {
      const r = bonusRounds.find((x) => x.id === p.roundId);
      if (r) r.announce = !!p.on;
      return adminData();
    }
    case 'draws.grant':
      if (Number(p.n)) extra[p.discordId] = { n: Number(p.n), name: p.name || p.discordId };
      else delete extra[p.discordId];
      return adminData();
    case 'draws.grantMany': {
      const items = p.items as { discordId: string; from: number; n: number; name?: string }[];
      const cur = (id: string) => extra[id]?.n ?? 0;
      const moved = items.find((x) => cur(x.discordId) !== x.from);
      if (moved) throw Object.assign(new Error(`「${moved.name || moved.discordId}」的個人加抽剛被改過（現在是 ${cur(moved.discordId)}），請重新整理後再改`), { code: 'CONFLICT' });
      for (const x of items) {
        if (Number(x.n)) extra[x.discordId] = { n: Number(x.n), name: x.name || x.discordId };
        else delete extra[x.discordId];
      }
      return adminData();
    }
    case 'event.setClosed':
      closed = !!p.closed;
      return adminData();
    case 'event.setRoles':
      roles = p.roles;
      remember(roles);
      if (typeof p.showToAll === 'boolean') showToAll = p.showToAll;
      return adminData();
    case 'guild.roles':
      return { roles: null, saved: [...savedRoles] };
    case 'roles.forget':
      savedRoles = savedRoles.filter((r) => r.id !== p.id);
      return { saved: [...savedRoles] };
    case 'event.create':
      console.log('[mock] event.create', p);
      return { eventId: 'ev1' };
    case 'prize.reorder':
      prizes.sort((a, b) => p.order.indexOf(a.id) - p.order.indexOf(b.id));
      return adminData();
    case 'draws.claim': {
      const all = allDraws();
      const hit = all.filter((x) => p.drawIds.includes(x.id));
      if (p.state && hit.some((x) => x.held)) throw Object.assign(new Error('有籤抽到的人還沒開，開了才能標領獎'), { code: 'BAD_REQUEST' });
      if (p.state && hit.some((x) => x.variantPending)) throw Object.assign(new Error('有籤還沒挑款式，挑完才能標領獎'), { code: 'BAD_REQUEST' });
      for (const x of hit) {
        if (p.state) Object.assign(x, { claim: p.state, claimAt: iso(Date.now()), claimBy: ME.name });
        else delete x.claim, delete x.claimAt, delete x.claimBy;
      }
      logs.items.unshift({ time: iso(Date.now()), actorName: ME.name, action: 'draws.claim', detail: JSON.stringify({ state: p.state, draws: hit.map((x) => ({ name: x.name, tier: x.tier, prizeName: x.prizeName })) }) } as never);
      return { version: Date.now(), draws: adminData().draws, logs };
    }
    case 'draw.delete':
      logs.items.unshift({ time: iso(Date.now()), actorName: ME.name, action: 'draw.delete', detail: JSON.stringify({ draw: { name: ME.name }, restocked: p.restock, reason: p.reason, times: 1 }) } as never);
      myDraws = myDraws.filter((x) => x.id !== p.drawId);
      return adminData();
    case 'prize.save': {
      const x = prizes.find((q) => q.id === p.prizeId);
      if (x) Object.assign(x, { tier: p.tier, name: p.name, remaining: p.remaining, imageUrl: p.imageUrl });
      else prizes.push({ id: 'p' + Date.now(), tier: p.tier, name: p.name, remaining: p.remaining, total: p.remaining, imageUrl: p.imageUrl });
      return adminData();
    }
    case 'owner.data':
      return { defaultAdmins: admins.slice(1), sessionAdmins: [], eventCreators: [], users, events: [{ id: 'ev1', name: event().name }], logs };
    case 'logs.list':
    case 'event.publicLog':
      return logs;
    case 'sessions.list':
      return [{ jti: 'j1', discordId: ME.id, name: ME.name, createdAt: iso(now), expiresAt: iso(now + 6 * 3600_000), isOwner: true, isMine: true, canRevoke: true }];
    default:
      return adminData();
  }
}
