import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, CAROL, DAVE, OWNER, P_HOST, standardWorld } from './world.ts';

test('one-time create grants', async (t) => {
  const w = await standardWorld();
  const make = (name: string) => ({ name, startAt: new Date(w.now).toISOString(), endAt: new Date(w.now + 9e6).toISOString() });
  ok(await w.as(P_HOST, OWNER, 'eventCreator.save', { discordId: ALICE, enabled: true }));

  await t.test('only full creators can grant / list', async () => {
    fails(await w.as(P_HOST, BOB, 'createGrants.list'), 'FORBIDDEN');
    fails(await w.as(P_HOST, BOB, 'createGrant.save', { discordId: CAROL, enabled: true }), 'FORBIDDEN');
    const me = ok(await w.as(P_HOST, BOB, 'me'));
    assert.equal(me.canCreateEvents, false);
    assert.equal(ok(await w.as(P_HOST, ALICE, 'me')).canGrantCreate, true);
  });

  await t.test('grant once → create → used up → grant again', async () => {
    const r = ok(await w.as(P_HOST, ALICE, 'createGrant.save', { discordId: BOB, enabled: true }));
    assert.deepEqual(r.grants.map((g: { discordId: string; grantedBy: string }) => [g.discordId, g.grantedBy]), [[BOB, ALICE]]);
    fails(await w.as(P_HOST, ALICE, 'createGrant.save', { discordId: BOB, enabled: true }), 'BAD_REQUEST', /已經有一次/);
    const me = ok(await w.as(P_HOST, BOB, 'me'));
    assert.deepEqual([me.canCreateEvents, me.createOnce, me.canGrantCreate], [true, true, false]);
    // 一次權限的人不能再轉給別人
    fails(await w.as(P_HOST, BOB, 'createGrant.save', { discordId: CAROL, enabled: true }), 'FORBIDDEN');
    ok(await w.as(P_HOST, BOB, 'guild.roles'));
    const ev = ok(await w.as(P_HOST, BOB, 'event.create', make('Bob 的活動'))).eventId;
    const g = ok(await w.as(P_HOST, BOB, 'event.adminData', { eventId: ev }));
    assert.ok(g.perms.prize && g.perms.access, 'creator becomes full admin');
    assert.equal(ok(await w.as(P_HOST, BOB, 'me')).canCreateEvents, false);
    fails(await w.as(P_HOST, BOB, 'event.create', make('第二次')), 'FORBIDDEN');
    assert.deepEqual(ok(await w.as(P_HOST, ALICE, 'createGrants.list')).grants, []);
    ok(await w.as(P_HOST, OWNER, 'createGrant.save', { discordId: BOB, enabled: true }));
    ok(await w.as(P_HOST, BOB, 'event.create', make('再一次')));
    const logs = ok(await w.as(P_HOST, OWNER, 'logs.list', { filter: 'perm' }));
    assert.ok(logs.items.some((l: { action: string }) => l.action === 'createGrant.save'));
    const h = ok(await w.as(P_HOST, ALICE, 'createGrants.list')).history;
    assert.deepEqual(
      h.map((x: { kind: string; byId: string; targetId: string; eventName: string }) => [x.kind, x.byId, x.targetId, x.eventName]),
      [['used', OWNER, BOB, '再一次'], ['grant', OWNER, BOB, ''], ['used', ALICE, BOB, 'Bob 的活動'], ['grant', ALICE, BOB, '']],
    );
  });

  await t.test('revoke', async () => {
    ok(await w.as(P_HOST, ALICE, 'createGrant.save', { discordId: CAROL, enabled: true }));
    ok(await w.as(P_HOST, OWNER, 'createGrant.save', { discordId: CAROL, enabled: false }));
    fails(await w.as(P_HOST, CAROL, 'event.create', make('x')), 'FORBIDDEN');
    fails(await w.as(P_HOST, OWNER, 'createGrant.save', { discordId: CAROL, enabled: false }), 'NOT_FOUND');
  });

  await t.test('cannot grant to creators / owner; bad id', async () => {
    fails(await w.as(P_HOST, ALICE, 'createGrant.save', { discordId: OWNER, enabled: true }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'createGrant.save', { discordId: ALICE, enabled: true }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'createGrant.save', { discordId: '123', enabled: true }), 'BAD_REQUEST');
  });

  await t.test('grant used up between check and write: nothing is created', async () => {
    ok(await w.as(P_HOST, ALICE, 'createGrant.save', { discordId: DAVE, enabled: true }));
    const before = (w.d1.db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;
    const logsBefore = (w.d1.db.prepare('SELECT COUNT(*) AS n FROM audit_log').get() as { n: number }).n;
    w.d1.beforeBatch = () => {
      w.d1.db.exec(`DELETE FROM create_grants WHERE discord_id = '${DAVE}'`);
      w.d1.beforeBatch = undefined;
    };
    fails(await w.as(P_HOST, DAVE, 'event.create', make('同時')), 'FORBIDDEN');
    assert.equal((w.d1.db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n, before);
    assert.equal((w.d1.db.prepare('SELECT COUNT(*) AS n FROM event_admins WHERE discord_id = ?').get(DAVE) as { n: number }).n, 0);
    assert.equal((w.d1.db.prepare('SELECT COUNT(*) AS n FROM audit_log').get() as { n: number }).n, logsBefore);
  });
});

test('grant: promotion clears it, no double log', async () => {
  const w = await standardWorld();
  ok(await w.as(P_HOST, OWNER, 'eventCreator.save', { discordId: ALICE, enabled: true }));
  ok(await w.as(P_HOST, ALICE, 'createGrant.save', { discordId: DAVE, enabled: true }));
  // 升成建立者再拿掉：之前的一次權限不會冒回來
  ok(await w.as(P_HOST, OWNER, 'eventCreator.save', { discordId: DAVE, enabled: true }));
  ok(await w.as(P_HOST, OWNER, 'eventCreator.save', { discordId: DAVE, enabled: false }));
  const me = ok(await w.as(P_HOST, DAVE, 'me'));
  assert.deepEqual([me.canCreateEvents, me.createOnce], [false, false]);
  // 紀錄：給一次就一筆
  const h = ok(await w.as(P_HOST, ALICE, 'createGrants.list')).history.filter((x: { kind: string; targetId: string }) => x.kind === 'grant' && x.targetId === DAVE);
  assert.equal(h.length, 1);
});
