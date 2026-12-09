import { test } from 'node:test';
import { assert, ok } from './assert.ts';
import { ALICE, OWNER, P_HOST, openEvent, rid, standardWorld } from './world.ts';
import { handleWs } from '../src/realtime.ts';

/** 假的 Durable Object namespace：記下每個房間收到的請求 */
function fakeRooms() {
  const calls: { room: string; url: string; body: string; upgrade: string | null }[] = [];
  return {
    calls,
    idFromName: (n: string) => n,
    get: (room: string) => ({
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(String(input), init);
        calls.push({ room, url: req.url, body: req.method === 'POST' ? await req.text() : '', upgrade: req.headers.get('Upgrade') });
        return new Response('ok');
      },
    }),
  };
}
const tick = () => new Promise((r) => setTimeout(r, 30));

test('即時更新', async (t) => {
  await t.test('draw pushes the pool right away; the wall entry comes when the drawer opens it', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST);
    const rooms = fakeRooms();
    w.env.ROOMS = rooms;
    const d = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    await tick();
    assert.equal(rooms.calls.length, 1);
    const first = JSON.parse(rooms.calls[0].body);
    assert.equal(first.pub.publicDraws.length, 0);
    assert.equal(first.pub.prizes.reduce((s: number, p: { remaining: number }) => s + p.remaining, 0), 5);
    ok(await w.as(P_HOST, ALICE, 'draw.reveal', { eventId: ev, drawId: d.draw.id }));
    await tick();
    assert.equal(rooms.calls.length, 2);
    assert.ok(rooms.calls[1].room.endsWith(':' + ev));
    const msg = JSON.parse(rooms.calls[1].body);
    assert.equal(msg.refetch, false);
    assert.equal(msg.pub.publicDraws.length, 1);
    assert.equal(msg.pub.publicDraws[0].discordId, undefined, 'no discord id in push');
    assert.ok(msg.v > 1);
    assert.equal(msg.pub.prizes.reduce((s: number, p: { remaining: number }) => s + p.remaining, 0), 5);
  });

  await t.test('admin changes that affect personal state ask to refetch; reads do not notify', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST);
    const rooms = fakeRooms();
    w.env.ROOMS = rooms;
    ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 3 }));
    ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
    await tick();
    assert.equal(rooms.calls.length, 1);
    assert.equal(JSON.parse(rooms.calls[0].body).refetch, true);
  });

  await t.test('websocket: needs same origin, login and event access', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST, undefined, { roles: [{ id: '200000000000000001', label: 'A' }] });
    const rooms = fakeRooms();
    w.env.ROOMS = rooms;
    const ws = (cookie: string | null, origin = `https://${P_HOST}`) => {
      const headers: Record<string, string> = { Upgrade: 'websocket', Origin: origin };
      if (cookie) headers.Cookie = cookie;
      return handleWs(w.ctx(P_HOST), new Request(`https://${P_HOST}/api/ws?eventId=${ev}`, { headers }));
    };
    const owner = await w.login(P_HOST, OWNER);
    assert.equal((await ws(owner, 'https://evil.test')).status, 403);
    assert.equal((await ws(null)).status, 403);
    assert.equal((await ws(await w.login(P_HOST, ALICE))).status, 403, 'no role, event hidden');
    assert.equal((await ws(owner)).status, 200);
    assert.equal(rooms.calls.length, 1);
    assert.equal(rooms.calls[0].upgrade, 'websocket');
  });
});