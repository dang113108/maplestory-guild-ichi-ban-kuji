import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, CAROL, DAVE, GUILD, MIN, OWNER, P_HOST, ROLE_A, ROLE_PENGUIN, ROLE_TAVERN, World, openEvent, rid, standardWorld } from './world.ts';
import { wrapBroadcast } from '../src/events.ts';
import { GRANT_MANY_SQL } from '../src/admin.ts';

const total = (prizes: { remaining: number }[]) => prizes.reduce((s, p) => s + p.remaining, 0);

test('基本抽獎', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);

  let first: any;
  await t.test('alice draws', async () => {
    first = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: 'alice-req-0001' }));
    assert.ok(['A', 'B', 'C'].includes(first.draw.tier));
    assert.equal(first.drawsLeft, 0);
    assert.equal(total(first.prizes), 5);
    assert.equal(first.prizes.reduce((s: number, p: { total: number }) => s + p.total, 0), 6);
    assert.equal(first.draw.message, '');
  });

  await t.test('replay same reqId returns same draw and does not consume', async () => {
    const again = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: 'alice-req-0001' }));
    assert.equal(again.draw.id, first.draw.id);
    const n = await w.q('SELECT * FROM draws WHERE discord_id = ?', ALICE);
    assert.equal(n.length, 1);
  });

  await t.test('alice cannot draw twice', async () => fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'ALREADY_DRAWN', /已經抽過/));
  await t.test('missing reqId rejected', async () => fails(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev }), 'BAD_REQUEST'));
  await t.test('bad reqId rejected', async () => fails(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: 'x;DROP' }), 'BAD_REQUEST'));
  await t.test('unknown event', async () => fails(await w.as(P_HOST, BOB, 'event.draw', { eventId: 'nope', reqId: rid() }), 'NOT_FOUND'));

  await t.test('event.get shows my draw, public draws have no discord id', async () => {
    await w.openAll();
    const g = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
    assert.equal(g.myDraw.id, first.draw.id);
    assert.equal(g.myDraws.length, 1);
    assert.equal(g.canDraw, false);
    assert.equal(g.publicDraws.length, 1);
    assert.equal(g.publicDraws[0].discordId, undefined);
    assert.equal(g.byUser, undefined);
    assert.ok(!JSON.stringify(g.publicDraws).includes(ALICE));
  });

  await t.test('other user does not get my draw', async () => {
    const g = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
    assert.equal(g.myDraw, null);
    assert.equal(g.canDraw, true);
  });

  await t.test('draw logged (not public)', async () => {
    const logs = await w.q<{ action: string; public: number; detail: string }>("SELECT * FROM audit_log WHERE action = 'draw'");
    assert.equal(logs.length, 1);
    assert.equal(logs[0].public, 0);
    const d = JSON.parse(logs[0].detail);
    assert.equal(d.poolBefore, 6);
    assert.equal(d.nth, 1);
    assert.equal(d.quota, 1);
  });

  await t.test('sold out', async () => {
    for (const u of [BOB, CAROL, DAVE, OWNER]) ok(await w.as(P_HOST, u, 'event.draw', { eventId: ev, reqId: rid() }));
    w.setMember(GUILD, '100000000000000006', { roles: [] });
    ok(await w.as(P_HOST, '100000000000000006', 'event.draw', { eventId: ev, reqId: rid() }));
    w.setMember(GUILD, '100000000000000007', { roles: [] });
    fails(await w.as(P_HOST, '100000000000000007', 'event.draw', { eventId: ev, reqId: rid() }), 'SOLD_OUT');
    const prizes = await w.q<{ remaining: number }>('SELECT remaining FROM prizes WHERE event_id = ?', ev);
    assert.equal(total(prizes), 0);
  });
});

test('活動狀態', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);
  await t.test('closed event blocks draw', async () => {
    ok(await w.as(P_HOST, OWNER, 'event.setClosed', { eventId: ev, closed: true }));
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'EVENT_CLOSED', /關閉/);
    ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev })); // 可唯讀查看
    ok(await w.as(P_HOST, OWNER, 'event.setClosed', { eventId: ev, closed: false }));
  });
  await t.test('upcoming event blocks draw and entry', async () => {
    const up = ok(await w.as(P_HOST, OWNER, 'event.create', { name: 'u', startAt: new Date(w.now + 3600e3).toISOString(), endAt: new Date(w.now + 7200e3).toISOString(), openNow: true })).eventId;
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: up, tier: 'A', name: 'a', remaining: 1 }));
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: up, reqId: rid() }), 'EVENT_CLOSED', /尚未開始/);
    fails(await w.as(P_HOST, ALICE, 'event.get', { eventId: up }), 'EVENT_CLOSED');
    ok(await w.as(P_HOST, OWNER, 'event.get', { eventId: up })); // 管理員可以先看
  });
  await t.test('ended event blocks draw', async () => {
    w.advance(2 * 86400e3);
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'EVENT_CLOSED', /已結束/);
  });
  await t.test('new event closed by default', async () => {
    const e2 = ok(await w.as(P_HOST, OWNER, 'event.create', { name: 'n', startAt: new Date(w.now - 1000).toISOString(), endAt: new Date(w.now + 7200e3).toISOString() })).eventId;
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: e2, tier: 'A', name: 'a', remaining: 1 }));
    const g = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: e2 }));
    assert.equal(g.event.status, 'closed');
    assert.equal(g.canDraw, false);
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: e2, reqId: rid() }), 'EVENT_CLOSED');
  });
});

test('身分組限制', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);
  ok(await w.as(P_HOST, OWNER, 'event.setRoles', { eventId: ev, roles: [{ id: ROLE_A, label: 'A組' }] }));
  w.setMember(GUILD, ALICE, { roles: [ROLE_A] });

  await t.test('no role: hidden from list and cannot open/draw', async () => {
    const list = ok(await w.as(P_HOST, BOB, 'events.list', {}));
    assert.equal(list.length, 0);
    fails(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }), 'FORBIDDEN');
    fails(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }), 'FORBIDDEN');
    fails(await w.as(P_HOST, BOB, 'event.publicLog', { eventId: ev }), 'FORBIDDEN');
  });
  await t.test('role member sees & can draw', async () => {
    assert.equal(ok(await w.as(P_HOST, ALICE, 'events.list', {})).length, 1);
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
  });
  await t.test('late role: seen after re-check (no re-login)', async () => {
    w.setMember(GUILD, BOB, { roles: [ROLE_A] });
    // 剛確認過（60 秒內）不再問
    assert.equal(ok(await w.as(P_HOST, BOB, 'events.list', {})).length, 0);
    w.advance(2 * MIN);
    assert.equal(ok(await w.as(P_HOST, BOB, 'events.list', {})).length, 1);
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
  });
  await t.test('showToAll: visible, required roles shown, draw forbidden', async () => {
    ok(await w.as(P_HOST, OWNER, 'event.setRoles', { eventId: ev, roles: [{ id: ROLE_A, label: 'A組' }], showToAll: true }));
    const g = ok(await w.as(P_HOST, CAROL, 'event.get', { eventId: ev }));
    assert.equal(g.hasRole, false);
    assert.equal(g.canDraw, false);
    assert.deepEqual(g.requiredRoles, ['A組']);
    fails(await w.as(P_HOST, CAROL, 'event.draw', { eventId: ev, reqId: rid() }), 'FORBIDDEN');
  });
  await t.test('setRoles without showToAll keeps it', async () => {
    ok(await w.as(P_HOST, OWNER, 'event.setRoles', { eventId: ev, roles: [{ id: ROLE_A, label: 'A組' }] }));
    const a = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
    assert.equal(a.event.showToAll, true);
  });
  await t.test('bad role id rejected', async () => fails(await w.as(P_HOST, OWNER, 'event.setRoles', { eventId: ev, roles: [{ id: 'abc' }] }), 'BAD_REQUEST'));
});

test('公會標示', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);
  w.setMember(GUILD, ALICE, { roles: [ROLE_TAVERN] });
  w.setMember(GUILD, BOB, { roles: [ROLE_PENGUIN, ROLE_TAVERN] });
  const a = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
  assert.equal(a.draw.guild, 'tavern');
  ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
  ok(await w.as(P_HOST, CAROL, 'event.draw', { eventId: ev, reqId: rid() }));
  await w.openAll();
  const g = ok(await w.as(P_HOST, CAROL, 'event.get', { eventId: ev }));
  const tags = g.publicDraws.map((d: { guild?: string }) => d.guild || '').sort();
  assert.deepEqual(tags, ['', 'tavern', 'tavern']); // 設定裡小酒館排前面
});

test('多個公會的人自己選代表哪個', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', 'A', 50]]);
  ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 3 }));
  w.setMember(GUILD, ALICE, { roles: [ROLE_TAVERN] });
  w.setMember(GUILD, BOB, { roles: [ROLE_PENGUIN, ROLE_TAVERN] });

  await t.test('me reports choices; single-guild user has nothing to choose', async () => {
    const a = ok(await w.as(P_HOST, ALICE, 'me'));
    assert.deepEqual(a.guild, { choices: ['tavern'], current: 'tavern', chosen: false });
    const b = ok(await w.as(P_HOST, BOB, 'me'));
    assert.deepEqual(b.guild, { choices: ['tavern', 'penguin'], current: 'tavern', chosen: false });
    const c = ok(await w.as(P_HOST, CAROL, 'me'));
    assert.deepEqual(c.guild, { choices: ['tavern', 'penguin'], current: '', chosen: false, temp: true }, 'no guild role: may pick one for now');
  });
  await t.test('cannot pick a guild without the role', async () => {
    fails(await w.as(P_HOST, ALICE, 'guild.choose', { key: 'penguin' }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, BOB, 'guild.choose', { key: 'nope' }), 'BAD_REQUEST');
  });
  await t.test('choice is used for later draws, earlier draws keep theirs', async () => {
    const d1 = ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal(d1.draw.guild, 'tavern');
    const r = ok(await w.as(P_HOST, BOB, 'guild.choose', { key: 'penguin' }));
    assert.deepEqual(r.guild, { choices: ['tavern', 'penguin'], current: 'penguin', chosen: true });
    const d2 = ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal(d2.draw.guild, 'penguin');
    await w.openAll();
    const g = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
    assert.deepEqual(g.publicDraws.map((d: { guild?: string }) => d.guild).sort(), ['penguin', 'tavern']);
  });
  await t.test('choice survives re-login', async () => {
    await w.oauth(P_HOST, BOB);
    assert.equal(ok(await w.as(P_HOST, BOB, 'me')).guild.current, 'penguin');
  });
  await t.test('no guild role: temporary pick is used, then replaced once a real role arrives', async () => {
    const r = ok(await w.as(P_HOST, CAROL, 'guild.choose', { key: 'penguin' }));
    assert.deepEqual(r.guild, { choices: ['tavern', 'penguin'], current: 'penguin', chosen: true, temp: true });
    const d = ok(await w.as(P_HOST, CAROL, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal(d.draw.guild, 'penguin');
    w.setMember(GUILD, CAROL, { roles: [ROLE_TAVERN] });
    w.advance(11 * MIN); // 身分組快取過期
    const m = ok(await w.as(P_HOST, CAROL, 'me'));
    assert.deepEqual(m.guild, { choices: ['tavern'], current: 'tavern', chosen: false, switched: 'tavern' });
    assert.equal(ok(await w.as(P_HOST, CAROL, 'me')).guild.switched, undefined, 'told only once');
    const d2 = ok(await w.as(P_HOST, CAROL, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal(d2.draw.guild, 'tavern');
    fails(await w.as(P_HOST, CAROL, 'guild.choose', { key: 'penguin' }), 'BAD_REQUEST');
  });
  await t.test('choice ignored once the role is gone', async () => {
    w.setMember(GUILD, BOB, { roles: [ROLE_TAVERN] });
    w.advance(11 * MIN); // 身分組快取過期
    const d3 = ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal(d3.draw.guild, 'tavern');
  });
  await t.test('organizer / admins show the guild they represent', async () => {
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: ALICE, canAccess: true }));
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: BOB, canAccess: true }));
    const g = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
    const by = (id: string) => g.admins.find((a: { discordId: string }) => a.discordId === id);
    assert.equal(by(ALICE).guild, 'tavern', 'role-based');
    assert.equal(by(BOB).guild, 'tavern', 'picked penguin but lost the role');
    assert.equal(by(OWNER).guild, undefined, 'no guild role, never drew');
    assert.equal(g.organizer.guild, undefined);
    // 主辦者：自己選的公會
    ok(await w.as(P_HOST, OWNER, 'eventCreator.save', { discordId: CAROL, enabled: true }));
    const e2 = ok(await w.as(P_HOST, CAROL, 'event.create', { name: 'c', startAt: new Date(w.now - 1000).toISOString(), endAt: new Date(w.now + 9e6).toISOString() })).eventId;
    const list = ok(await w.as(P_HOST, CAROL, 'events.list', {}));
    assert.equal(list.find((x: { id: string }) => x.id === e2).organizer.guild, 'tavern');
  });
});

test('同時抽獎：不超抽、不多抽、沒有幽靈紀錄', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', 'A', 2], ['B', 'B', 8], ['C', 'C', 10]]);
  const users: string[] = [];
  for (let i = 0; i < 50; i++) {
    const id = String(400000000000000000n + BigInt(i));
    w.setMember(GUILD, id, { roles: [] });
    await w.login(P_HOST, id);
    users.push(id);
  }
  const v0 = (await w.q<{ version: number }>('SELECT version FROM events WHERE id = ?', ev))[0].version;
  const res = await Promise.all(users.map((u) => w.as(P_HOST, u, 'event.draw', { eventId: ev, reqId: 'r-' + u })));
  await t.test('exactly 20 winners, rest sold out', () => {
    assert.equal(res.filter((r) => r.ok).length, 20);
    assert.ok(res.filter((r) => !r.ok).every((r) => r.code === 'SOLD_OUT'));
  });
  await t.test('stock, draws, logs and version consistent', async () => {
    const prizes = await w.q<{ remaining: number }>('SELECT remaining FROM prizes WHERE event_id = ?', ev);
    assert.equal(total(prizes), 0);
    assert.equal((await w.q('SELECT * FROM draws WHERE event_id = ?', ev)).length, 20);
    assert.equal((await w.q("SELECT * FROM audit_log WHERE action = 'draw'")).length, 20);
    const v1 = (await w.q<{ version: number }>('SELECT version FROM events WHERE id = ?', ev))[0].version;
    assert.equal(v1 - v0, 20);
    const byPrize = await w.q<{ prize_id: string; n: number }>('SELECT tier, COUNT(*) AS n FROM draws WHERE event_id = ? GROUP BY tier ORDER BY tier', ev);
    assert.deepEqual(byPrize.map((r) => r.n), [2, 8, 10]);
  });
  await t.test('same reqId sent twice at once → one draw', async () => {
    const e2 = await openEvent(w, P_HOST, [['A', 'A', 5]]);
    ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: e2, n: 5 }));
    const [a, b] = await Promise.all([1, 2].map(() => w.as(P_HOST, users[0], 'event.draw', { eventId: e2, reqId: 'twice-0001' })));
    assert.equal(ok(a).draw.id, ok(b).draw.id);
    assert.equal((await w.q('SELECT * FROM draws WHERE event_id = ?', e2)).length, 1);
  });
  await t.test('UNIQUE conflict rolls back the whole batch and replays', async () => {
    const e3 = await openEvent(w, P_HOST, [['A', 'A', 5]]);
    const u = users[1];
    // 模擬：預檢查之後、batch 之前，同一個 reqId 的另一個請求先寫入了
    w.d1.beforeBatch = () => {
      w.d1.beforeBatch = undefined;
      w.d1.db.prepare("UPDATE prizes SET remaining = remaining - 1 WHERE event_id = ?").run(e3);
      w.d1.db.prepare("INSERT INTO draws (id, space_id, event_id, time, discord_id, name, prize_id, tier, prize_name, req_id) SELECT 'other', space_id, ?, ?, ?, 'x', (SELECT id FROM prizes WHERE event_id = ?), 'A', 'A', 'dup-00001' FROM events WHERE id = ?").run(e3, w.now, u, e3, e3);
    };
    const r = ok(await w.as(P_HOST, u, 'event.draw', { eventId: e3, reqId: 'dup-00001' }));
    assert.equal(r.draw.id, 'other');
    const rem = await w.q<{ remaining: number }>('SELECT remaining FROM prizes WHERE event_id = ?', e3);
    assert.equal(rem[0].remaining, 4);
  });
});

test('抽獎機率：每張剩下的籤機率相同', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', 'A', 100], ['B', 'B', 200], ['C', 'C', 300]]);
  ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 100 }));
  const counts: Record<string, number> = { A: 0, B: 0, C: 0 };
  // 只抽一小部分（不會明顯改變比例）：期望 1:2:3
  for (const u of [OWNER, ALICE, BOB]) for (let i = 0; i < 40; i++) counts[ok(await w.as(P_HOST, u, 'event.draw', { eventId: ev, reqId: rid() })).draw.tier]++;
  const n = 120;
  const exp = { A: n / 6, B: n / 3, C: n / 2 };
  const chi = (Object.keys(exp) as (keyof typeof exp)[]).reduce((s, k) => s + (counts[k] - exp[k]) ** 2 / exp[k], 0);
  assert.ok(chi < 13.8, `chi2=${chi} counts=${JSON.stringify(counts)}`); // df=2, p≈0.001
});

test('多抽、加抽、刪除重抽', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', 'A賞', 3], ['B', 'B賞', 30]]);

  await t.test('default quota 1; only access admin sets quota; range checked', async () => {
    assert.equal(ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev })).drawQuota, 1);
    fails(await w.as(P_HOST, ALICE, 'event.setDrawsPerUser', { eventId: ev, n: 2 }), 'FORBIDDEN');
    fails(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 101 }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 1.5 }), 'BAD_REQUEST');
    ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 2 }));
    assert.equal(ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev })).drawQuota, 2);
  });
  await t.test('draw 1, 2, then blocked; newest first', async () => {
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    w.advance(1000);
    const d2 = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: 'second-0001' }));
    assert.equal(d2.drawsLeft, 0);
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'ALREADY_DRAWN', /用完/);
    const g = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
    assert.equal(g.myDraws[0].id, d2.draw.id);
    // 用完之後重送同一個編號仍然回放
    assert.equal(ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: 'second-0001' })).draw.id, d2.draw.id);
  });
  await t.test('grant +2 (public, id stripped); others unaffected', async () => {
    fails(await w.as(P_HOST, BOB, 'draws.grant', { eventId: ev, discordId: ALICE, n: 2 }), 'FORBIDDEN');
    ok(await w.as(P_HOST, OWNER, 'draws.grant', { eventId: ev, discordId: ALICE, n: 2 }));
    assert.equal(ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev })).drawsLeft, 2);
    assert.equal(ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })).drawQuota, 2);
    const pub = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })).publicLog.items;
    const g = pub.find((l: { action: string }) => l.action === 'draws.grant');
    assert.ok(g);
    assert.ok(!g.detail.includes(ALICE));
    assert.ok(pub.some((l: { action: string }) => l.action === 'event.setDrawsPerUser'));
  });
  await t.test('negative grant reduces; 0 removes entry', async () => {
    ok(await w.as(P_HOST, OWNER, 'draws.grant', { eventId: ev, discordId: BOB, n: -1 }));
    assert.equal(ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })).drawQuota, 1);
    const a = ok(await w.as(P_HOST, OWNER, 'draws.grant', { eventId: ev, discordId: BOB, n: 0 }));
    assert.equal(a.extraDraws.some((x: { discordId: string }) => x.discordId === BOB), false);
    assert.equal(a.extraDraws.find((x: { discordId: string }) => x.discordId === ALICE).extra, 2);
  });
  await t.test('grantMany: batch apply, conflict check, unchanged skipped, logs per person', async () => {
    const extra = (d: { extraDraws: { discordId: string; extra: number }[] }, id: string) => d.extraDraws.find((x) => x.discordId === id)?.extra ?? 0;
    fails(await w.as(P_HOST, BOB, 'draws.grantMany', { eventId: ev, items: [{ discordId: ALICE, from: 2, n: 3 }] }), 'FORBIDDEN');
    fails(await w.as(P_HOST, OWNER, 'draws.grantMany', { eventId: ev, items: [] }), 'BAD_REQUEST');
    fails(await w.as(P_HOST, OWNER, 'draws.grantMany', { eventId: ev, items: [{ discordId: ALICE, from: 2, n: 3 }, { discordId: ALICE, from: 2, n: 4 }] }), 'BAD_REQUEST');
    // 畫面上的舊值跟伺服器不一樣（別人剛改過）→ 整批不套用
    fails(await w.as(P_HOST, OWNER, 'draws.grantMany', { eventId: ev, items: [{ discordId: ALICE, from: 2, n: 5 }, { discordId: BOB, from: 3, n: 1 }] }), 'CONFLICT', /剛被改過/);
    const logs0 = (await w.q("SELECT * FROM audit_log WHERE action = 'draws.grant'")).length;
    const a = ok(await w.as(P_HOST, OWNER, 'draws.grantMany', { eventId: ev, items: [{ discordId: ALICE, from: 2, n: 0 }, { discordId: BOB, from: 0, n: 2, name: 'Bob' }, { discordId: OWNER, from: 0, n: 0 }] }));
    assert.equal(extra(a, ALICE), 0);
    assert.equal(a.extraDraws.some((x: { discordId: string }) => x.discordId === ALICE), false);
    assert.equal(extra(a, BOB), 2);
    // 沒變的（OWNER 0 → 0）不寫紀錄
    const logs = await w.q("SELECT * FROM audit_log WHERE action = 'draws.grant' ORDER BY id");
    assert.equal(logs.length, logs0 + 2);
    assert.deepEqual(JSON.parse(logs[logs.length - 1].detail as string).after, 2);
    assert.equal(logs[logs.length - 1].public, 1);
    // 寫入那一句本身也會比對（模擬「先讀時一致、寫入前被別人改掉」）：值不對就 0 列、不動資料
    const upd = async (from: number) => {
      const before = (await w.q<{ extra_draws: string }>('SELECT extra_draws FROM events WHERE id = ?', ev))[0].extra_draws;
      const space = (await w.q<{ space_id: string }>('SELECT space_id FROM events WHERE id = ?', ev))[0].space_id;
      await w.q(GRANT_MANY_SQL, JSON.stringify({ [BOB]: { n: 9, name: 'Bob' } }), ev, space, JSON.stringify({ [BOB]: from }));
      const after = (await w.q<{ extra_draws: string }>('SELECT extra_draws FROM events WHERE id = ?', ev))[0].extra_draws;
      return [before, after];
    };
    const [b1, a1] = await upd(7);
    assert.equal(a1, b1);
    const [, a2] = await upd(2);
    assert.equal(JSON.parse(a2)[BOB].n, 9);
    await w.q(`UPDATE events SET extra_draws = json_set(extra_draws, '$."${BOB}".n', 2) WHERE id = ?`, ev);
    // 還原成原本的狀態給後面的測試
    ok(await w.as(P_HOST, OWNER, 'draws.grantMany', { eventId: ev, items: [{ discordId: ALICE, from: 0, n: 2 }, { discordId: BOB, from: 2, n: 0 }] }));
  });
  await t.test('delete draw needs reason; restock; redo logged once quota reached', async () => {
    const mine = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev })).myDraws;
    fails(await w.as(P_HOST, OWNER, 'draw.delete', { eventId: ev, drawId: mine[0].id, restock: true }), 'BAD_REQUEST');
    const before = total(ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev })).prizes);
    const a = ok(await w.as(P_HOST, OWNER, 'draw.delete', { eventId: ev, drawId: mine[0].id, restock: true, reason: '手滑' }));
    assert.equal(total(a.prizes), before + 1);
    // alice：可抽 4、已抽 1（刪掉 1）→ 再抽 2 次不是重抽，第 3 次用的是退回的次數
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal((await w.q("SELECT * FROM audit_log WHERE action = 'draw.redo'")).length, 0);
    const third = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    // 重抽結果等開籤後才公開
    assert.equal((await w.q("SELECT * FROM audit_log WHERE action = 'draw.redo'")).length, 0);
    assert.deepEqual(ok(await w.as(P_HOST, ALICE, 'draw.reveal', { eventId: ev, drawId: third.draw.id })), { revealed: true });
    assert.deepEqual(ok(await w.as(P_HOST, ALICE, 'draw.reveal', { eventId: ev, drawId: third.draw.id })), { revealed: false });
    const redo = await w.q<{ detail: string; public: number }>("SELECT * FROM audit_log WHERE action = 'draw.redo'");
    assert.equal(redo.length, 1);
    assert.equal(redo[0].public, 1);
    assert.equal(JSON.parse(redo[0].detail).times, 1);
    const del = (await w.q<{ detail: string; public: number }>("SELECT * FROM audit_log WHERE action = 'draw.delete'"))[0];
    assert.equal(del.public, 1);
    const d = JSON.parse(del.detail);
    assert.equal(d.reason, '手滑');
    assert.equal(d.times, 1);
    assert.equal(d.restocked, true);
  });
  await t.test('list shows count, left and best draw', async () => {
    const list = ok(await w.as(P_HOST, ALICE, 'events.list', { page: 0 }));
    const item = list.items.find((x: { id: string }) => x.id === ev);
    assert.equal(item.myDrawCount, 4);
    assert.equal(item.drawsLeft, 0);
    const mine = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev })).myDraws;
    const best = mine.some((d: { tier: string }) => d.tier === 'A') ? 'A' : 'B';
    assert.equal(item.myDraw.tier, best);
  });
  await t.test('cross-event draw delete blocked', async () => {
    const e2 = await openEvent(w, P_HOST);
    const mine = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev })).myDraws;
    fails(await w.as(P_HOST, OWNER, 'draw.delete', { eventId: e2, drawId: mine[0].id, reason: 'x' }), 'NOT_FOUND');
  });
});

test('全部重來', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', 'A', 2], ['B', 'B', 2]]);
  const other = await openEvent(w, P_HOST, [['A', 'A', 2]]);
  for (const u of [OWNER, ALICE, BOB]) ok(await w.as(P_HOST, u, 'event.draw', { eventId: ev, reqId: rid() }));
  ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: other, reqId: rid() }));
  const a = ok(await w.as(P_HOST, OWNER, 'draws.reset', { eventId: ev, restock: true }));
  assert.equal(a.draws.length, 0);
  assert.equal(total(a.prizes), 4);
  assert.equal((await w.q('SELECT * FROM draws WHERE event_id = ?', other)).length, 1);
  const items = await w.q<{ detail: string; public: number }>("SELECT * FROM audit_log WHERE action = 'draws.reset.item'");
  assert.equal(items.length, 3);
  assert.ok(items.every((i) => i.public === 1));
  const d = JSON.parse(items[0].detail);
  assert.equal(d.restock, true);
  assert.match(d.draw.time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  // 公開紀錄不含 Discord ID
  const pub = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })).publicLog;
  assert.ok(pub.items.some((l: { action: string }) => l.action === 'draws.reset.item'));
  assert.ok(!JSON.stringify(pub).includes(ALICE));
});

test('抽完留言（特效廣播）', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);
  const d = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() })).draw;

  await t.test('others cannot post on my draw', async () => fails(await w.as(P_HOST, BOB, 'draw.message', { eventId: ev, drawId: d.id, message: 'hi' }), 'NOT_FOUND'));
  await t.test('empty rejected', async () => fails(await w.as(P_HOST, ALICE, 'draw.message', { eventId: ev, drawId: d.id, message: '  \n ' }), 'BAD_REQUEST'));
  await t.test('4 lines (49 half-width) rejected', async () => fails(await w.as(P_HOST, ALICE, 'draw.message', { eventId: ev, drawId: d.id, message: 'a'.repeat(49) }), 'BAD_REQUEST'));
  await t.test('25 CJK (4 lines) rejected', async () => fails(await w.as(P_HOST, ALICE, 'draw.message', { eventId: ev, drawId: d.id, message: '中'.repeat(25) }), 'BAD_REQUEST'));
  await t.test('4 manual lines rejected', async () => fails(await w.as(P_HOST, ALICE, 'draw.message', { eventId: ev, drawId: d.id, message: 'a\nb\nc\nd' }), 'BAD_REQUEST'));
  await t.test('wrap rule', () => {
    assert.deepEqual(wrapBroadcast('中'.repeat(9)), ['中'.repeat(8), '中']);
    assert.deepEqual(wrapBroadcast('a'.repeat(14)), ['a'.repeat(13), 'a']);
    assert.equal(wrapBroadcast('a'.repeat(39)).length, 3);
    // 多碼位 emoji 算一個寬字：8 個剛好一行，第 9 個換行
    for (const e of ['❤️', '👨‍👩‍👧', '🇹🇼', '1️⃣', '👍🏽']) {
      assert.deepEqual(wrapBroadcast(e.repeat(9)), [e.repeat(8), e], e);
    }
    assert.deepEqual(wrapBroadcast('打王'.repeat(3) + '中❤️'), ['打王'.repeat(3) + '中❤️']);
  });
  await t.test('posted & whitespace collapsed; only once', async () => {
    const r = ok(await w.as(P_HOST, ALICE, 'draw.message', { eventId: ev, drawId: d.id, message: '  恭喜   發財 \r\n\r\n 好耶 ' }));
    assert.equal(r.message, '恭喜 發財\n好耶');
    fails(await w.as(P_HOST, ALICE, 'draw.message', { eventId: ev, drawId: d.id, message: 'again' }), 'BAD_REQUEST', /留過言/);
    assert.equal((await w.q("SELECT * FROM audit_log WHERE action = 'draw.message'")).length, 1);
  });
  await t.test('shown in public draws and my draws; not in public log', async () => {
    const g = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
    assert.equal(g.publicDraws[0].message, '恭喜 發財\n好耶');
    assert.ok(!g.publicLog.items.some((l: { action: string }) => l.action === 'draw.message'));
    assert.equal(ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev })).myDraw.message, '恭喜 發財\n好耶');
  });
  await t.test('non-admin cannot clear; owner clears', async () => {
    fails(await w.as(P_HOST, BOB, 'draw.clearMessage', { eventId: ev, drawId: d.id }), 'FORBIDDEN');
    ok(await w.as(P_HOST, OWNER, 'draw.clearMessage', { eventId: ev, drawId: d.id }));
    assert.equal(ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })).publicDraws[0].message, undefined);
  });
  await t.test('window closes after 30 min', async () => {
    const d2 = ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() })).draw;
    w.advance(31 * MIN);
    fails(await w.as(P_HOST, BOB, 'draw.message', { eventId: ev, drawId: d2.id, message: 'late' }), 'BAD_REQUEST', /時間已過/);
  });
});

test('版本號與快取', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);
  // 簡單的 Cache API 替身
  const store = new Map<string, string>();
  const cache = {
    match: async (r: Request) => (store.has(r.url) ? new Response(store.get(r.url)) : undefined),
    put: async (r: Request, res: Response) => void store.set(r.url, await res.text()),
  } as unknown as Cache;
  const orig = w.ctx.bind(w);
  w.ctx = (h: string) => ({ ...orig(h), cache });

  let v = 0;
  await t.test('event.get returns version and pollMs', async () => {
    const g = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
    v = g.version;
    assert.ok(v > 0);
    assert.equal(g.pollMs, 60000);
    assert.equal(store.size, 1);
  });
  await t.test('same version → unchanged', async () => {
    const g = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev, version: v }));
    assert.deepEqual(g, { unchanged: true, version: v, pollMs: 60000 });
  });
  await t.test('cache shared across users; personal data separate', async () => {
    const g = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
    assert.equal(store.size, 1);
    assert.equal(g.myDraw, null);
  });
  await t.test('draw + reveal bump version → new data for everyone', async () => {
    const d = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, ALICE, 'draw.reveal', { eventId: ev, drawId: d.draw.id }));
    const g = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev, version: v }));
    assert.equal(g.unchanged, undefined);
    assert.equal(g.version, v + 2);
    assert.equal(g.publicDraws.length, 1);
    assert.equal(total(g.prizes), 5);
  });
  await t.test('prize change bumps version', async () => {
    const before = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })).version;
    const a = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, prizeId: a.prizes[0].id, tier: 'A', name: '改名', remaining: 1 }));
    const g = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev, version: before }));
    assert.equal(g.prizes[0].name, '改名');
  });
  await t.test('ended event polls slower', async () => {
    w.advance(2 * 86400e3);
    assert.equal(ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev })).pollMs, 300000);
  });
});

export { World };
