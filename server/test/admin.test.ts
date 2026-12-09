import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, CAROL, DAVE, GUILD, OWNER, P_HOST, ROLE_A, ROLE_B, openEvent, rid, standardWorld } from './world.ts';

test('活動管理權限', async (t) => {
  const w = await standardWorld();

  await t.test('owner sets default admin; copied to new events', async () => {
    fails(await w.as(P_HOST, ALICE, 'defaultAdmin.save', { discordId: BOB, canAccess: true }), 'FORBIDDEN');
    fails(await w.as(P_HOST, ALICE, 'owner.data'), 'FORBIDDEN');
    // 擁有者不再自動有全部權限：也可以被設成預設管理員（這裡設了再拿掉）
    ok(await w.as(P_HOST, OWNER, 'defaultAdmin.save', { discordId: OWNER, canAccess: true }));
    ok(await w.as(P_HOST, OWNER, 'defaultAdmin.save', { discordId: OWNER }));
    const d = ok(await w.as(P_HOST, OWNER, 'defaultAdmin.save', { discordId: BOB, canAccess: true }));
    assert.equal(d.defaultAdmins[0].discordId, BOB);
  });
  let ev = '';
  await t.test('create event validations', async () => {
    fails(await w.as(P_HOST, ALICE, 'event.create', { name: 'x', startAt: '2026-01-01', endAt: '2026-01-02' }), 'FORBIDDEN');
    fails(await w.as(P_HOST, OWNER, 'event.create', { name: 'x', startAt: '2026-01-02', endAt: '2026-01-01' }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'event.create', { name: 'x', startAt: '2026-01-01', endAt: '2026-01-02', coverUrl: 'http://x' }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'event.create', { name: 'x', startAt: '2026-01-01', endAt: '2026-01-02', coverUrl: 'javascript:alert(1)' }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'event.create', { name: 'x', startAt: '2026-01-01', endAt: '2026-01-02', roles: [{ id: 'bad' }] }), 'BAD_REQUEST');
    ev = await openEvent(w, P_HOST, []);
    const a = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
    const bob = a.admins.find((x: { discordId: string }) => x.discordId === BOB);
    assert.deepEqual([bob.canPrize, bob.canAccess], [false, true]);
    assert.equal(a.admins[0].isOwner, true);
  });
  await t.test('access-only admin cannot save prize / delete draw / grant prize perm', async () => {
    fails(await w.as(P_HOST, BOB, 'prize.save', { eventId: ev, tier: 'A', name: 'a', remaining: 1 }), 'FORBIDDEN');
    fails(await w.as(P_HOST, BOB, 'eventAdmin.save', { eventId: ev, discordId: CAROL, canPrize: true }), 'FORBIDDEN');
    ok(await w.as(P_HOST, BOB, 'eventAdmin.save', { eventId: ev, discordId: CAROL, canAccess: true }));
  });
  await t.test('cannot self-escalate; owner is modifiable like anyone (within own perms)', async () => {
    fails(await w.as(P_HOST, BOB, 'eventAdmin.save', { eventId: ev, discordId: BOB, canPrize: true, canAccess: true }), 'BAD_REQUEST');
    // 擁有者是這個活動的建立者（完整管理員）；BOB 沒有獎項權限，不能拿掉別人的獎項權限
    fails(await w.as(P_HOST, BOB, 'eventAdmin.save', { eventId: ev, discordId: OWNER, canAccess: false }), 'FORBIDDEN');
  });
  await t.test('prize validations', async () => {
    const p = { eventId: ev, tier: 'A', name: '=HYPERLINK("x")' };
    ok(await w.as(P_HOST, OWNER, 'prize.save', { ...p, remaining: 2 }));
    fails(await w.as(P_HOST, OWNER, 'prize.save', { ...p, remaining: -1 }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'prize.save', { ...p, remaining: 1.5 }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'prize.save', { ...p, remaining: '3' }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'prize.save', { ...p, remaining: true }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'prize.save', { ...p, remaining: 1, imageUrl: 'http://x' }), 'BAD_REQUEST');
    const a = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
    assert.equal(a.prizes[0].name, '=HYPERLINK("x")');
  });
  await t.test('cross-event prize edit blocked', async () => {
    const e2 = await openEvent(w, P_HOST, [['Z', 'z', 1]]);
    const z = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: e2 })).prizes[0].id;
    fails(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, prizeId: z, tier: 'A', name: 'a', remaining: 1 }), 'NOT_FOUND');
    fails(await w.as(P_HOST, OWNER, 'prize.delete', { eventId: ev, prizeId: z }), 'NOT_FOUND');
  });
  await t.test('access admin sees logs/users; prize-only admin does not', async () => {
    const a = ok(await w.as(P_HOST, BOB, 'event.adminData', { eventId: ev }));
    assert.ok(a.logs.items.length > 0);
    assert.ok(Array.isArray(a.users));
    assert.ok(Array.isArray(a.savedRoles));
    assert.equal(a.guildRoles, null); // 沒設定 Bot
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: DAVE, canPrize: true }));
    const d = ok(await w.as(P_HOST, DAVE, 'event.adminData', { eventId: ev }));
    assert.equal(d.logs, undefined);
    assert.equal(d.users, undefined);
    assert.equal(d.savedRoles, undefined);
    fails(await w.as(P_HOST, DAVE, 'logs.list', { eventId: ev }), 'FORBIDDEN');
    fails(await w.as(P_HOST, DAVE, 'draws.grant', { eventId: ev, discordId: ALICE, n: 1 }), 'FORBIDDEN');
  });
  await t.test('per-event perms isolated', async () => {
    const e3 = await openEvent(w, P_HOST, []);
    fails(await w.as(P_HOST, DAVE, 'event.adminData', { eventId: e3 }), 'FORBIDDEN');
  });
  await t.test('remove admin (both false)', async () => {
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: DAVE }));
    fails(await w.as(P_HOST, DAVE, 'event.adminData', { eventId: ev }), 'FORBIDDEN');
  });
  await t.test('reorder', async () => {
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'B', name: 'b', remaining: 1 }));
    const ids = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev })).prizes.map((p: { id: string }) => p.id);
    fails(await w.as(P_HOST, OWNER, 'prize.reorder', { eventId: ev, order: [ids[0]] }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'prize.reorder', { eventId: ev, order: [ids[0], ids[0]] }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, BOB, 'prize.reorder', { eventId: ev, order: [...ids].reverse() }), 'FORBIDDEN');
    const a = ok(await w.as(P_HOST, OWNER, 'prize.reorder', { eventId: ev, order: [...ids].reverse() }));
    assert.deepEqual(a.prizes.map((p: { id: string }) => p.id), [...ids].reverse());
    // 新增的獎品排最後
    const b = ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'C', name: 'c', remaining: 1 }));
    assert.equal(b.prizes[2].tier, 'C');
  });
  await t.test('theme', async () => {
    fails(await w.as(P_HOST, OWNER, 'event.setTheme', { eventId: ev, theme: { boxNet: 'http://x' } }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'event.setTheme', { eventId: ev, theme: { boxNet: 'javascript:1' } }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, BOB, 'event.setTheme', { eventId: ev, theme: {} }), 'FORBIDDEN');
    ok(await w.as(P_HOST, OWNER, 'event.setTheme', { eventId: ev, theme: { boxNet: 'https://img.example/a.png', junk: 'https://x' } }));
    const g = ok(await w.as(P_HOST, OWNER, 'event.get', { eventId: ev }));
    assert.deepEqual(g.event.theme, { boxNet: 'https://img.example/a.png' });
    const log = (await w.q<{ public: number }>("SELECT * FROM audit_log WHERE action = 'event.setTheme'"))[0];
    assert.equal(log.public, 0);
  });
  await t.test('event update logged publicly with before/after', async () => {
    ok(await w.as(P_HOST, OWNER, 'event.update', { eventId: ev, name: '新名稱', startAt: new Date(w.now - 1000).toISOString(), endAt: new Date(w.now + 9e6).toISOString() }));
    const pub = ok(await w.as(P_HOST, OWNER, 'event.publicLog', { eventId: ev })).items;
    const u = pub.find((l: { action: string }) => l.action === 'event.update');
    assert.equal(JSON.parse(u.detail).after.name, '新名稱');
  });
  await t.test('public log of a hidden prize keeps per-variant counts but no image urls', async () => {
    const vs = [{ imageUrl: 'https://img.test/secret-a.png', remaining: 2, name: '秘密A' }, { imageUrl: 'https://img.test/secret-b.png', remaining: 1 }];
    const a = ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'Z', name: '神秘', hidden: true, variants: vs }));
    const pz = a.prizes.find((p: { name: string }) => p.name === '神秘');
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, prizeId: pz.id, tier: 'Z', name: '神秘', hidden: true, variants: [{ ...vs[0], id: pz.variants[0].id, remaining: 3 }, { ...vs[1], id: pz.variants[1].id }] }));
    const items = ok(await w.as(P_HOST, ALICE, 'event.publicLog', { eventId: ev })).items as { action: string; detail: string }[];
    const mine = items.filter((l) => /^prize\.(create|update)$/.test(l.action) && l.detail.includes('神秘'));
    assert.equal(mine.length, 2);
    for (const l of mine) assert.ok(!/secret|秘密A|img\.test/.test(l.detail), l.detail);
    assert.deepEqual(JSON.parse(mine.find((l) => l.action === 'prize.update')!.detail).after.variants, [{ remaining: 3 }, { remaining: 1 }]);
    // 後台的完整紀錄照舊
    const full = ok(await w.as(P_HOST, OWNER, 'logs.list', { eventId: ev })).items as { action: string; detail: string }[];
    assert.ok(full.some((l) => l.action === 'prize.create' && l.detail.includes('secret-a.png')));
  });
  await t.test('deleting an unopened draw of a hidden prize does not reveal which variant it was', async () => {
    const e2 = await openEvent(w, P_HOST, []);
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: e2, tier: 'Y', name: '暗盒', hidden: true, variants: [{ imageUrl: 'https://img.test/hid-1.png', remaining: 1, name: '暗款' }] }));
    const d = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: e2, reqId: rid() }));
    ok(await w.as(P_HOST, OWNER, 'draw.delete', { eventId: e2, drawId: d.draw.id, restock: true, reason: '測試' }));
    const items = ok(await w.as(P_HOST, BOB, 'event.publicLog', { eventId: e2 })).items as { action: string; detail: string }[];
    const del = items.find((l) => l.action === 'draw.delete')!;
    assert.ok(del, 'logged publicly');
    assert.ok(!/hid-1|暗款|variantId/.test(del.detail), del.detail);
    assert.equal(JSON.parse(del.detail).draw.prizeName, '暗盒', 'text the log line needs is still there');
  });
  await t.test('public detail drops teaser images and variant names at any depth', async () => {
    const { sanitizePublicDetail } = await import('../src/log.ts');
    const out = JSON.parse(sanitizePublicDetail(JSON.stringify({ name: '獎', after: { variants: [{ imageUrl: 'https://a', teaserUrl: 'https://t', name: '款名', remaining: 2 }] } })));
    assert.deepEqual(out, { name: '獎', after: { variants: [{ remaining: 2 }] } });
  });
});

test('紀錄', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);
  for (let i = 0; i < 120; i++) ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: (i % 2) + 2 }));
  await t.test('logs paged (100 per page, newest first)', async () => {
    const p0 = ok(await w.as(P_HOST, OWNER, 'logs.list', { eventId: ev, offset: 0 }));
    assert.equal(p0.items.length, 100);
    assert.ok(p0.total > 120);
    const p1 = ok(await w.as(P_HOST, OWNER, 'logs.list', { eventId: ev, offset: 100 }));
    assert.equal(p1.items.length, p0.total - 100);
    assert.equal(p1.items.at(-1).action, 'event.create');
  });
  await t.test('public log paged, no discord ids', async () => {
    const p = ok(await w.as(P_HOST, ALICE, 'event.publicLog', { eventId: ev, offset: 100 }));
    assert.ok(p.items.length > 0);
    assert.ok(!JSON.stringify(p).includes(OWNER));
    assert.equal(p.items[0].actorId, undefined);
  });
  await t.test('global logs owner only, with filters', async () => {
    fails(await w.as(P_HOST, ALICE, 'logs.list', {}), 'FORBIDDEN');
    ok(await w.as(P_HOST, OWNER, 'defaultAdmin.save', { discordId: BOB, canAccess: true }));
    const all = ok(await w.as(P_HOST, OWNER, 'logs.list', {}));
    assert.ok(all.total > 120);
    const glob = ok(await w.as(P_HOST, OWNER, 'logs.list', { filter: { eventId: '-' } }));
    assert.ok(glob.items.every((l: { eventId: string }) => l.eventId === ''));
    assert.ok(glob.items.length >= 1);
    const byAction = ok(await w.as(P_HOST, OWNER, 'logs.list', { filter: { actions: ['prize.create'] } }));
    assert.equal(byAction.total, 3);
    const byActor = ok(await w.as(P_HOST, OWNER, 'logs.list', { filter: { actorId: ALICE } }));
    assert.equal(byActor.total, 0);
    const byEvent = ok(await w.as(P_HOST, OWNER, 'logs.list', { filter: { eventId: ev } }));
    assert.ok(byEvent.items.every((l: { eventId: string }) => l.eventId === ev));
  });
  await t.test('audit_log cannot be updated or deleted, even with raw SQL', () => {
    assert.throws(() => w.d1.db.exec("UPDATE audit_log SET action = 'x'"), /append-only/);
    assert.throws(() => w.d1.db.exec('DELETE FROM audit_log'), /append-only/);
    assert.throws(() => w.d1.db.exec("INSERT OR REPLACE INTO audit_log (id, space_id, time, actor_id, actor_name, action) VALUES (1, 's', 0, 'a', 'a', 'x')"), /append-only/);
  });
});

test('身分組清單與記住的身分組', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [], { roles: [{ id: ROLE_A, label: '我取的A' }] });
  await t.test('saved roles remembered from create', async () => {
    const r = ok(await w.as(P_HOST, OWNER, 'guild.roles'));
    assert.equal(r.roles, null);
    assert.deepEqual(r.saved, [{ id: ROLE_A, label: '我取的A' }]);
  });
  await t.test('label updated by setRoles', async () => {
    ok(await w.as(P_HOST, OWNER, 'event.setRoles', { eventId: ev, roles: [{ id: ROLE_A, label: '新A' }, { id: ROLE_B, label: 'B' }] }));
    const r = ok(await w.as(P_HOST, OWNER, 'guild.roles'));
    assert.deepEqual(r.saved.map((x: { label: string }) => x.label).sort(), ['B', '新A']);
  });
  await t.test('with bot: real names win; bot/everyone excluded', async () => {
    w.botToken = true;
    const r = ok(await w.as(P_HOST, OWNER, 'guild.roles'));
    assert.deepEqual(r.roles.map((x: { id: string }) => x.id), [ROLE_A, ROLE_B]);
    ok(await w.as(P_HOST, OWNER, 'event.setRoles', { eventId: ev, roles: [{ id: ROLE_A, label: '亂取' }] }));
    const a = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
    assert.equal(a.event.allowedRoles[0].label, '真實A');
    w.botToken = false;
  });
  await t.test('guild.roles needs creator', async () => fails(await w.as(P_HOST, ALICE, 'guild.roles'), 'FORBIDDEN'));
  await t.test('forget: rules', async () => {
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: DAVE, canPrize: true }));
    fails(await w.as(P_HOST, DAVE, 'roles.forget', { id: ROLE_A, eventId: ev }), 'FORBIDDEN');
    fails(await w.as(P_HOST, ALICE, 'roles.forget', { id: ROLE_A }), 'FORBIDDEN');
    const r = ok(await w.as(P_HOST, OWNER, 'roles.forget', { id: ROLE_A }));
    assert.ok(!r.saved.some((x: { id: string }) => x.id === ROLE_A));
    const a = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
    assert.equal(a.event.allowedRoles[0].id, ROLE_A); // 活動本身不受影響
  });
});

test('活動建立者', async (t) => {
  const w = await standardWorld();
  await t.test('only owner assigns; owner cannot be target', async () => {
    fails(await w.as(P_HOST, ALICE, 'eventCreator.save', { discordId: BOB, enabled: true }), 'FORBIDDEN');
    fails(await w.as(P_HOST, OWNER, 'eventCreator.save', { discordId: OWNER, enabled: true }), 'BAD_REQUEST');
    assert.equal(ok(await w.as(P_HOST, BOB, 'me')).canCreateEvents, false);
    ok(await w.as(P_HOST, OWNER, 'eventCreator.save', { discordId: BOB, enabled: true }));
    assert.equal(ok(await w.as(P_HOST, BOB, 'me')).canCreateEvents, true);
  });
  let ev = '';
  await t.test('creator creates event and is its full admin (once)', async () => {
    ok(await w.as(P_HOST, OWNER, 'defaultAdmin.save', { discordId: BOB, canAccess: true }));
    ok(await w.as(P_HOST, BOB, 'guild.roles'));
    ev = ok(await w.as(P_HOST, BOB, 'event.create', { name: 'bob的', startAt: new Date(w.now).toISOString(), endAt: new Date(w.now + 9e6).toISOString(), roles: [{ id: ROLE_A, label: 'A' }] })).eventId;
    const a = ok(await w.as(P_HOST, BOB, 'event.adminData', { eventId: ev }));
    const mine = a.admins.filter((x: { discordId: string }) => x.discordId === BOB);
    assert.equal(mine.length, 1);
    assert.deepEqual([mine[0].canPrize, mine[0].canAccess], [true, true]);
  });
  await t.test('creator without role still sees own event; others do not', async () => {
    const list = ok(await w.as(P_HOST, BOB, 'events.list', {}));
    assert.equal(list.length, 1);
    assert.equal(ok(await w.as(P_HOST, ALICE, 'events.list', {})).length, 0);
  });
  await t.test('organizer (event creator) shows on the list and the event page', async () => {
    const list = ok(await w.as(P_HOST, BOB, 'events.list', {}));
    assert.equal(list[0].organizer.discordId, BOB);
    assert.ok(list[0].organizer.name);
    const g = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
    assert.deepEqual(g.organizer, list[0].organizer);
    assert.ok(g.admins.every((a: { avatar?: unknown }) => typeof a.avatar === 'string'));
  });
  await t.test('admin without role: hidden from list, manage page works', async () => {
    ok(await w.as(P_HOST, BOB, 'eventAdmin.save', { eventId: ev, discordId: CAROL, canAccess: true }));
    assert.equal(ok(await w.as(P_HOST, CAROL, 'events.list', {})).length, 0);
    fails(await w.as(P_HOST, CAROL, 'event.get', { eventId: ev }), 'FORBIDDEN');
    ok(await w.as(P_HOST, CAROL, 'event.adminData', { eventId: ev }));
  });
  await t.test('creator cannot manage others events or owner settings', async () => {
    ok(await w.as(P_HOST, OWNER, 'defaultAdmin.save', { discordId: BOB })); // 不再是預設管理員
    const other = await openEvent(w, P_HOST, []);
    fails(await w.as(P_HOST, BOB, 'event.adminData', { eventId: other }), 'FORBIDDEN');
    fails(await w.as(P_HOST, BOB, 'owner.data'), 'FORBIDDEN');
  });
  await t.test('removed creator cannot create, keeps own event admin', async () => {
    ok(await w.as(P_HOST, OWNER, 'eventCreator.save', { discordId: BOB, enabled: false }));
    fails(await w.as(P_HOST, BOB, 'event.create', { name: 'x', startAt: '2026-01-01', endAt: '2026-01-02' }), 'FORBIDDEN');
    ok(await w.as(P_HOST, BOB, 'event.adminData', { eventId: ev }));
  });
  await t.test('serial numbers per space', async () => {
    const list = ok(await w.as(P_HOST, OWNER, 'events.list', { page: 0 }));
    assert.deepEqual(list.items.map((x: { no: number }) => x.no).sort(), [1, 2]);
    assert.equal(list.pageSize, 12);
  });
});

test('登入管理', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);
  ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: BOB, canAccess: true }));
  const alice1 = await w.login(P_HOST, ALICE);
  const alice2 = await w.login(P_HOST, ALICE);

  await t.test('normal user / event access admin cannot list or revoke', async () => {
    fails(await w.as(P_HOST, ALICE, 'sessions.list'), 'FORBIDDEN');
    fails(await w.as(P_HOST, BOB, 'sessions.list'), 'FORBIDDEN');
    fails(await w.as(P_HOST, BOB, 'sessions.revokeUser', { discordId: ALICE }), 'FORBIDDEN');
  });
  await t.test('owner assigns session admin (not self)', async () => {
    fails(await w.as(P_HOST, ALICE, 'sessionAdmin.save', { discordId: BOB, enabled: true }), 'FORBIDDEN');
    fails(await w.as(P_HOST, OWNER, 'sessionAdmin.save', { discordId: OWNER, enabled: true }), 'BAD_REQUEST');
    ok(await w.as(P_HOST, OWNER, 'sessionAdmin.save', { discordId: BOB, enabled: true }));
    assert.equal(ok(await w.as(P_HOST, BOB, 'me')).canManageSessions, true);
  });
  await t.test('session admin lists; owner sessions flagged not revocable', async () => {
    const list = ok(await w.as(P_HOST, BOB, 'sessions.list'));
    const o = list.find((s: { discordId: string }) => s.discordId === OWNER);
    assert.equal(o.canRevoke, false);
    assert.equal(list.find((s: { isMine: boolean }) => s.isMine).discordId, BOB);
    fails(await w.as(P_HOST, BOB, 'sessions.revoke', { jti: o.jti }), 'FORBIDDEN');
    fails(await w.as(P_HOST, BOB, 'sessions.revokeUser', { discordId: OWNER }), 'FORBIDDEN');
  });
  await t.test('revoke one alice session', async () => {
    const list = ok(await w.as(P_HOST, BOB, 'sessions.list'));
    const a = list.filter((s: { discordId: string }) => s.discordId === ALICE);
    assert.ok(a.length >= 2);
    ok(await w.as(P_HOST, BOB, 'sessions.revoke', { jti: a[0].jti }));
    const results = await Promise.all([alice1, alice2].map((c) => w.raw(P_HOST, c, 'me')));
    assert.equal(results.filter((r) => r.ok).length, 1);
    fails(await w.as(P_HOST, BOB, 'sessions.revoke', { jti: a[0].jti }), 'NOT_FOUND'); // 重複撤銷
  });
  await t.test('owner revokes all alice sessions; logged', async () => {
    ok(await w.as(P_HOST, OWNER, 'sessions.revokeUser', { discordId: ALICE }));
    for (const c of [alice1, alice2]) fails(await w.raw(P_HOST, c, 'me'), 'AUTH_REVOKED');
    const n = (await w.q("SELECT * FROM audit_log WHERE action IN ('session.revoke', 'session.revokeUser')")).length;
    assert.equal(n, 2);
    fails(await w.as(P_HOST, OWNER, 'sessions.revokeUser', { discordId: ALICE }), 'NOT_FOUND');
    assert.equal((await w.q("SELECT * FROM audit_log WHERE action IN ('session.revoke', 'session.revokeUser')")).length, 2);
  });
  await t.test('owner can revoke own session', async () => {
    const c = await w.login(P_HOST, OWNER);
    const list = ok(await w.raw(P_HOST, c, 'sessions.list'));
    const mine = list.find((s: { isMine: boolean }) => s.isMine);
    ok(await w.raw(P_HOST, c, 'sessions.revoke', { jti: mine.jti }));
    fails(await w.raw(P_HOST, c, 'me'), 'AUTH_REVOKED');
  });
});

test('圖片上傳票', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, []);
  const other = await openEvent(w, P_HOST, []);
  await t.test('not set up', async () => {
    assert.equal(ok(await w.as(P_HOST, OWNER, 'me')).uploadEnabled, false);
    fails(await w.as(P_HOST, OWNER, 'upload.ticket', { kind: 'cover' }), 'NOT_SETUP');
  });
  w.env.UPLOAD_SECRET = 'upload-secret';
  w.env.UPLOAD_URL = 'https://img.example';
  await t.test('owner ticket verifies with same format as kuji-img worker', async () => {
    assert.equal(ok(await w.as(P_HOST, OWNER, 'me')).uploadEnabled, true);
    const r = ok(await w.as(P_HOST, OWNER, 'upload.ticket', { kind: 'cover' }));
    assert.equal(r.uploadUrl, 'https://img.example');
    const [body, sig] = r.ticket.split('.');
    const { createHmac } = await import('node:crypto');
    assert.equal(createHmac('sha256', 'upload-secret').update(body).digest('base64url'), sig);
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    assert.equal(p.e, '_new');
    assert.equal(p.k, 'cover');
    assert.equal(p.u, OWNER);
    assert.ok(p.exp > w.now / 1000);
    const e = JSON.parse(Buffer.from(ok(await w.as(P_HOST, OWNER, 'upload.ticket', { kind: 'prize', eventId: ev })).ticket.split('.')[0], 'base64url').toString());
    assert.equal(e.e, ev);
  });
  await t.test('bad kind / no perms rejected', async () => {
    fails(await w.as(P_HOST, OWNER, 'upload.ticket', { kind: 'exe' }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, ALICE, 'upload.ticket', { kind: 'prize', eventId: ev }), 'FORBIDDEN');
    fails(await w.as(P_HOST, ALICE, 'upload.ticket', { kind: 'cover' }), 'FORBIDDEN');
    fails(await w.raw(P_HOST, null, 'upload.ticket', { kind: 'cover' }), 'AUTH_REQUIRED');
  });
  await t.test('prize admin: own event ok, other forbidden; access-only forbidden', async () => {
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: BOB, canPrize: true }));
    ok(await w.as(P_HOST, BOB, 'upload.ticket', { kind: 'prize', eventId: ev }));
    fails(await w.as(P_HOST, BOB, 'upload.ticket', { kind: 'prize', eventId: other }), 'FORBIDDEN');
    fails(await w.as(P_HOST, BOB, 'upload.ticket', { kind: 'cover' }), 'FORBIDDEN');
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: CAROL, canAccess: true }));
    fails(await w.as(P_HOST, CAROL, 'upload.ticket', { kind: 'prize', eventId: ev }), 'FORBIDDEN');
  });
  await t.test('rate limit: 30 per 10 min', async () => {
    let busy = 0;
    for (let i = 0; i < 31; i++) if (!(await w.as(P_HOST, BOB, 'upload.ticket', { kind: 'prize', eventId: ev })).ok) busy++;
    assert.equal(busy, 2); // 前面已用掉 1 張
  });
});

test('owner.data', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, []);
  ok(await w.as(P_HOST, ALICE, 'me'));
  const d = ok(await w.as(P_HOST, OWNER, 'owner.data'));
  assert.deepEqual(d.events.map((e: { id: string }) => e.id), [ev]);
  assert.ok(d.users.some((u: { discordId: string }) => u.discordId === ALICE));
  assert.ok(d.logs.items.length > 0);
  void rid;
  void GUILD;
});
