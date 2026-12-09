import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, GUILD, OWNER, P_HOST, standardWorld } from './world.ts';

type Admin = { discordId: string; tempUntil?: string };
type Log = { action: string };

test('擁有者：所有活動唯讀檢視、臨時管理員', async (t) => {
  const w = await standardWorld();
  ok(await w.as(P_HOST, OWNER, 'eventCreator.save', { discordId: BOB, enabled: true }));
  const ev = ok(await w.as(P_HOST, BOB, 'event.create', { name: 'bob 的活動', startAt: new Date(w.now + 3600e3).toISOString(), endAt: new Date(w.now + 9e6).toISOString() })).eventId;
  ok(await w.as(P_HOST, BOB, 'prize.save', { eventId: ev, tier: 'A 賞', name: 'a', remaining: 2 }));

  await t.test('not an admin of events created by others, but can see everything read-only', async () => {
    const item = ok(await w.as(P_HOST, OWNER, 'events.list', {})).find((x: { id: string }) => x.id === ev);
    assert.equal(item.isAdmin, false);
    assert.equal(item.canView, true);
    assert.equal(item.canEnter, true); // 還沒開始也能進
    const g = ok(await w.as(P_HOST, OWNER, 'event.get', { eventId: ev }));
    assert.equal(g.perms.view, true);
    assert.equal(g.perms.prize, false);
    assert.ok(!g.admins.some((a: Admin) => a.discordId === OWNER), '擁有者不在管理員名單');
    const a = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
    assert.equal(a.perms.readOnly, true);
    assert.ok(Array.isArray(a.users) && a.logs, '權限類資料也看得到');
    ok(await w.as(P_HOST, OWNER, 'logs.list', { eventId: ev }));
  });

  await t.test('read-only owner cannot change anything', async () => {
    fails(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'B 賞', name: 'b', remaining: 1 }), 'FORBIDDEN');
    fails(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: ALICE, canAccess: true }), 'FORBIDDEN');
    fails(await w.as(P_HOST, OWNER, 'event.update', { eventId: ev, name: 'x', startAt: new Date(w.now).toISOString(), endAt: new Date(w.now + 9e6).toISOString() }), 'FORBIDDEN');
  });

  await t.test('only the owner can open temp admin', async () => {
    fails(await w.as(P_HOST, BOB, 'owner.tempAdmin', { eventId: ev, enable: true, minutes: 30 }), 'FORBIDDEN');
    fails(await w.as(P_HOST, ALICE, 'owner.tempAdmin', { eventId: ev, enable: true, minutes: 30 }), 'FORBIDDEN');
    fails(await w.as(P_HOST, OWNER, 'owner.tempAdmin', { eventId: ev, enable: true, minutes: 999 }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'owner.tempAdmin', { eventId: ev, enable: false }), 'BAD_REQUEST'); // 沒開過
  });

  await t.test('temp admin: full perms, public log, listed with expiry', async () => {
    const a = ok(await w.as(P_HOST, OWNER, 'owner.tempAdmin', { eventId: ev, enable: true, minutes: 30 }));
    assert.equal(a.perms.readOnly, false);
    assert.ok(a.perms.tempUntil);
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'B 賞', name: 'b', remaining: 1 }));
    const g = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
    assert.ok(g.admins.find((x: Admin) => x.discordId === OWNER)?.tempUntil, '名單上標成臨時');
    const pub = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })).publicLog.items as Log[];
    assert.ok(pub.some((l) => l.action === 'eventAdmin.temp'), '公開紀錄');
  });

  await t.test('temp admin expires by itself', async () => {
    w.advance(31 * 60_000);
    fails(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'C 賞', name: 'c', remaining: 1 }), 'FORBIDDEN');
    const a = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
    assert.equal(a.perms.readOnly, true);
    assert.ok(!a.admins.some((x: Admin) => x.discordId === OWNER));
  });

  await t.test('end early', async () => {
    ok(await w.as(P_HOST, OWNER, 'owner.tempAdmin', { eventId: ev, enable: true, minutes: 60 }));
    const a = ok(await w.as(P_HOST, OWNER, 'owner.tempAdmin', { eventId: ev, enable: false }));
    assert.equal(a.perms.readOnly, true);
    fails(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'C 賞', name: 'c', remaining: 1 }), 'FORBIDDEN');
    const pub = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })).publicLog.items as Log[];
    assert.ok(pub.some((l) => l.action === 'eventAdmin.tempEnd'));
  });

  await t.test('temp owner cannot edit own row (would skip the public log)', async () => {
    ok(await w.as(P_HOST, OWNER, 'owner.tempAdmin', { eventId: ev, enable: true, minutes: 30 }));
    fails(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: OWNER }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: OWNER, canPrize: true, canAccess: true }), 'BAD_REQUEST');
  });

  await t.test('another admin promoting a temp owner makes it permanent', async () => {
    ok(await w.as(P_HOST, BOB, 'eventAdmin.save', { eventId: ev, discordId: OWNER, canPrize: true, canAccess: true }));
    w.advance(31 * 60_000);
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'C 賞', name: 'c', remaining: 1 }));
    ok(await w.as(P_HOST, BOB, 'eventAdmin.save', { eventId: ev, discordId: OWNER })); // 移除，回到下一個測試的前提
  });

  await t.test('a real admin needs no temp admin; adding the owner normally works', async () => {
    ok(await w.as(P_HOST, BOB, 'eventAdmin.save', { eventId: ev, discordId: OWNER, canPrize: true, canAccess: true }));
    fails(await w.as(P_HOST, OWNER, 'owner.tempAdmin', { eventId: ev, enable: true, minutes: 30 }), 'BAD_REQUEST');
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'C 賞', name: 'c', remaining: 1 }));
    // 被移除就不是
    ok(await w.as(P_HOST, BOB, 'eventAdmin.save', { eventId: ev, discordId: OWNER }));
    fails(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'D 賞', name: 'd', remaining: 1 }), 'FORBIDDEN');
  });

  await t.test('event creator added before first login works after login', async () => {
    const NEW = '100000000000000077';
    const d = ok(await w.as(P_HOST, OWNER, 'eventCreator.save', { discordId: NEW, enabled: true }));
    assert.deepEqual(d.eventCreators.find((c: { discordId: string }) => c.discordId === NEW), { discordId: NEW, name: '' });
    w.setMember(GUILD, NEW, { roles: [], name: '新人' });
    ok(await w.as(P_HOST, NEW, 'event.create', { name: '新人的活動', startAt: new Date(w.now).toISOString(), endAt: new Date(w.now + 9e6).toISOString() }));
    const d2 = ok(await w.as(P_HOST, OWNER, 'owner.data'));
    assert.ok(d2.eventCreators.find((c: { discordId: string }) => c.discordId === NEW).name, '登入後有名字');
  });

  await t.test('events the owner creates: owner is a normal admin of them', async () => {
    const mine = ok(await w.as(P_HOST, OWNER, 'event.create', { name: '我的', startAt: new Date(w.now).toISOString(), endAt: new Date(w.now + 9e6).toISOString() })).eventId;
    const a = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: mine }));
    assert.equal(a.perms.readOnly, false);
    assert.ok(a.admins.some((x: Admin) => x.discordId === OWNER && !x.tempUntil));
  });
});
