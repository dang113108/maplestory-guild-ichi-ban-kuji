import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, P_HOST, openEvent, rid, standardWorld } from './world.ts';

/** 假的 Rate Limiting binding：每個 key 最多 max 次 */
function fakeLimiter(max: number) {
  const hits = new Map<string, number>();
  return {
    hits,
    async limit({ key }: { key: string }) {
      const n = (hits.get(key) || 0) + 1;
      if (n > max) return { success: false };
      hits.set(key, n);
      return { success: true };
    },
  };
}

test('頻率限制', async (t) => {
  await t.test('API: per user, BUSY user-limit', async () => {
    const w = await standardWorld();
    w.env.RL_USER = fakeLimiter(2);
    ok(await w.as(P_HOST, ALICE, 'me'));
    ok(await w.as(P_HOST, ALICE, 'me'));
    const r = await w.as(P_HOST, ALICE, 'me');
    fails(r, 'BUSY');
    assert.equal(r.reason, 'user-limit');
    ok(await w.as(P_HOST, BOB, 'me')); // 別人不受影響
  });

  await t.test('draw: new draws limited, resending same reqId is not', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST);
    ok(await w.as(P_HOST, (await import('./world.ts')).OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 5 }));
    w.env.RL_DRAW = fakeLimiter(1);
    const req = rid();
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: req }));
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: req }));
    const r = await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() });
    fails(r, 'BUSY');
    assert.equal(r.reason, 'cooldown');
  });

  await t.test('login: space-wide limit shows message', async () => {
    const w = await standardWorld();
    w.env.RL_LOGIN = fakeLimiter(1);
    assert.ok((await w.oauth(P_HOST, ALICE)).cookie);
    const r = await w.oauth(P_HOST, BOB);
    assert.equal(r.cookie, null);
    assert.match(decodeURIComponent(r.location), /登入人數過多/);
  });

  await t.test('binding that throws: allow', async () => {
    const w = await standardWorld();
    w.env.RL_USER = { limit: async () => { throw new Error('down'); } };
    ok(await w.as(P_HOST, ALICE, 'me'));
  });
});