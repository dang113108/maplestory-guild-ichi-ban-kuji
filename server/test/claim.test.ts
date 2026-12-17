import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, OWNER, P_HOST, openEvent, rid, standardWorld } from './world.ts';

const IMG = (k: string) => `https://img.test/${k}.png`;

test('領獎狀態：標已寄出／已領、改回、權限、待挑款式不能標、活動頁看得到、只進管理紀錄', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', 'A賞', 5]]);
  ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 5 }));
  const a1 = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() })).draw;
  const a2 = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() })).draw;
  for (const d of [a1, a2]) ok(await w.as(P_HOST, ALICE, 'draw.reveal', { eventId: ev, drawId: d.id }));

  // 一般成員不能標
  fails(await w.as(P_HOST, BOB, 'draws.claim', { eventId: ev, drawIds: [a1.id], state: 'done' }), 'FORBIDDEN');
  fails(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: [a1.id], state: 'lost' }), 'BAD_REQUEST');
  fails(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: ['nope'], state: 'done' }), 'NOT_FOUND');
  fails(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: [], state: 'done' }), 'BAD_REQUEST');

  const v0 = ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev })).version;
  let d = ok(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: [a1.id], state: 'sent' }));
  assert.ok(d.version > v0, 'version bumped');
  d = ok(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: [a1.id, a2.id], state: 'done' }));
  const by = (id: string) => d.draws.find((x: { id: string }) => x.id === id);
  assert.equal(by(a1.id).claim, 'done');
  assert.equal(by(a2.id).claim, 'done');
  assert.ok(by(a1.id).claimBy);

  // 活動頁：中獎牆和自己的籤都看得到
  const pub = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
  assert.deepEqual(pub.publicDraws.map((x: { claim?: string }) => x.claim), ['done', 'done']);
  const mine = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
  assert.ok(mine.myDraws.every((x: { claim?: string }) => x.claim === 'done'));
  // 抽到的人只看得到狀態，看不到是誰標的
  assert.ok(mine.myDraws.every((x: { claimBy?: string; claimAt?: string }) => x.claimBy === undefined && x.claimAt === undefined));
  assert.ok(d.logs.items.some((l: { action: string }) => l.action === 'draws.claim'), 'logs returned');

  // 重複標同一個狀態：不多寫紀錄、不加版本
  const v1 = d.version;
  d = ok(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: [a1.id], state: 'done' }));
  assert.equal(d.version, v1);

  // 改回還沒領
  d = ok(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: [a2.id], state: '' }));
  assert.equal(by(a2.id).claim, undefined);
  const pub2 = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
  assert.deepEqual(pub2.publicDraws.map((x: { claim?: string }) => x.claim ?? '').sort(), ['', 'done']);

  // 管理紀錄有、公開紀錄沒有
  const logs = w.d1.db.prepare("SELECT public, detail FROM audit_log WHERE action = 'draws.claim'").all() as { public: number; detail: string }[];
  assert.equal(logs.length, 3);
  assert.ok(logs.every((l) => l.public === 0));
  assert.equal(JSON.parse(logs[1].detail).draws.length, 2);
  assert.ok(!pub2.publicLog.items.some((l: { action: string }) => l.action === 'draws.claim'));
});

test('領獎狀態：還沒挑款式的籤不能標', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, []);
  ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'A', name: 'A賞', choose: true, variants: [{ imageUrl: IMG('a'), remaining: 2 }, { imageUrl: IMG('b'), remaining: 2 }] }));
  const r = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() })).draw;
  assert.equal(r.variantPending, true);
  fails(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: [r.id], state: 'done' }), 'BAD_REQUEST', /挑款式/);
  // 改回還沒領不受限
  ok(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: [r.id], state: '' }));
  ok(await w.as(P_HOST, ALICE, 'draw.chooseVariant', { eventId: ev, drawId: r.id, variantIds: [r.choices[0].id] }));
  ok(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: [r.id], state: 'sent' }));
});

test('領獎狀態：還沒開的籤不能標；刪除已領的籤，公開紀錄不帶領獎資訊', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', 'A賞', 5]]);
  const r = ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() })).draw;
  fails(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: [r.id], state: 'done' }), 'BAD_REQUEST', /還沒開/);
  ok(await w.as(P_HOST, ALICE, 'draw.reveal', { eventId: ev, drawId: r.id }));
  ok(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: [r.id], state: 'done' }));
  ok(await w.as(P_HOST, OWNER, 'draw.delete', { eventId: ev, drawId: r.id, restock: true, reason: '測試' }));
  const pub = ok(await w.as(P_HOST, BOB, 'event.get', { eventId: ev }));
  const del = pub.publicLog.items.find((l: { action: string }) => l.action === 'draw.delete');
  assert.ok(del, 'delete is public');
  assert.ok(!/claim/.test(del.detail), del.detail);
});

test('領獎狀態：測試模式標的，保留測試籤後清掉', async () => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', 'A賞', 5]]);
  ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: true }));
  const r = ok(await w.as(P_HOST, OWNER, 'event.draw', { eventId: ev, reqId: rid() })).draw;
  ok(await w.as(P_HOST, OWNER, 'draw.reveal', { eventId: ev, drawId: r.id }));
  ok(await w.as(P_HOST, OWNER, 'draws.claim', { eventId: ev, drawIds: [r.id], state: 'done' }));
  const d = ok(await w.as(P_HOST, OWNER, 'event.setTestMode', { eventId: ev, on: false, clear: false }));
  assert.equal(d.draws.length, 1);
  assert.equal(d.draws[0].claim, undefined);
});
