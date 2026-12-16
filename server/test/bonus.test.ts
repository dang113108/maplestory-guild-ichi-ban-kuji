import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, CAROL, DAVE, OWNER, P_HOST, openEvent, rid, standardWorld } from './world.ts';

type Prize = { id: string; tier: string };
type Round = { id: string; n: number; tiers: string[]; excluded: { id: string; name: string }[]; revokedAt: string | null };

/** 依獎項決定抽到什麼：只留一個獎項有剩，抽完再放回 */
async function setup() {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', 'A賞', 5], ['B', 'B賞', 5], ['C', 'C賞', 50]]);
  const admin = async () => ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
  const prizes = (await admin()).prizes as Prize[];
  const id = (tier: string) => prizes.find((p) => p.tier === tier)!.id;
  /** 讓 who 一定抽到 tier */
  const drawAs = async (who: string, tier: string) => {
    w.d1.db.exec(`UPDATE prizes SET remaining = CASE WHEN tier = '${tier}' THEN 5 ELSE 0 END WHERE event_id = '${ev}'`);
    const r = ok(await w.as(P_HOST, who, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal(r.draw.tier, tier);
    await w.openAll();
    return r;
  };
  const left = async (who: string) => ok(await w.as(P_HOST, who, 'event.get', { eventId: ev })).drawsLeft as number;
  return { w, ev, admin, id, drawAs, left };
}

test('全體加抽：排除發放當下抽中指定獎項的人', async (t) => {
  const { w, ev, admin, id, drawAs, left } = await setup();
  await drawAs(ALICE, 'A');
  await drawAs(BOB, 'C');
  await drawAs(CAROL, 'B');
  assert.deepEqual([await left(ALICE), await left(BOB), await left(CAROL), await left(DAVE)], [0, 0, 0, 1]);

  const r = ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 2, prizeIds: [id('A'), id('B')] }));
  const round = (r.bonusRounds as Round[])[0];
  assert.deepEqual(round.excluded.map((x) => x.id).sort(), [ALICE, CAROL].sort());
  assert.deepEqual(round.tiers, ['A', 'B']);

  await t.test('排除的人不加；其他人（含還沒抽的）都 +2', async () => {
    assert.deepEqual([await left(ALICE), await left(BOB), await left(CAROL), await left(DAVE)], [0, 2, 0, 3]);
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'ALREADY_DRAWN');
  });

  await t.test('加抽後抽中 A 也不會被倒扣（排除名單在發放時固定）', async () => {
    await drawAs(BOB, 'A');
    assert.equal(await left(BOB), 1);
    await drawAs(BOB, 'C');
    assert.equal(await left(BOB), 0);
    fails(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }), 'ALREADY_DRAWN');
  });

  await t.test('公開紀錄有名單', async () => {
    const logs = (await admin()).logs.items as { action: string; detail: string }[];
    const l = logs.find((x) => x.action === 'draws.bonus')!;
    const d = JSON.parse(l.detail);
    assert.equal(d.n, 2);
    assert.equal(d.prizeIds, undefined);
    assert.equal(d.byId, undefined);
    assert.deepEqual(d.excluded.map((x: { id: string }) => x.id).sort(), [ALICE, CAROL].sort());
  });

  await t.test('撤回：還沒用掉的收回，已抽到的不動', async () => {
    const before = (await admin()).draws.length;
    const r2 = ok(await w.as(P_HOST, OWNER, 'draws.bonusRevoke', { eventId: ev, roundId: round.id }));
    assert.ok((r2.bonusRounds as Round[])[0].revokedAt);
    assert.equal(await left(DAVE), 1);
    assert.equal(await left(BOB), 0);
    assert.equal((await admin()).draws.length, before);
    fails(await w.as(P_HOST, OWNER, 'draws.bonusRevoke', { eventId: ev, roundId: round.id }), 'BAD_REQUEST');
  });
});

test('全體加抽：不排除＝所有人；可疊加；和個人加抽相加', async () => {
  const { w, ev, id, drawAs, left } = await setup();
  await drawAs(ALICE, 'A');
  ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1 }));
  ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: [id('A')] }));
  ok(await w.as(P_HOST, OWNER, 'draws.grant', { eventId: ev, discordId: ALICE, n: 3, name: 'A' }));
  // ALICE：基本 1 + 第一輪 1 + 個人 3 − 已抽 1
  assert.equal(await left(ALICE), 4);
  assert.equal(await left(BOB), 3);
});

test('全體加抽：權限與檢查', async () => {
  const { w, ev } = await setup();
  fails(await w.as(P_HOST, ALICE, 'draws.bonus', { eventId: ev, n: 1 }), 'FORBIDDEN');
  fails(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 0 }), 'BAD_REQUEST');
  fails(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 101 }), 'BAD_REQUEST');
  fails(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: ['nope'] }), 'BAD_REQUEST');
  fails(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: 'x' }), 'BAD_REQUEST');
  fails(await w.as(P_HOST, OWNER, 'draws.bonusRevoke', { eventId: ev, roundId: 'nope' }), 'NOT_FOUND');
});

test('全體加抽：發放和抽獎同時發生，剛抽中的人也會被排除', async () => {
  const { w, ev, id, left } = await setup();
  w.d1.db.exec(`UPDATE prizes SET remaining = CASE WHEN tier = 'A' THEN 5 ELSE 0 END WHERE event_id = '${ev}'`);
  // 管理員讀完資料、寫入之前，BOB 抽中 A
  w.d1.beforeBatch = () => {
    w.d1.beforeBatch = undefined;
    const prize = id('A');
    w.d1.db.prepare(`INSERT INTO draws (id, space_id, event_id, time, discord_id, name, prize_id, tier, prize_name, req_id, revealed_at) SELECT 'race', space_id, id, ?1, ?2, 'Bob', ?3, 'A', 'A賞', 'r', ?1 FROM events WHERE id = ?4`).run(w.now, BOB, prize, ev);
  };
  ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: [id('A')] }));
  assert.equal(await left(BOB), 0);
  assert.equal(await left(CAROL), 2);
});

test('全體加抽：有人抽中還沒開籤時不能發（名單會提前洩漏）', async () => {
  const { w, ev, id, left, admin } = await setup();
  w.d1.db.exec(`UPDATE prizes SET remaining = CASE WHEN tier = 'A' THEN 5 ELSE 0 END WHERE event_id = '${ev}'`);
  ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
  fails(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: [id('A')] }), 'BAD_REQUEST', /還沒開籤/);
  // 排除別的賞不受影響
  ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: [id('B')] }));
  // 檢查之後、寫入之前才抽中：整批不寫，也不留紀錄
  await w.openAll();
  const logs = (await admin()).logs.items.length;
  w.d1.beforeBatch = () => {
    w.d1.beforeBatch = undefined;
    w.d1.db.prepare(`INSERT INTO draws (id, space_id, event_id, time, discord_id, name, prize_id, tier, prize_name, req_id) SELECT 'race2', space_id, id, ?, ?, 'Bob', ?, 'A', 'A賞', 'r2' FROM events WHERE id = ?`).run(w.now, BOB, id('A'), ev);
  };
  fails(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 5, prizeIds: [id('A')] }), 'BAD_REQUEST', /還沒開籤/);
  const a = await admin();
  assert.equal(a.bonusRounds.length, 1);
  assert.equal(a.logs.items.length, logs);
  assert.equal(await left(CAROL), 2);
});

test('全體加抽：測試模式中不能發、不能撤回', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);
  ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
  fails(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1 }), 'BAD_REQUEST', /測試模式/);
});

test('全體加抽：撤回時剛好切到測試模式，不會撤回', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);
  const r = ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1 }));
  const v0 = (w.d1.db.prepare('SELECT version FROM events WHERE id = ?').get(ev) as { version: number }).version;
  w.d1.beforeBatch = () => {
    w.d1.beforeBatch = undefined;
    w.d1.db.prepare('UPDATE events SET test_mode = 1 WHERE id = ?').run(ev);
  };
  fails(await w.as(P_HOST, OWNER, 'draws.bonusRevoke', { eventId: ev, roundId: r.bonusRounds[0].id }), 'BAD_REQUEST', /測試模式/);
  const row = w.d1.db.prepare('SELECT bonus_draws, version FROM events WHERE id = ?').get(ev) as { bonus_draws: string; version: number };
  assert.equal(JSON.parse(row.bonus_draws)[0].revokedAt, undefined);
  assert.equal(row.version, v0, '沒改到就不加版本號');
});

test('全體加抽：超過開籤時間還沒開的籤，發放時先公開，不會一直擋住', async () => {
  const { w, ev, id, left } = await setup();
  w.d1.db.exec(`UPDATE prizes SET remaining = CASE WHEN tier = 'A' THEN 5 ELSE 0 END WHERE event_id = '${ev}'`);
  ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
  w.advance(4 * 60_000);
  const r = ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: [id('A')] }));
  assert.deepEqual(r.bonusRounds[0].excluded.map((x: { id: string }) => x.id), [ALICE]);
  assert.equal(await left(ALICE), 0);
});
