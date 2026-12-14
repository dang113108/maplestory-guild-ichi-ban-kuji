import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, CAROL, OWNER, P_HOST, ROLE_A, openEvent, rid, standardWorld } from './world.ts';

const iso = (ms: number) => new Date(ms).toISOString();
const remaining = (d: { prizes: { remaining: number }[] }) => d.prizes.reduce((n, p) => n + p.remaining, 0);

test('測試模式', async (t) => {
  const w = await standardWorld();
  // 還沒開始、限定身分組的活動；BOB 是管理員（有開放權限），ALICE 是一般人
  const upcoming = async () => {
    const ev = ok(await w.as(P_HOST, OWNER, 'event.create', { name: 't', startAt: iso(w.now + 3600e3), endAt: iso(w.now + 7200e3), openNow: true })).eventId;
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'A', name: 'a', remaining: 2 }));
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'B', name: 'b', remaining: 3 }));
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: BOB, canPrize: true, canAccess: true }));
    return ev;
  };

  await t.test('開著時：管理員（不用身分組）能進、能抽；一般人跟尚未開始一樣', async () => {
    const ev = await upcoming();
    ok(await w.as(P_HOST, OWNER, 'event.setRoles', { eventId: ev, roles: [{ id: ROLE_A, label: 'A' }] }));
    const on = ok(await w.as(P_HOST, BOB, 'event.setTestMode', { eventId: ev, on: true }));
    assert.equal(on.event.testMode, true);
    assert.equal(on.event.status, 'upcoming', '管理頁顯示原本的狀態');

    // 管理員：開放中、能抽（沒有 ROLE_A 也可以）
    const g = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
    assert.equal(g.event.status, 'open');
    assert.equal(g.event.testMode, true);
    assert.equal(g.canDraw, true);
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, OWNER, 'event.draw', { eventId: ev, reqId: rid() }));
    // 每人可抽次數照設定（1 次）
    fails(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }), 'ALREADY_DRAWN');

    // 一般人：就算有身分組、開始時間到了，也是尚未開始，進不去、不能抽
    w.setMember('300000000000000001', ALICE, { roles: [ROLE_A] });
    w.advance(2 * 3600e3 - 60e3);
    fails(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }), 'EVENT_CLOSED', /尚未開始/);
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'EVENT_CLOSED');
    const list = ok(await w.as(P_HOST, ALICE, 'events.list', {})) as { id: string; status: string; canEnter: boolean; testMode?: boolean }[];
    const mine = list.find((x) => x.id === ev)!;
    assert.equal(mine.status, 'upcoming');
    assert.equal(mine.canEnter, false);
    assert.equal(mine.testMode, undefined);
    const staffList = ok(await w.as(P_HOST, BOB, 'events.list', {})) as { id: string; testMode?: boolean }[];
    assert.equal(staffList.find((x) => x.id === ev)!.testMode, true);
    w.advance(-(2 * 3600e3 - 60e3));
  });

  await t.test('結束時間過了還沒關測試：一般人看到已結束，但還是進不去', async () => {
    const ev = await upcoming();
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    w.advance(3 * 3600e3);
    fails(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }), 'EVENT_CLOSED', /已結束/);
    fails(await w.as(P_HOST, ALICE, 'event.publicLog', { eventId: ev }), 'EVENT_CLOSED');
    const it = (ok(await w.as(P_HOST, ALICE, 'events.list', {})) as { id: string; status: string; canEnter: boolean }[]).find((x) => x.id === ev)!;
    assert.equal(it.status, 'ended');
    assert.equal(it.canEnter, false);
    w.advance(-3 * 3600e3);
  });

  await t.test('關掉（預設）：清掉測試抽的籤並放回，之後照時間開放；不進公開紀錄', async () => {
    const ev = await upcoming();
    ok(await w.as(P_HOST, BOB, 'event.setTestMode', { eventId: ev, on: true }));
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, OWNER, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, OWNER, 'draw.message', { eventId: ev, drawId: (await w.q<{ id: string }>('SELECT id FROM draws WHERE event_id = ? AND discord_id = ?', ev, OWNER))[0].id, message: '測試' }));
    const off = ok(await w.as(P_HOST, BOB, 'event.setTestMode', { eventId: ev, on: false }));
    assert.equal(off.event.testMode, false);
    assert.equal(off.draws.length, 0);
    assert.equal(remaining(off), 5);
    // 開始時間還沒到：尚未開始（管理員也一樣）
    assert.equal(off.event.status, 'upcoming');
    fails(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }), 'EVENT_CLOSED');
    // 時間到了：大家都能抽，剛剛測試抽過的管理員次數也回來了
    w.advance(3600e3);
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    const pub = ok(await w.as(P_HOST, ALICE, 'event.publicLog', { eventId: ev }));
    const acts = (pub.items as { action: string }[]).map((x) => x.action);
    assert.ok(!acts.some((a) => a.startsWith('test.') || a.startsWith('event.test') || a.startsWith('draws.reset')), acts.join());
    const logs = await w.q<{ action: string; public: number }>("SELECT action, public FROM audit_log WHERE event_id = ? AND (action LIKE 'test.%' OR action LIKE 'event.test%')", ev);
    assert.deepEqual([...new Set(logs.map((l) => l.action))].sort(), ['event.testEnd', 'event.testStart', 'test.reset.item']);
    assert.ok(logs.every((l) => l.public === 0));
    w.advance(-3600e3);
  });

  await t.test('關掉、保留：測試抽的籤留下來當正式的', async () => {
    const ev = await upcoming();
    ok(await w.as(P_HOST, BOB, 'event.setTestMode', { eventId: ev, on: true }));
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    const off = ok(await w.as(P_HOST, BOB, 'event.setTestMode', { eventId: ev, on: false, clear: false }));
    assert.equal(off.draws.length, 1);
    assert.equal(remaining(off), 4);
  });

  await t.test('已經有人抽過（正式）就不能開；已結束不能開；要開放權限', async () => {
    const ev = await openEvent(w, P_HOST);
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    fails(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }), 'BAD_REQUEST', /已經有人抽過/);

    const old = ok(await w.as(P_HOST, OWNER, 'event.create', { name: 'old', startAt: iso(w.now - 7200e3), endAt: iso(w.now - 3600e3) })).eventId;
    fails(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: old, on: true }), 'BAD_REQUEST', /結束/);

    const ev2 = await upcoming();
    fails(await w.as(P_HOST, ALICE, 'event.setTestMode', { eventId: ev2, on: true }), 'FORBIDDEN');
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev2, discordId: CAROL, canPrize: true }));
    fails(await w.as(P_HOST, CAROL, 'event.setTestMode', { eventId: ev2, on: true }), 'FORBIDDEN');
    // 只有獎品權限的管理員也算管理員：能進、能抽
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev2, on: true }));
    ok(await w.as(P_HOST, CAROL, 'event.draw', { eventId: ev2, reqId: rid() }));
    fails(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev2, on: true }), 'BAD_REQUEST', /已經是/);
  });

  await t.test('手動關閉＋開始時間已過：測試模式蓋過去；關掉後照手動關閉', async () => {
    const ev = await openEvent(w, P_HOST);
    ok(await w.as(P_HOST, OWNER, 'event.setClosed', { eventId: ev, closed: true }));
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
    ok(await w.as(P_HOST, OWNER, 'event.draw', { eventId: ev, reqId: rid() }));
    const off = ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: false }));
    assert.equal(off.event.status, 'closed');
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'EVENT_CLOSED');
  });

  await t.test('被刪過籤的管理員測試抽：不算重抽，開籤後不會寫公開的「重抽結果」', async () => {
    const ev = await upcoming();
    // 先讓它開放、BOB 正式抽一張再被刪掉（放回），籤池回到沒人抽過
    ok(await w.as(P_HOST, OWNER, 'event.openNow', { eventId: ev }));
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    const id = (await w.q<{ id: string }>('SELECT id FROM draws WHERE event_id = ?', ev))[0].id;
    ok(await w.as(P_HOST, OWNER, 'draw.delete', { eventId: ev, drawId: id, restock: true, reason: '重抽' }));
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
    const d = ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, BOB, 'draw.reveal', { eventId: ev, drawId: d.draw.id }));
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: false }));
    const redo = await w.q("SELECT 1 FROM audit_log WHERE event_id = ? AND action = 'draw.redo'", ev);
    assert.equal(redo.length, 0);
  });

  await t.test('測試模式裡刪籤、全部重來：不進公開紀錄，也不算正式的重抽', async () => {
    const ev = await upcoming();
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    const id = (await w.q<{ id: string }>('SELECT id FROM draws WHERE event_id = ?', ev))[0].id;
    ok(await w.as(P_HOST, OWNER, 'draw.delete', { eventId: ev, drawId: id, restock: true, reason: '測試' }));
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, OWNER, 'draws.reset', { eventId: ev, restock: true }));
    const pubLogs = await w.q("SELECT action FROM audit_log WHERE event_id = ? AND public = 1 AND action IN ('draw.delete', 'draws.reset', 'draws.reset.item')", ev);
    assert.equal(pubLogs.length, 0);
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: false }));
    w.advance(3600e3);
    const d = ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.ok(!d.draw.redoTimes, '正式抽的不算重抽');
    w.advance(-3600e3);
  });

  await t.test('已經開抽（時間到、開放中）但還沒人抽：可以開；開著的一般人重讀、抽籤都被擋', async () => {
    const ev = await openEvent(w, P_HOST);
    ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev })); // 一般人本來在活動頁上
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
    fails(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }), 'EVENT_CLOSED', /尚未開始/);
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'EVENT_CLOSED');
    ok(await w.as(P_HOST, OWNER, 'event.draw', { eventId: ev, reqId: rid() }));
    // 結束（清掉）後照原本的時間：馬上開放
    const off = ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: false }));
    assert.equal(off.event.status, 'open');
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
  });

  await t.test('已經開抽而且有人抽過：不能開；全部清掉（全部重來）之後才可以', async () => {
    const ev = await openEvent(w, P_HOST);
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    fails(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }), 'BAD_REQUEST', /已經有人抽過/);
    // 刪掉一筆還有一筆：還是不行
    const ids = (await w.q<{ id: string }>('SELECT id FROM draws WHERE event_id = ?', ev)).map((x) => x.id);
    ok(await w.as(P_HOST, OWNER, 'draw.delete', { eventId: ev, drawId: ids[0], restock: true, reason: 'x' }));
    fails(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }), 'BAD_REQUEST', /已經有人抽過/);
    ok(await w.as(P_HOST, OWNER, 'draws.reset', { eventId: ev, restock: true }));
    const on = ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
    assert.equal(on.event.testMode, true);
    // 沒有開成功的那兩次不會留下紀錄
    const starts = await w.q("SELECT 1 FROM audit_log WHERE event_id = ? AND action = 'event.testStart'", ev);
    assert.equal(starts.length, 1);
  });

  await t.test('保留結束後：籤變正式的，不能再開測試模式', async () => {
    const ev = await upcoming();
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: false, clear: false }));
    // 保留測試籤一定公開（不然管理員能在開賣前偷抽到大獎再保留）
    const keep = await w.q<{ public: number }>("SELECT public FROM audit_log WHERE event_id = ? AND action = 'event.testKeep'", ev);
    assert.deepEqual(keep.map((x) => x.public), [1]);
    fails(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }), 'BAD_REQUEST', /已經有人抽過/);
    fails(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: false }), 'BAD_REQUEST', /不是測試模式/);
  });

  await t.test('款式：自己挑（還沒挑）、隨機給的測試籤清掉後，獎項和款式數量都回到原樣', async () => {
    const ev = await upcoming();
    ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 5 }));
    const img = (k: string) => `https://img.test/${k}.png`;
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'C', name: 'c', choose: true, variants: [{ imageUrl: img('a'), remaining: 2 }, { imageUrl: img('b'), remaining: 2 }] }));
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'D', name: 'd', variants: [{ imageUrl: img('c'), remaining: 1 }, { imageUrl: img('d'), remaining: 2 }] }));
    const snap = async () => (ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev })).prizes as { tier: string; remaining: number; variants: { remaining: number }[] }[]).map((p) => [p.tier, p.remaining, p.variants.map((x) => x.remaining)]);
    const before = JSON.stringify(await snap());
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
    for (let i = 0; i < 5; i++) {
      const r = ok(await w.as(P_HOST, OWNER, 'event.draw', { eventId: ev, reqId: rid() }));
      // 自己挑的：一半挑、一半留著不挑
      if (r.draw.variantPending && i % 2) ok(await w.as(P_HOST, OWNER, 'draw.chooseVariant', { eventId: ev, drawId: r.draw.id, variantIds: [r.draw.choices[0].id] }));
    }
    assert.notEqual(JSON.stringify(await snap()), before);
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: false }));
    assert.equal(JSON.stringify(await snap()), before);
  });

  await t.test('結束時間過了才結束測試：可以結束並清掉，之後一般人可以看結果（是空的）', async () => {
    const ev = await upcoming();
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
    ok(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }));
    w.advance(3 * 3600e3);
    fails(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }), 'EVENT_CLOSED', /已結束/);
    const off = ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: false }));
    assert.equal(off.draws.length, 0);
    const g = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
    assert.equal(g.event.status, 'ended');
    assert.equal(g.publicDraws.length, 0);
    w.advance(-3 * 3600e3);
  });

  await t.test('測試中被拿掉管理員：就跟一般人一樣進不去、不能抽', async () => {
    const ev = await upcoming();
    ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
    ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: BOB, canPrize: false, canAccess: false }));
    fails(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }), 'EVENT_CLOSED');
    fails(await w.as(P_HOST, BOB, 'event.draw', { eventId: ev, reqId: rid() }), 'EVENT_CLOSED');
  });
});
