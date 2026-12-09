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

  await t.test('just drawn: hidden from others (wall and pool), drawer sees it as held', async () => {
    a = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal(a.draw.held, true);
    const other = await get(BOB);
    assert.equal(other.publicDraws.length, 0);
    assert.equal(total(other.prizes), 6, 'pool looks untouched');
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
    assert.equal(total(g.prizes), 4);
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
});

test('開籤後才公開：款式數量也先藏起來', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, []);
  const img = (k: string) => `https://img.test/${k}.png`;
  ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'A', name: 'A賞', variants: [{ imageUrl: img('x'), remaining: 1 }, { imageUrl: img('y'), remaining: 1 }] }));
  ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
  const g = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
  assert.equal(g.prizes[0].remaining, 2);
  assert.deepEqual(g.prizes[0].variants.map((v: { remaining: number; total: number }) => [v.remaining, v.total]), [[1, 1], [1, 1]]);
});
