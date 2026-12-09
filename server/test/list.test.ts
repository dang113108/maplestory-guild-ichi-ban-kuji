import { test } from 'node:test';
import { assert, ok } from './assert.ts';
import { OWNER, P_HOST, openEvent, standardWorld } from './world.ts';

test('event list: by number, filter by status', async () => {
  const w = await standardWorld();
  const e1 = await openEvent(w, P_HOST);
  const e2 = await openEvent(w, P_HOST);
  const e3 = await openEvent(w, P_HOST);
  // e1 改成很晚才開始：照編號排，位置不變；狀態變成即將開始
  const iso = (ms: number) => new Date(ms).toISOString();
  ok(await w.as(P_HOST, OWNER, 'event.update', { eventId: e1, name: '測試活動', description: '', startAt: iso(w.now + 86400e3), endAt: iso(w.now + 2 * 86400e3) }));
  ok(await w.as(P_HOST, OWNER, 'event.setClosed', { eventId: e3, closed: true }));

  const all = ok(await w.as(P_HOST, OWNER, 'events.list', { page: 0 }));
  assert.deepEqual(all.items.map((x: { id: string }) => x.id), [e3, e2, e1]);
  assert.deepEqual(all.counts, { all: 3, open: 1, upcoming: 1, closed: 1 });

  const ids = async (filter: string) => ok(await w.as(P_HOST, OWNER, 'events.list', { page: 0, filter })).items.map((x: { id: string }) => x.id);
  assert.deepEqual(await ids('open'), [e2]);
  assert.deepEqual(await ids('upcoming'), [e1]);
  assert.deepEqual(await ids('closed'), [e3]);
  assert.deepEqual(await ids('bogus'), [e3, e2, e1], 'unknown filter = all');
  const r = ok(await w.as(P_HOST, OWNER, 'events.list', { page: 0, filter: 'open' }));
  assert.equal(r.total, 1);
});
