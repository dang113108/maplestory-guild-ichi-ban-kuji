import { test } from 'node:test';
import { assert, ok } from './assert.ts';
import { ALICE, BOB, OWNER, P_HOST, openEvent, rid, standardWorld } from './world.ts';
import { handleWs } from '../src/realtime.ts';

/** 假的 Durable Object namespace：記下每個房間收到的請求 */
function fakeRooms() {
  const calls: { room: string; url: string; body: string; upgrade: string | null; session: string; due: number }[] = [];
  return {
    calls,
    idFromName: (n: string) => n,
    get: (room: string) => ({
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(String(input), init);
        calls.push({ room, url: req.url, body: req.method === 'POST' ? await req.text() : '', upgrade: req.headers.get('Upgrade'), session: req.headers.get('X-Kuji-Session') || '', due: Number((req.headers.get('X-Reveal-Due') || '0').split('@')[0]) });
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
    assert.ok(rooms.calls[0].due > 0, 'asks the room to check back for the unopened draw');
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
    assert.equal(rooms.calls[1].due, 0, 'opened: nothing left to auto-reveal, room cancels its alarm');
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
    const m = JSON.parse(rooms.calls[0].body);
    assert.equal(m.refetch, true);
    assert.equal(m.pub, undefined, 'refetch sends only the version');
  });

  await t.test('revoking a login kicks its live connections; the room learns which login a socket is', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST);
    const rooms = fakeRooms();
    w.env.ROOMS = rooms;
    const cookie = await w.login(P_HOST, ALICE);
    const res = await handleWs(w.ctx(P_HOST), new Request(`https://${P_HOST}/api/ws?eventId=${ev}`, { headers: { Upgrade: 'websocket', Origin: `https://${P_HOST}`, Cookie: cookie, 'X-Kuji-Session': 'forged' } }));
    assert.equal(res.status, 200);
    const jti = rooms.calls[0].session;
    assert.match(jti, /^[0-9a-f]{32}$/, 'worker sets the real login, not the forged header');

    ok(await w.as(P_HOST, OWNER, 'sessions.revoke', { jti }));
    await tick();
    const kicks = rooms.calls.filter((c) => c.url.endsWith('/kick'));
    assert.ok(kicks.some((k) => k.room.endsWith(':' + ev)));
    assert.deepEqual(JSON.parse(kicks[0].body).jtis, [jti]);
  });

  await t.test('opening a draw that is not yours (or already open) does not notify', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST);
    const d = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    const rooms = fakeRooms();
    w.env.ROOMS = rooms;
    ok(await w.as(P_HOST, BOB, 'draw.reveal', { eventId: ev, drawId: d.draw.id }));
    ok(await w.as(P_HOST, ALICE, 'draw.reveal', { eventId: ev, drawId: d.draw.id }));
    ok(await w.as(P_HOST, ALICE, 'draw.reveal', { eventId: ev, drawId: d.draw.id }));
    await tick();
    assert.equal(rooms.calls.length, 1, 'only the real reveal');
  });

  await t.test('drawing a prize with variants (chosen or random) still notifies and arms the alarm', async () => {
    for (const choose of [true, false]) {
      const w = await standardWorld();
      const ev = await openEvent(w, P_HOST, []);
      ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'A', name: 'A賞', choose, variants: [{ imageUrl: 'https://img.test/a.png', remaining: 3 }, { imageUrl: 'https://img.test/b.png', remaining: 3 }] }));
      const rooms = fakeRooms();
      w.env.ROOMS = rooms;
      ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
      await tick();
      assert.equal(rooms.calls.length, 1, `choose=${choose}`);
      assert.ok(rooms.calls[0].due > 0);
    }
  });

  await t.test('resending the same draw does not notify', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST);
    const reqId = rid();
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId }));
    await tick();
    const rooms = fakeRooms();
    w.env.ROOMS = rooms;
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId }));
    await tick();
    assert.equal(rooms.calls.length, 0);
  });

  await t.test('logging out kicks once; a second logout of the same login does not', async () => {
    const w = await standardWorld();
    await openEvent(w, P_HOST);
    const rooms = fakeRooms();
    w.env.ROOMS = rooms;
    const cookie = await w.login(P_HOST, ALICE);
    ok(await w.raw(P_HOST, cookie, 'logout'));
    await tick();
    const n = rooms.calls.filter((c) => c.url.endsWith('/kick')).length;
    assert.ok(n >= 1);
    const { revokeJti } = await import('../src/auth.ts');
    const jti = JSON.parse(rooms.calls.find((c) => c.url.endsWith('/kick'))!.body).jtis[0];
    await revokeJti(w.ctx(P_HOST), jti, ALICE);
    await tick();
    assert.equal(rooms.calls.filter((c) => c.url.endsWith('/kick')).length, n);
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