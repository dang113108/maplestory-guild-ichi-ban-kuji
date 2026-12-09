import { test } from 'node:test';
import { assert, ok } from './assert.ts';
import { ALICE, GUILD, MIN, P_HOST, ROLE_A, openEvent, rid, standardWorld } from './world.ts';
import { handleApi } from '../src/router.ts';

test('display roles: answer from cache, refresh in background; draws still check Discord', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, undefined, { roles: [{ id: ROLE_A, label: 'A' }] });
  const cookie = await w.login(P_HOST, ALICE);
  const jobs: Promise<unknown>[] = [];
  const call = async (action: string, payload: unknown = {}) => {
    const req = new Request(`https://${P_HOST}/api`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `https://${P_HOST}`, Cookie: cookie }, body: JSON.stringify({ action, payload }) });
    const res = await handleApi({ ...w.ctx(P_HOST), waitUntil: (p) => void jobs.push(p) }, req);
    return (await res.json()) as { ok: boolean; data?: any; code?: string };
  };

  // 6 分鐘後拿到身分組：me 先用舊的回（不等 Discord），背景去問
  w.now += 6 * MIN;
  w.setMember(GUILD, ALICE, { roles: [ROLE_A], name: 'NA' });
  const before = w.memberCalls;
  ok(await call('me'));
  assert.equal(jobs.length, 1, 'refresh scheduled in background');
  await Promise.all(jobs);
  assert.equal(w.memberCalls, before + 1);
  // 背景更新完：下一次就看得到活動
  const list = ok(await call('events.list'));
  assert.ok(list.some((x: { id: string }) => x.id === ev));

  // 抽獎不吃背景更新：身分組被拿掉後，超過 10 分鐘的抽獎一定重新問 Discord
  w.now += 11 * MIN;
  w.setMember(GUILD, ALICE, { roles: [], name: 'NA' });
  const r = await call('event.draw', { eventId: ev, reqId: rid() });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'FORBIDDEN');
});
