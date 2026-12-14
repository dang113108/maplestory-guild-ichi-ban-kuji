import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, CAROL, DAVE, MIN, OWNER, P_HOST, openEvent, rid, standardWorld, type World } from './world.ts';

const IMG = (k: string) => `https://img.test/${k}.png`;
const v = (k: string, remaining: number, extra: Record<string, unknown> = {}) => ({ imageUrl: IMG(k), remaining, ...extra });

async function setup(prize: Record<string, unknown>, drawsPerUser = 10) {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, []);
  ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: drawsPerUser }));
  const r = ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'A', name: 'A賞', ...prize }));
  return { w, ev, prize: r.prizes[0] };
}

const draw = (w: World, ev: string, who: string, reqId = rid()) => w.as(P_HOST, who, 'event.draw', { eventId: ev, reqId });
const admin = async (w: World, ev: string) => ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));

/** 不變式：獎項剩餘 = 湊得出的張數 − 待挑；款式數量不會變負 */
async function checkInvariant(w: World, ev: string) {
  const d = await admin(w, ev);
  for (const p of d.prizes) {
    for (const x of p.variants) assert.ok(x.remaining >= 0, 'variant remaining >= 0');
    if (!p.variants.length) continue;
    const sum = p.variants.reduce((s: number, x: { remaining: number }) => s + x.remaining, 0);
    if (!p.distinct) assert.equal(p.remaining, Math.floor(sum / p.perDraw) - p.pending, 'remaining = capacity - pending');
  }
}

test('款式：隨機給、數量加總、抽完不再出現', async () => {
  const { w, ev, prize } = await setup({ variants: [v('a', 2, { name: '小a' }), v('b', 1)] });
  assert.equal(prize.remaining, 3);
  assert.equal(prize.variants.length, 2);
  const got: string[] = [];
  for (const who of [ALICE, BOB, CAROL]) {
    const r = ok(await draw(w, ev, who));
    assert.equal(r.draw.variantPending, false);
    assert.equal(r.draw.variantIds.length, 1);
    assert.ok(r.imageUrl.startsWith('https://img.test/'));
    assert.equal(r.draw.imageUrl, r.imageUrl);
    got.push(r.imageUrl);
  }
  assert.deepEqual(got.sort(), [IMG('a'), IMG('a'), IMG('b')]);
  fails(await draw(w, ev, DAVE), 'SOLD_OUT');
  const d = await admin(w, ev);
  assert.equal(d.prizes[0].remaining, 0);
  assert.deepEqual(d.prizes[0].variants.map((x: { remaining: number; total: number }) => [x.remaining, x.total]), [[0, 2], [0, 1]]);
  // 中獎牆帶款式圖與名字
  await w.openAll();
  const e = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
  assert.equal(e.publicDraws.length, 3);
  for (const pd of e.publicDraws) assert.ok(pd.imageUrl && pd.variantNames.length === 1);
  assert.ok(e.publicDraws.some((pd: { variantNames: string[] }) => pd.variantNames[0] === '小a'));
  // 紀錄：每一抽都有「給款式」
  const logs = (await w.q<{ action: string }>("SELECT action FROM audit_log WHERE action = 'draw.variant'")).length;
  assert.equal(logs, 3);
});

test('款式：同一個 reqId 重送拿到同一款', async () => {
  const { w, ev } = await setup({ variants: [v('a', 5), v('b', 5)] });
  const req = rid();
  const a = ok(await draw(w, ev, ALICE, req));
  const b = ok(await draw(w, ev, ALICE, req));
  assert.equal(a.draw.id, b.draw.id);
  assert.deepEqual(a.draw.variantIds, b.draw.variantIds);
  assert.equal((await admin(w, ev)).prizes[0].remaining, 9);
});

test('一張籤多個：可重複／不重複', async () => {
  const rep = await setup({ perDraw: 2, variants: [v('a', 3), v('b', 1)] });
  assert.equal(rep.prize.remaining, 2);
  const r1 = ok(await draw(rep.w, rep.ev, ALICE));
  assert.equal(r1.draw.variantIds.length, 2);
  assert.equal(r1.draw.imageUrls.length, 2);
  ok(await draw(rep.w, rep.ev, BOB));
  fails(await draw(rep.w, rep.ev, CAROL), 'SOLD_OUT');
  await checkInvariant(rep.w, rep.ev);

  const dis = await setup({ perDraw: 2, distinct: true, variants: [v('a', 3), v('b', 1), v('c', 1)] });
  assert.equal(dis.prize.remaining, 2); // a,b + a,c
  for (const who of [ALICE, BOB]) {
    const r = ok(await draw(dis.w, dis.ev, who));
    assert.equal(new Set(r.draw.variantIds).size, 2, 'distinct');
  }
  fails(await draw(dis.w, dis.ev, CAROL), 'SOLD_OUT');
  fails(await dis.w.as(P_HOST, OWNER, 'prize.save', { eventId: dis.ev, tier: 'B', name: 'B', perDraw: 3, distinct: true, variants: [v('a', 1), v('b', 1)] }), 'BAD_REQUEST', /至少要 3 種/);
});

test('自己挑：當場挑、隨機、過期自動給', async () => {
  const { w, ev } = await setup({ choose: true, variants: [v('a', 2), v('b', 2)] });
  const r = ok(await draw(w, ev, ALICE));
  assert.equal(r.draw.variantPending, true);
  assert.equal(r.draw.choices.length, 2);
  assert.equal(r.draw.chooseCount, 1);
  // 抽到時款式不扣，只扣獎項
  let d = await admin(w, ev);
  assert.equal(d.prizes[0].remaining, 3);
  assert.equal(d.prizes[0].pending, 1);
  await checkInvariant(w, ev);
  // 別人不能挑
  fails(await w.as(P_HOST, BOB, 'draw.chooseVariant', { eventId: ev, drawId: r.draw.id, variantIds: [r.draw.choices[0].id] }), 'NOT_FOUND');
  const c = ok(await w.as(P_HOST, ALICE, 'draw.chooseVariant', { eventId: ev, drawId: r.draw.id, variantIds: [r.draw.choices[1].id] }));
  assert.equal(c.draw.variantPending, false);
  assert.deepEqual(c.draw.variantIds, [r.draw.choices[1].id]);
  assert.equal(c.auto, false);
  fails(await w.as(P_HOST, ALICE, 'draw.chooseVariant', { eventId: ev, drawId: r.draw.id, variantIds: [r.draw.choices[0].id] }), 'BAD_REQUEST', /已經有款式/);
  d = await admin(w, ev);
  assert.equal(d.prizes[0].pending, 0);
  assert.equal(d.prizes[0].variants[1].remaining, 1);
  await checkInvariant(w, ev);

  // 隨機給我
  const r2 = ok(await draw(w, ev, BOB));
  const c2 = ok(await w.as(P_HOST, BOB, 'draw.chooseVariant', { eventId: ev, drawId: r2.draw.id, variantIds: 'random' }));
  assert.equal(c2.draw.variantIds.length, 1);
  const lg = await w.q<{ detail: string }>("SELECT detail FROM audit_log WHERE action = 'draw.choose' ORDER BY id DESC LIMIT 1");
  assert.equal(JSON.parse(lg[0].detail).random, true);

  // 沒挑就離開：下一個人抽的時候自動隨機給
  const r3 = ok(await draw(w, ev, CAROL));
  w.advance(11 * MIN);
  ok(await draw(w, ev, DAVE));
  const carol = (await w.q<{ variant_id: string }>('SELECT variant_id FROM draws WHERE id = ?', r3.draw.id))[0];
  assert.notEqual(carol.variant_id, '?');
  await checkInvariant(w, ev);
  // 過期後才送來的指定款式：改成隨機
  const dave = (await w.q<{ id: string }>('SELECT id FROM draws WHERE discord_id = ?', DAVE))[0];
  w.advance(11 * MIN);
  const late = ok(await w.as(P_HOST, DAVE, 'draw.chooseVariant', { eventId: ev, drawId: dave.id, variantIds: ['nope'] }));
  assert.equal(late.auto, true);
  assert.equal((await admin(w, ev)).prizes[0].remaining, 0);
});

test('不公開：一般成員看不到款式圖與名字，管理員看得到', async () => {
  const { w, ev } = await setup({ hidden: true, variants: [v('a', 1, { name: 'A款' }), v('b', 1)] });
  let e = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
  assert.deepEqual(e.prizes[0].variants, []);
  assert.equal(e.prizes[0].variantCount, 2);
  assert.equal(e.prizes[0].hidden, true);
  ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, prizeId: e.prizes[0].id, tier: 'A', name: 'A賞', hidden: true, teaser: true, variants: [v('a', 1, { name: 'A款', teaserUrl: IMG('q') }), v('b', 1)] }));
  e = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
  assert.equal(e.prizes[0].variants.length, 2);
  assert.equal(e.prizes[0].variants[0].imageUrl, '');
  assert.equal(e.prizes[0].variants[0].teaserUrl, IMG('q'));
  assert.equal(e.prizes[0].variants[0].name, undefined);
  const d = await admin(w, ev);
  assert.equal(d.prizes[0].variants[0].imageUrl, IMG('a'));
  assert.equal(d.prizes[0].variants[0].name, 'A款');
  // 抽到的人看得到自己那款
  const r = ok(await draw(w, ev, ALICE));
  assert.ok(r.imageUrl.startsWith('https://img.test/'));
  assert.equal(r.prizes[0].variants[0].imageUrl, '');
});

test('刪除放回／不放回、全部重來', async () => {
  const { w, ev } = await setup({ variants: [v('a', 2), v('b', 2)] });
  const r = ok(await draw(w, ev, ALICE));
  const vid = r.draw.variantIds[0];
  ok(await w.as(P_HOST, OWNER, 'draw.delete', { eventId: ev, drawId: r.draw.id, restock: true, reason: '測試' }));
  let d = await admin(w, ev);
  assert.equal(d.prizes[0].remaining, 4);
  assert.equal(d.prizes[0].variants.find((x: { id: string }) => x.id === vid).remaining, 2);
  const del = (await w.q<{ detail: string }>("SELECT detail FROM audit_log WHERE action = 'draw.delete'"))[0];
  assert.equal(JSON.parse(del.detail).restocked, true);

  // 自己挑的獎：待挑的籤刪掉但不放回 → 從剩最多的款式扣
  const c = await setup({ choose: true, variants: [v('a', 3), v('b', 1)] });
  const r2 = ok(await draw(c.w, c.ev, ALICE));
  ok(await c.w.as(P_HOST, OWNER, 'draw.delete', { eventId: c.ev, drawId: r2.draw.id, restock: false, reason: '不放回' }));
  d = await admin(c.w, c.ev);
  assert.deepEqual(d.prizes[0].variants.map((x: { remaining: number }) => x.remaining), [2, 1]);
  assert.equal(d.prizes[0].remaining, 3);
  assert.equal(d.prizes[0].pending, 0);

  // 全部重來並放回
  ok(await draw(w, ev, BOB));
  ok(await draw(w, ev, CAROL));
  const p2 = await w.as(P_HOST, CAROL, 'event.draw', { eventId: ev, reqId: rid() });
  ok(p2);
  ok(await w.as(P_HOST, OWNER, 'draws.reset', { eventId: ev, restock: true }));
  d = await admin(w, ev);
  assert.equal(d.draws.length, 0);
  assert.equal(d.prizes[0].remaining, 4);
  assert.deepEqual(d.prizes[0].variants.map((x: { remaining: number }) => x.remaining), [2, 2]);
  const items = await w.q<{ detail: string }>("SELECT detail FROM audit_log WHERE action = 'draws.reset.item'");
  assert.equal(items.length, 3);
  assert.ok(JSON.parse(items[0].detail).draw.variantId);
});

test('SP 賞排最後、修改有人待挑的獎項的限制', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, []);
  ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'SP', name: 'SP賞', remaining: 1, sp: true }));
  ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'A', name: 'A賞', remaining: 1 }));
  const d = ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'B', name: 'B賞', choose: true, variants: [v('a', 2)] }));
  assert.deepEqual(d.prizes.map((p: { tier: string }) => p.tier), ['A', 'B', 'SP']);
  assert.equal(d.prizes[2].sp, true);
  const ids = d.prizes.map((p: { id: string }) => p.id);
  const re = ok(await w.as(P_HOST, OWNER, 'prize.reorder', { eventId: ev, order: [ids[2], ids[1], ids[0]] }));
  assert.equal(re.prizes[2].tier, 'SP');

  ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 10 }));
  // 抽到 B（自己挑）之前先清空其他獎
  for (const id of [ids[0], ids[2]]) ok(await w.as(P_HOST, OWNER, 'prize.delete', { eventId: ev, prizeId: id }));
  const r = ok(await draw(w, ev, ALICE));
  assert.equal(r.draw.variantPending, true);
  const B = ids[1];
  fails(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, prizeId: B, tier: 'B', name: 'B賞', remaining: 5 }), 'BAD_REQUEST', /不能移除全部款式/);
  fails(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, prizeId: B, tier: 'B', name: 'B賞', variants: [v('a', 2)] }), 'BAD_REQUEST', /改成隨機/);
  fails(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, prizeId: B, tier: 'B', name: 'B賞', choose: true, variants: [v('a', 0)] }), 'BAD_REQUEST', /不夠留給他們/);
  const ok2 = ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, prizeId: B, tier: 'B', name: 'B賞', choose: true, variants: [{ id: r.draw.choices[0].id, ...v('a', 5) }] }));
  assert.equal(ok2.prizes[0].remaining, 4);
  assert.equal(ok2.prizes[0].pending, 1);
});

test('款式：寫入前被別人改過 → 重讀再試，不會重複扣', async () => {
  const { w, ev } = await setup({ variants: [v('a', 3), v('b', 3)] });
  let n = 0;
  // 第 4 個 batch（給款式的寫入）之前，模擬別人剛改過款式（內容一樣、字串不同）
  w.d1.beforeBatch = () => {
    if (++n !== 4) return;
    const row = w.d1.db.prepare('SELECT id, variants FROM prizes').get() as { id: string; variants: string };
    w.d1.db.prepare('UPDATE prizes SET variants = ? WHERE id = ?').run(JSON.stringify(JSON.parse(row.variants), null, 1), row.id);
  };
  const r = ok(await draw(w, ev, ALICE));
  w.d1.beforeBatch = undefined;
  assert.ok(n > 4, 'retried');
  assert.equal(r.draw.variantIds.length, 1);
  const d = await admin(w, ev);
  assert.equal(d.prizes[0].variants.reduce((s: number, x: { remaining: number }) => s + x.remaining, 0), 5);
  assert.equal(d.prizes[0].remaining, 5);
  assert.equal((await w.q("SELECT 1 FROM audit_log WHERE action = 'draw.variant'")).length, 1);
});
test('自己挑：兩人同時挑最後一個同款，只有一人拿到', async () => {
  const { w, ev, prize } = await setup({ choose: true, variants: [v('a', 1), v('b', 3)] });
  const a = ok(await draw(w, ev, ALICE));
  const b = ok(await draw(w, ev, BOB));
  const only = prize.variants.find((x: { remaining: number }) => x.remaining === 1).id;
  const [ra, rb] = await Promise.all([
    w.as(P_HOST, ALICE, 'draw.chooseVariant', { eventId: ev, drawId: a.draw.id, variantIds: [only] }),
    w.as(P_HOST, BOB, 'draw.chooseVariant', { eventId: ev, drawId: b.draw.id, variantIds: [only] }),
  ]);
  assert.equal([ra, rb].filter((r) => r.ok).length, 1, 'exactly one gets it');
  const lost = [ra, rb].find((r) => !r.ok)!;
  assert.equal(lost.code, 'VARIANT_GONE');
  assert.match(lost.error!, /第 1 款」已經被挑完/);
  // 重讀後清單仍列出那款，數量 0（前端顯示「已挑完」）
  const loser = lost === ra ? ALICE : BOB;
  const mine = ok(await w.as(P_HOST, loser, 'event.get', { eventId: ev })).myDraws[0];
  assert.equal(mine.choices.find((c: { id: string }) => c.id === only).remaining, 0);
  const d = await admin(w, ev);
  assert.equal(d.prizes[0].variants.find((x: { id: string }) => x.id === only).remaining, 0);
  await checkInvariant(w, ev);
});
test('自己挑：開了籤還沒挑時，公開的中獎紀錄標記 variantPending，挑完就拿掉', async () => {
  const { w, ev } = await setup({ choose: true, variants: [v('a', 2), v('b', 2)] });
  const r = ok(await draw(w, ev, ALICE));
  ok(await w.as(P_HOST, ALICE, 'draw.reveal', { eventId: ev, drawId: r.draw.id }));
  const pub = async () => ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })).publicDraws as { name: string; variantPending?: boolean; imageUrls?: string[] }[];
  let g = await pub();
  assert.equal(g.length, 1);
  assert.equal(g[0].variantPending, true);
  assert.equal(g[0].imageUrls, undefined);
  ok(await w.as(P_HOST, ALICE, 'draw.chooseVariant', { eventId: ev, drawId: r.draw.id, variantIds: [r.draw.choices[0].id] }));
  g = await pub();
  assert.equal(g[0].variantPending, undefined);
  assert.deepEqual(g[0].imageUrls, [IMG('a')]);

  // 抽的時候獎項還沒有款式、之後才加：舊籤沒有款式圖，但不算「還沒挑」
  const old = await setup({ remaining: 3 });
  const o = ok(await draw(old.w, old.ev, ALICE));
  ok(await old.w.as(P_HOST, ALICE, 'draw.reveal', { eventId: old.ev, drawId: o.draw.id }));
  const pubOld = ok(await old.w.as(P_HOST, BOB, 'event.get', { eventId: old.ev })).publicDraws;
  assert.equal(pubOld[0].variantPending, undefined);
});

test('隨機給的款式：隨機那步失敗、籤還待定時，不能自己挑、也看不到款式清單；重讀活動就補給', async () => {
  const { w, ev } = await setup({ hidden: true, variants: [v('rare', 1, { name: '隱藏版' }), v('common', 99000)] });
  const failNext = (times: number, after: number) => {
    let n = 0;
    w.d1.beforeBatch = () => {
      const c = (w.d1.db.prepare('SELECT COUNT(*) AS n FROM draws').get() as { n: number }).n;
      if (c > after && n < times) {
        n++;
        throw new Error('D1_ERROR: overloaded');
      }
    };
  };
  // 路徑一：抽獎回應裡就是待定
  failNext(1, 0);
  const r = ok(await draw(w, ev, ALICE));
  w.d1.beforeBatch = undefined;
  assert.equal(r.draw.variantPending, true);
  assert.equal(r.draw.choices, undefined, '不列款式');
  const rareId = (await admin(w, ev)).prizes[0].variants.find((x: { name: string }) => x.name === '隱藏版').id;
  const c = ok(await w.as(P_HOST, ALICE, 'draw.chooseVariant', { eventId: ev, drawId: r.draw.id, variantIds: [rareId] }));
  assert.deepEqual(c.draw.imageUrls, [IMG('common')], '指定的款式不算，照樣隨機');
  // 已經給過了再按「隨機給我」（例如別的分頁重讀時補給了）：直接回目前的籤，不報錯
  const again = ok(await w.as(P_HOST, ALICE, 'draw.chooseVariant', { eventId: ev, drawId: r.draw.id, variantIds: 'random' }));
  assert.deepEqual(again.draw.imageUrls, c.draw.imageUrls);
  fails(await w.as(P_HOST, ALICE, 'draw.chooseVariant', { eventId: ev, drawId: r.draw.id, variantIds: [rareId] }), 'BAD_REQUEST', /已經有款式/);
  // 路徑二：抽獎回應失敗，重讀活動
  ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })); // 先登入（登入也會走 batch）
  failNext(2, 1);
  await draw(w, ev, BOB);
  w.d1.beforeBatch = undefined;
  const g = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
  assert.equal(g.myDraws[0].variantPending, false, '重讀時補給');
  assert.equal(g.myDraws[0].choices, undefined);
  await checkInvariant(w, ev);
});

