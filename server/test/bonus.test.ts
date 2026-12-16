import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, CAROL, DAVE, MIN, OWNER, P_HOST, openEvent, rid, standardWorld } from './world.ts';

type Prize = { id: string; tier: string };
type Round = { id: string; n: number; tiers: string[]; announce: boolean; live: boolean; revokedAt: string | null };
type Bonus = { n: number; tiers: string[]; live: boolean; excluded: string[] };

async function setup() {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', 'A賞', 5], ['B', 'B賞', 5], ['C', 'C賞', 50]]);
  const admin = async () => ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
  const prizes = (await admin()).prizes as Prize[];
  const id = (tier: string) => prizes.find((p) => p.tier === tier)!.id;
  /** 讓 who 一定抽到 tier（open：要不要開籤） */
  const drawAs = async (who: string, tier: string, open = true) => {
    w.d1.db.exec(`UPDATE prizes SET remaining = CASE WHEN tier = '${tier}' THEN 5 ELSE 0 END WHERE event_id = '${ev}'`);
    const r = ok(await w.as(P_HOST, who, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal(r.draw.tier, tier);
    if (open) await w.openAll();
    return r;
  };
  const get = async (who: string) => ok(await w.as(P_HOST, who, 'event.get', { eventId: ev }));
  const left = async (who: string) => (await get(who)).drawsLeft as number;
  const bonus = (n: number, prizeIds: string[] = [], extra: Record<string, unknown> = {}) => w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n, prizeIds, delayMin: 5, ...extra });
  return { w, ev, admin, id, drawAs, get, left, bonus };
}

test('預約全體加抽：生效前抽中指定賞的人不加，生效後才有', async (t) => {
  const { w, ev, admin, id, drawAs, get, left, bonus } = await setup();
  await drawAs(ALICE, 'A');
  await drawAs(BOB, 'C');
  const r = ok(await bonus(2, [id('A'), id('B')]));
  const round = (r.bonusRounds as Round[])[0];
  assert.equal(round.live, false);

  await t.test('生效前：誰都還沒加', async () => {
    assert.deepEqual([await left(ALICE), await left(BOB), await left(DAVE)], [0, 0, 1]);
  });

  await t.test('預約後、生效前才抽中 B（還沒開籤）也排除', async () => {
    w.advance(4 * MIN);
    await drawAs(CAROL, 'B', false);
  });

  await t.test('生效後：排除 Alice、Carol；Bob、沒抽過的 Dave 都 +2', async () => {
    w.advance(1 * MIN);
    assert.deepEqual([await left(ALICE), await left(BOB), await left(CAROL), await left(DAVE)], [0, 2, 0, 3]);
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'ALREADY_DRAWN');
  });

  await t.test('生效後才用加抽抽到 A：不會被倒扣', async () => {
    await drawAs(BOB, 'A', false);
    assert.equal(await left(BOB), 1);
    await drawAs(BOB, 'C', false);
    assert.equal(await left(BOB), 0);
    fails(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }), 'ALREADY_DRAWN');
  });

  await t.test('活動頁：排除名單只列已開籤的人，開了才補上', async () => {
    let b = (await get(DAVE)).bonus as Bonus[];
    assert.equal(b.length, 1);
    assert.equal(b[0].live, true);
    assert.deepEqual(b[0].excluded, ['N2']); // Carol 還沒開
    await w.openAll();
    b = (await get(DAVE)).bonus as Bonus[];
    assert.deepEqual(b[0].excluded.sort(), ['N2', 'N4']);
  });

  await t.test('沒預告：預約時不寫公開紀錄，生效時才寫', async () => {
    const pub = ok(await w.as(P_HOST, DAVE, 'event.publicLog', { eventId: ev })).items as { action: string }[];
    assert.ok(!pub.some((l) => l.action === 'draws.bonus'));
    assert.ok(pub.some((l) => l.action === 'draws.bonusLive'));
  });

  await t.test('總覽表', async () => {
    const q = (await admin()).quotaTable;
    assert.equal(q.fresh, 3);
    const row = (who: string) => q.rows.find((x: { discordId: string }) => x.discordId === who);
    assert.deepEqual([row(ALICE).bonus, row(ALICE).skipped.length, row(ALICE).quota, row(ALICE).used], [0, 1, 1, 1]);
    assert.deepEqual([row(BOB).bonus, row(BOB).quota, row(BOB).used], [2, 3, 3]);
  });

  await t.test('撤回：還沒用掉的收回', async () => {
    ok(await w.as(P_HOST, OWNER, 'draws.bonusRevoke', { eventId: ev, roundId: round.id }));
    assert.equal(await left(DAVE), 1);
    assert.equal(((await get(DAVE)).bonus as Bonus[]).length, 0);
    fails(await w.as(P_HOST, OWNER, 'draws.bonusRevoke', { eventId: ev, roundId: round.id }), 'BAD_REQUEST');
  });
});

test('預約全體加抽：預告、取消預約、改預告', async () => {
  const { w, ev, get, left, bonus } = await setup();
  const r = ok(await bonus(1, [], { announce: true }));
  const id = r.bonusRounds[0].id;
  let b = (await get(DAVE)).bonus as Bonus[];
  assert.deepEqual([b.length, b[0].live, b[0].n], [1, false, 1]);
  const pub = ok(await w.as(P_HOST, DAVE, 'event.publicLog', { eventId: ev })).items as { action: string }[];
  assert.ok(pub.some((l) => l.action === 'draws.bonus'));
  ok(await w.as(P_HOST, OWNER, 'draws.bonusAnnounce', { eventId: ev, roundId: id, on: false }));
  assert.equal(((await get(DAVE)).bonus as Bonus[]).length, 0);
  ok(await w.as(P_HOST, OWNER, 'draws.bonusRevoke', { eventId: ev, roundId: id }));
  w.advance(10 * MIN);
  assert.equal(await left(DAVE), 1);
  b = (await get(DAVE)).bonus as Bonus[];
  assert.equal(b.length, 0);
});

test('預約全體加抽：生效時加版本號（開著頁面的人會更新）', async () => {
  const { w, ev, bonus, get } = await setup();
  ok(await bonus(1));
  const v0 = (await get(DAVE)).version;
  assert.equal(ok(await w.as(P_HOST, DAVE, 'event.get', { eventId: ev, version: v0 })).unchanged, true);
  w.advance(5 * MIN);
  const g = ok(await w.as(P_HOST, DAVE, 'event.get', { eventId: ev, version: v0 }));
  assert.ok(!g.unchanged);
  assert.equal(g.drawsLeft, 2);
});

test('預約全體加抽：中獎紀錄被刪掉，自動拿回加抽', async () => {
  const { w, id, drawAs, left, bonus } = await setup();
  const d = await drawAs(ALICE, 'A');
  ok(await bonus(1, [id('A')]));
  w.advance(5 * MIN);
  assert.equal(await left(ALICE), 0);
  w.d1.db.prepare('DELETE FROM draws WHERE id = ?').run(d.draw.id);
  assert.equal(await left(ALICE), 2);
});

test('預約全體加抽：檢查與權限', async () => {
  const { w, ev, bonus } = await setup();
  fails(await w.as(P_HOST, ALICE, 'draws.bonus', { eventId: ev, n: 1, delayMin: 5 }), 'FORBIDDEN');
  fails(await bonus(0), 'BAD_REQUEST');
  fails(await bonus(101), 'BAD_REQUEST');
  fails(await bonus(1, ['nope']), 'BAD_REQUEST');
  fails(await bonus(1, [], { delayMin: -1 }), 'BAD_REQUEST');
  fails(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, at: new Date(w.now - 5 * 60_000).toISOString() }), 'BAD_REQUEST', /過了/);
  fails(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, at: new Date(w.now + 3 * 86400e3).toISOString() }), 'BAD_REQUEST', /結束/);
  ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, at: new Date(w.now + 10 * 60_000).toISOString() }));
  fails(await w.as(P_HOST, OWNER, 'draws.bonusRevoke', { eventId: ev, roundId: 'nope' }), 'NOT_FOUND');
});

test('預約全體加抽：相同內容的預約不能重複，生效後可以再約', async () => {
  const { w, id, bonus } = await setup();
  ok(await bonus(1, [id('A')]));
  fails(await bonus(1, [id('A')], { delayMin: 30 }), 'BAD_REQUEST', /相同/);
  ok(await bonus(2, [id('A')]));
  ok(await bonus(1, [id('B')]));
  w.advance(6 * MIN);
  ok(await bonus(1, [id('A')]));
});

test('預約全體加抽：兩個分頁同時送出相同預約，只成立一個', async () => {
  const { w, ev, admin, bonus } = await setup();
  w.d1.beforeBatch = () => {
    w.d1.beforeBatch = undefined;
    const row = w.d1.db.prepare('SELECT bonus_draws FROM events WHERE id = ?').get(ev) as { bonus_draws: string };
    const a = JSON.parse(row.bonus_draws);
    a.push({ id: 'other', n: 1, prizeIds: [], tiers: [], prizes: [], at: w.now + 5 * MIN, createdAt: w.now, byName: 'x', announce: false, key: '1:' });
    w.d1.db.prepare('UPDATE events SET bonus_draws = ? WHERE id = ?').run(JSON.stringify(a), ev);
  };
  fails(await bonus(1), 'BAD_REQUEST');
  assert.equal((await admin()).bonusRounds.length, 1);
});

test('預約全體加抽：測試模式中不能預約；取消時剛好切到測試模式不會取消', async () => {
  const { w, ev, bonus } = await setup();
  const r = ok(await bonus(1));
  w.d1.beforeBatch = () => {
    w.d1.beforeBatch = undefined;
    w.d1.db.prepare('UPDATE events SET test_mode = 1 WHERE id = ?').run(ev);
  };
  fails(await w.as(P_HOST, OWNER, 'draws.bonusRevoke', { eventId: ev, roundId: r.bonusRounds[0].id }), 'BAD_REQUEST', /測試模式/);
  const row = w.d1.db.prepare('SELECT bonus_draws FROM events WHERE id = ?').get(ev) as { bonus_draws: string };
  assert.equal(JSON.parse(row.bonus_draws)[0].revokedAt, undefined);
  fails(await bonus(2), 'BAD_REQUEST', /測試模式/);
});

test('預約全體加抽：和個人加抽、基本抽數相加', async () => {
  const { w, ev, id, drawAs, left, bonus } = await setup();
  await drawAs(ALICE, 'A');
  ok(await bonus(1));
  ok(await bonus(1, [id('A')]));
  ok(await w.as(P_HOST, OWNER, 'draws.grant', { eventId: ev, discordId: ALICE, n: 3, name: 'A' }));
  ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 2 }));
  w.advance(5 * MIN);
  // Alice：基本 2 + 第一輪 1 + 個人 3 − 已抽 1
  assert.equal(await left(ALICE), 5);
  assert.equal(await left(BOB), 4);
});

test('全體加抽：現在生效；5 分鐘內不能再發一次相同的', async () => {
  const { w, ev, id, drawAs, get, left, bonus } = await setup();
  await drawAs(ALICE, 'A');
  w.advance(1000);
  ok(await bonus(1, [id('A')], { delayMin: 0 }));
  assert.equal(await left(ALICE), 0);
  assert.equal(await left(BOB), 2);
  fails(await bonus(1, [id('A')], { delayMin: 0 }), 'BAD_REQUEST', /相同/);
  w.advance(5 * MIN + 1000);
  ok(await bonus(1, [id('A')], { delayMin: 0 }));
  assert.equal(await left(BOB), 3);
  const b = (await get(DAVE)).bonus as Bonus[];
  assert.deepEqual(b.map((x) => x.live), [true, true]);
  // 生效紀錄的時間是生效時間
  const logs = w.d1.db.prepare("SELECT time FROM audit_log WHERE event_id = ? AND action = 'draws.bonusLive' ORDER BY id").all(ev) as { time: number }[];
  assert.equal(logs.length, 2);
});

test('全體加抽：只打開公開紀錄也會標成生效、寫紀錄（時間是生效時間）', async () => {
  const { w, ev, bonus } = await setup();
  ok(await bonus(1, [], { delayMin: 5 }));
  const at = w.now + 5 * MIN;
  w.advance(20 * MIN);
  const pub = ok(await w.as(P_HOST, DAVE, 'event.publicLog', { eventId: ev })).items as { action: string; time: string }[];
  const l = pub.find((x) => x.action === 'draws.bonusLive')!;
  assert.equal(Date.parse(l.time), at);
});

test('全體加抽：刪過紀錄的人，加抽多出來的那一抽不標成重抽', async () => {
  const { w, ev, drawAs, bonus } = await setup();
  const d = await drawAs(ALICE, 'C');
  ok(await w.as(P_HOST, OWNER, 'draw.delete', { eventId: ev, drawId: d.draw.id, restock: true, reason: '測試' }));
  await drawAs(ALICE, 'C');
  ok(await bonus(1, [], { delayMin: 0 }));
  w.advance(1000);
  await drawAs(ALICE, 'C');
  const rows = w.d1.db.prepare('SELECT redo_times FROM draws WHERE event_id = ? AND discord_id = ? ORDER BY time').all(ev, ALICE) as { redo_times: number }[];
  assert.deepEqual(rows.map((r) => r.redo_times), [1, 0]);
});

test('全體加抽：同賞別有多個獎品只排除其中一個時，公開文字寫獎品名稱', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', '大抱枕', 5], ['A', '小吊飾', 5], ['B', 'B賞', 5]]);
  const prizes = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev })).prizes as { id: string; name: string }[];
  const pid = (name: string) => prizes.find((p) => p.name === name)!.id;
  const r = ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: [pid('大抱枕'), pid('B賞')], delayMin: 0 }));
  assert.deepEqual(r.bonusRounds[0].tiers, ['A 大抱枕', 'B']);
});

test('全體加抽：到期後第一個請求就是抽獎：用完的人靠加抽抽得到；之後打開頁面才寫生效紀錄（只一筆）', async () => {
  const { w, ev, drawAs, bonus, get } = await setup();
  await drawAs(BOB, 'C');
  ok(await bonus(1, [], { delayMin: 5 }));
  w.advance(6 * MIN);
  await drawAs(BOB, 'C', false);
  const count = () => (w.d1.db.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE event_id = ? AND action = 'draws.bonusLive'").get(ev) as { c: number }).c;
  assert.equal(count(), 0);
  await get(DAVE);
  await get(CAROL);
  assert.equal(count(), 1);
});

test('全體加抽：標生效失敗不影響看活動頁，下一次再標', async () => {
  const { w, ev, bonus, get, left } = await setup();
  ok(await bonus(1, [], { delayMin: 5 }));
  w.advance(6 * MIN);
  w.d1.beforeBatch = (stmts) => {
    if (!stmts.some((x) => x.sql.includes('.live'))) return;
    w.d1.beforeBatch = undefined;
    throw new Error('D1_ERROR: database is locked');
  };
  assert.equal(await left(DAVE), 2);
  assert.equal((await get(DAVE)).bonus[0].live, true);
  const c = (w.d1.db.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE event_id = ? AND action = 'draws.bonusLive'").get(ev) as { c: number }).c;
  assert.equal(c, 1);
});

test('全體加抽：生效後活動被關閉，看頁面時仍補寫生效紀錄', async () => {
  const { w, ev, bonus, get } = await setup();
  ok(await bonus(1, [], { delayMin: 5 }));
  w.advance(6 * MIN);
  w.d1.db.prepare('UPDATE events SET closed = 1 WHERE id = ?').run(ev);
  await w.as(P_HOST, OWNER, 'event.get', { eventId: ev });
  const c = (w.d1.db.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE event_id = ? AND action = 'draws.bonusLive'").get(ev) as { c: number }).c;
  assert.equal(c, 1);
});

test('全體加抽：生效後把結束時間改到生效前，看頁面時仍補寫生效紀錄', async () => {
  const { w, ev, bonus } = await setup();
  ok(await bonus(1, [], { delayMin: 5 }));
  w.advance(6 * MIN);
  w.d1.db.prepare('UPDATE events SET end_at = ? WHERE id = ?').run(w.now - 30 * MIN, ev);
  await w.as(P_HOST, OWNER, 'event.get', { eventId: ev });
  const c = (w.d1.db.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE event_id = ? AND action = 'draws.bonusLive'").get(ev) as { c: number }).c;
  assert.equal(c, 1);
});

test('全體加抽：超過 20 輪同時到期，一次全部標成生效', async () => {
  const { w, bonus, get } = await setup();
  for (let k = 1; k <= 25; k++) ok(await bonus(k, [], { delayMin: 5 }));
  w.advance(6 * MIN);
  const b = (await get(DAVE)).bonus as Bonus[];
  assert.equal(b.length, 25);
  assert.ok(b.every((x) => x.live));
});

test('全體加抽：房間鬧鐘取下一張籤公開與下一輪加抽生效較早者；過期未標的也算；測試模式不算', async () => {
  const { nextDue } = await import('../src/realtime.ts');
  const ev = (rounds: object[], test_mode = 0) => ({ bonus_draws: JSON.stringify(rounds), test_mode }) as never;
  const r = (at: number, extra: object = {}) => ({ id: String(at), n: 1, prizeIds: [], tiers: [], prizes: [], at, createdAt: 0, byName: '', announce: false, key: '', ...extra });
  assert.equal(nextDue(0, ev([])), 0);
  assert.equal(nextDue(5000, ev([r(9000)])), 5000);
  assert.equal(nextDue(50000, ev([r(9000), r(7000)])), 9000);
  assert.equal(nextDue(0, ev([r(9000, { live: 1 }), r(8000, { revokedAt: 1 })])), 0);
  assert.equal(nextDue(0, ev([r(100)])), 2100); // 過期的也算（房間馬上叫）
  assert.equal(nextDue(0, ev([r(9000)], 1)), 0);
});

test('全體加抽：祝賀特效資料只在自己拿到、還沒用完時給', async () => {
  const { w, id, drawAs, get, bonus } = await setup();
  await drawAs(ALICE, 'A');
  w.advance(1000);
  ok(await bonus(2, [id('A')], { delayMin: 0 }));
  assert.equal((await get(ALICE)).bonusGift, null);
  const g = (await get(BOB)).bonusGift;
  assert.equal(g.n, 2);
  assert.equal(g.left, 2);
  w.advance(1000);
  await drawAs(BOB, 'C');
  await drawAs(BOB, 'C');
  await drawAs(BOB, 'C');
  assert.equal((await get(BOB)).bonusGift, null);
});

test('全體加抽：指定時間選了剛過去的那一分鐘，當成現在（不回溯）', async () => {
  const { w, ev, id, drawAs, left } = await setup();
  await drawAs(ALICE, 'A');
  w.advance(20_000);
  // Alice 20 秒前抽中 A；管理員把生效時間填成 40 秒前（分鐘欄位截掉秒數）、排除 A
  ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 1, prizeIds: [id('A')], at: new Date(w.now - 40_000).toISOString() }));
  assert.equal(await left(ALICE), 0);
  assert.equal(await left(DAVE), 2);
});

test('全體加抽：到點還沒標生效就撤回，公開紀錄先有生效、再有撤回', async () => {
  const { w, ev, bonus } = await setup();
  const r = ok(await bonus(1));
  w.advance(6 * MIN);
  // 沒有任何人打開頁面（還沒標生效）就撤回
  ok(await w.as(P_HOST, OWNER, 'draws.bonusRevoke', { eventId: ev, roundId: (r.bonusRounds as Round[])[0].id }));
  const acts = (w.d1.db.prepare("SELECT action FROM audit_log WHERE event_id = ? AND action LIKE 'draws.bonus%' AND public = 1 ORDER BY id").all(ev) as { action: string }[]).map((x) => x.action);
  assert.deepEqual(acts.filter((a) => a === 'draws.bonusLive' || a === 'draws.bonusRevoke'), ['draws.bonusLive', 'draws.bonusRevoke']);
});
