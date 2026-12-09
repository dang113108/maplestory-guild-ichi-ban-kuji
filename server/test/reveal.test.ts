import { test } from 'node:test';
import { assert, ok } from './assert.ts';
import { ALICE, BOB, CAROL, MIN, OWNER, P_HOST, openEvent, rid, standardWorld } from './world.ts';

const total = (ps: { remaining: number }[]) => ps.reduce((s, p) => s + p.remaining, 0);

test('開籤後才公開', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);
  ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 3 }));
  const get = (who: string) => w.as(P_HOST, who, 'event.get', { eventId: ev }).then(ok);
  let a: { draw: { id: string; held?: boolean } };

  await t.test('just drawn: not on the wall yet but pool already counts it; drawer sees it as held', async () => {
    a = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal(a.draw.held, true);
    const other = await get(BOB);
    assert.equal(other.publicDraws.length, 0);
    assert.equal(total(other.prizes), 5, 'pool updates right away');
    const mine = await get(ALICE);
    assert.equal(mine.myDraw.held, true);
    assert.equal(mine.publicDraws.length, 0);
  });

  await t.test('someone else cannot reveal it', async () => {
    assert.deepEqual(ok(await w.as(P_HOST, BOB, 'draw.reveal', { eventId: ev, drawId: a.draw.id })), { revealed: false });
    assert.equal((await get(BOB)).publicDraws.length, 0);
  });

  await t.test('drawer opens it: on the wall, pool updated', async () => {
    ok(await w.as(P_HOST, ALICE, 'draw.reveal', { eventId: ev, drawId: a.draw.id }));
    const g = await get(BOB);
    assert.equal(g.publicDraws.length, 1);
    assert.equal(total(g.prizes), 5);
    assert.equal((await get(ALICE)).myDraw.held, undefined);
  });

  await t.test('drawing again reveals my earlier unopened draw', async () => {
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    const g = await get(BOB);
    assert.equal(g.publicDraws.length, 2, 'second shown, third still held');
    assert.equal(total(g.prizes), 3);
  });

  await t.test('leaving a message counts as opened', async () => {
    const b = ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, BOB, 'draw.message', { eventId: ev, drawId: b.draw.id, message: '耶' }));
    const g = await get(CAROL);
    assert.ok(g.publicDraws.some((d: { message?: string }) => d.message === '耶'));
  });

  await t.test('never opened: auto-revealed after 3 minutes when anyone loads the page', async () => {
    const c = ok(await w.as(P_HOST, CAROL, 'event.draw', { eventId: ev, reqId: rid() }));
    const before = await get(BOB);
    w.advance(2 * MIN);
    assert.equal((await get(BOB)).publicDraws.length, before.publicDraws.length, 'still held at 2 min');
    w.advance(1 * MIN + 1000);
    const v = before.version;
    const after = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev, version: v + 99 }));
    assert.equal(after.unchanged, undefined);
    assert.equal(after.publicDraws.length, before.publicDraws.length + 2, "carol's and alice's third");
    assert.ok(after.publicDraws.some((d: { time: string }) => d.time === c.draw.time));
    assert.equal(total(after.prizes), 1);
  });

  await t.test('event list does not show what an unopened draw was', async () => {
    const e2 = await openEvent(w, P_HOST);
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: e2, reqId: rid() }));
    const item = (ok(await w.as(P_HOST, BOB, 'events.list', {})) as { id: string; myDraw: unknown; myDrawCount: number }[]).find((x) => x.id === e2)!;
    assert.equal(item.myDraw, null);
    assert.equal(item.myDrawCount, 1);
  });

  await t.test('auto-reveal: returns the current version and marks my own draw opened', async () => {
    const e3 = await openEvent(w, P_HOST);
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: e3, reqId: rid() }));
    w.advance(3 * MIN + 1000);
    const g = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: e3 }));
    assert.equal(g.myDraw.held, undefined);
    assert.equal(g.publicDraws.length, 1);
    // 已經是最新版本：再問一次是「沒變」
    assert.equal(ok(await w.as(P_HOST, BOB, 'event.get', { eventId: e3, version: g.version })).unchanged, true);
  });
});


test('款式數量：開籤後才扣（不然看得出沒開的籤抽到哪一款）', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, []);
  ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'A', name: 'A賞', variants: [{ imageUrl: 'https://img.test/a.png', remaining: 2 }, { imageUrl: 'https://img.test/b.png', remaining: 2 }] }));
  const counts = async () => (ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })).prizes[0].variants as { remaining: number }[]).map((v) => v.remaining);
  const d = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
  assert.equal(ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })).prizes[0].remaining, 3, 'prize count drops right away');
  assert.deepEqual(await counts(), [2, 2], 'variant counts wait');
  // 別人抽獎拿到的獎池也一樣（抽獎、重送的回應）
  const b = ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
  const sum = (vs: { remaining: number }[]) => vs.reduce((s, v) => s + v.remaining, 0);
  assert.equal(sum(b.prizes[0].variants), 4, "bob's draw result does not deduct unopened draws (alice's or his own)");
  // 管理員一直看到真實數量
  const adm = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
  assert.equal(sum(adm.prizes[0].variants), 2);
  ok(await w.as(P_HOST, BOB, 'draw.reveal', { eventId: ev, drawId: b.draw.id }));
  assert.equal((await counts()).reduce((x, y) => x + y, 0), 3, 'only the opened one is deducted');
  ok(await w.as(P_HOST, ALICE, 'draw.reveal', { eventId: ev, drawId: d.draw.id }));
  assert.equal((await counts()).reduce((x, y) => x + y, 0), 2);
});