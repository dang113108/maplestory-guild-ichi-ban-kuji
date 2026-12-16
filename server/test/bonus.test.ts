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
    w.d1.db.prepare(`INSERT INTO draws (id, space_id, event_id, time, discord_id, name, prize_id, tier, prize_name, req_id) SELECT 'race', space_id, id, ?, ?, 'Bob', ?, 'A', 'A賞', 'r' FROM events WHERE id = ?`).run(w.now, BOB, prize, ev);
  };
  ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: [id('A')] }));
  assert.equal(await left(BOB), 0);
  assert.equal(await left(CAROL), 2);
});
