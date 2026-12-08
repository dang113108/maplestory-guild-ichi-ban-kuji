import { test } from 'node:test';
import { assert, ok } from './assert.ts';
import { ALICE, P_HOST, openEvent, rid, standardWorld } from './world.ts';

test('錯誤分類', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);
  await w.login(P_HOST, ALICE);
  const realBatch = w.d1.batch.bind(w.d1);

  await t.test('D1 overload → OVERLOADED (front-end retries safely)', async () => {
    w.d1.batch = async () => {
      throw new Error('D1_ERROR: Database is overloaded. Requests are queued for too long.');
    };
    const r = await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: 'ovl-000001' });
    assert.equal(r.code, 'OVERLOADED');
    w.d1.batch = realBatch;
  });
  await t.test('real bug → generic ERROR without internals', async () => {
    w.d1.batch = async () => {
      throw new Error('no such column: secret_internal_name');
    };
    const r = await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() });
    assert.equal(r.code, 'ERROR');
    assert.ok(!String(r.error).includes('secret_internal_name'));
    w.d1.batch = realBatch;
  });
  await t.test('recovers; retry with same reqId draws once', async () => {
    const a = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: 'ovl-000001' }));
    const b = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: 'ovl-000001' }));
    assert.equal(a.draw.id, b.draw.id);
  });
});
