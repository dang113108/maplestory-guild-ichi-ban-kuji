import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, OWNER, P_HOST, openEvent, rid, standardWorld } from './world.ts';
import { handleWs } from '../src/realtime.ts';
import { PushGate } from '../src/room.ts';

/** 假的 Durable Object namespace：記下每個房間收到的請求（節流閘的詢問另外記，gap=0 等於不節流） */
function fakeRooms(gap = 0) {
  const calls: { room: string; url: string; body: string; upgrade: string | null; due: number }[] = [];
  const gates = new Map<string, PushGate>();
  return {
    calls,
    idFromName: (n: string) => n,
    get: (room: string) => ({
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(String(input), init);
        if (req.url.endsWith('/gate')) {
          if (!gates.has(room)) gates.set(room, new PushGate(gap));
          return Response.json(gates.get(room)!.ask(Date.now(), req.headers.get('X-Gate') === 'trailing'));
        }
        calls.push({ room, url: req.url, body: req.method === 'POST' ? await req.text() : '', upgrade: req.headers.get('Upgrade'), due: Number((req.headers.get('X-Reveal-Due') || '0').split('@')[0]) });
        return new Response('ok');
      },
    }),
  };
}
const tick = () => new Promise((r) => setTimeout(r, 30));

test('即時更新', async (t) => {
  await t.test('測試模式：不直接推資料（測試抽的籤），只叫大家重讀；一般人重讀會被擋', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST);
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
    const rooms = fakeRooms();
    w.env.ROOMS = rooms;
    const d = ok(await w.as(P_HOST, OWNER, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, OWNER, 'draw.reveal', { eventId: ev, drawId: d.draw.id }));
    await tick();
    assert.ok(rooms.calls.length >= 1);
    for (const c of rooms.calls) {
      const m = JSON.parse(c.body);
      assert.equal(m.refetch, true);
      assert.equal(m.pub, undefined);
    }
    fails(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }), 'EVENT_CLOSED');
  });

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

  await t.test('全體加抽：預約後房間鬧鐘設在生效時間；到時讀活動時標生效、叫大家重讀並取消鬧鐘', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST);
    const rooms = fakeRooms();
    w.env.ROOMS = rooms;
    const r = ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: [], delayMin: 5 }));
    await tick();
    const at = Date.parse(r.bonusRounds[0].at);
    assert.equal(rooms.calls.at(-1)!.due, at + 2000);
    w.advance(5 * 60_000 + 2000);
    ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
    await tick();
    const last = rooms.calls.at(-1)!;
    assert.equal(JSON.parse(last.body).refetch, true);
    assert.equal(last.due, 0);
  });

  await t.test('全體加抽：過了生效時間還沒標，別人抽獎的推送不會把鬧鐘取消', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST);
    const rooms = fakeRooms();
    w.env.ROOMS = rooms;
    const r = ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: [], delayMin: 5 }));
    const at = Date.parse(r.bonusRounds[0].at);
    w.advance(10 * 60_000);
    const d = ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, BOB, 'draw.reveal', { eventId: ev, drawId: d.draw.id }));
    await tick();
    assert.equal(rooms.calls.at(-1)!.due, at + 2000);
  });

  await t.test('全體加抽：測試模式中到期，結束測試時房間鬧鐘補上', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST);
    const rooms = fakeRooms();
    w.env.ROOMS = rooms;
    const r = ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: [], delayMin: 5 }));
    const at = Date.parse(r.bonusRounds[0].at);
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
    await tick();
    assert.equal(rooms.calls.at(-1)!.due, 0);
    w.advance(10 * 60_000);
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: false }));
    await tick();
    assert.equal(rooms.calls.at(-1)!.due, at + 2000);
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

  await t.test('logging out does not wake any room; the old login is refused on its next read', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST);
    const rooms = fakeRooms();
    w.env.ROOMS = rooms;
    const cookie = await w.login(P_HOST, ALICE);
    const res = await handleWs(w.ctx(P_HOST), new Request(`https://${P_HOST}/api/ws?eventId=${ev}`, { headers: { Upgrade: 'websocket', Origin: `https://${P_HOST}`, Cookie: cookie } }));
    assert.equal(res.status, 200);
    const n = rooms.calls.length;
    ok(await w.raw(P_HOST, cookie, 'logout'));
    await tick();
    assert.equal(rooms.calls.length, n, 'no room call');
    fails(await w.raw(P_HOST, cookie, 'event.get', { eventId: ev }), 'AUTH_REVOKED');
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


  await t.test('burst of draws is merged: one push now, one trailing push with everything', async () => {
    const w = await standardWorld();
    const ev = await openEvent(w, P_HOST);
    const rooms = fakeRooms(500);
    w.env.ROOMS = rooms;
    for (const u of [ALICE, BOB, OWNER]) ok(await w.as(P_HOST, u, 'event.draw', { eventId: ev, reqId: rid() }));
    await tick();
    assert.equal(rooms.calls.length, 1, 'first push goes out right away');
    await new Promise((r) => setTimeout(r, 650));
    assert.equal(rooms.calls.length, 2, 'the rest merged into one trailing push');
    const last = JSON.parse(rooms.calls[1].body);
    assert.equal(last.pub.prizes.reduce((s: number, p: { remaining: number }) => s + p.remaining, 0), 3, 'trailing push has all three draws');
  });

  await t.test('push gate: stale pending does not block forever', () => {
    const g = new PushGate(1000);
    assert.deepEqual(g.ask(0, false), { go: true });
    assert.deepEqual(g.ask(10, false), { go: false, later: true, wait: 990 });
    assert.deepEqual(g.ask(20, false), { go: false });
    // 補推的人沒回來：10 秒後的變動自己推
    assert.equal(g.ask(20_000, false).go, true);
  });

  await t.test('push gate: a lost trailing push stops blocking soon after it was due', () => {
    const g = new PushGate(1000);
    g.ask(0, false);
    assert.equal(g.ask(10, false).later, true);
    assert.deepEqual(g.ask(2_500, false), { go: false }, 'still within grace');
    assert.equal(g.ask(3_100, false).go, true, 'past nextAt + grace: push again');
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