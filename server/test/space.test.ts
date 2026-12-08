import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, C_HOST, GUILD2, OWNER, P_HOST, openEvent, rid, standardWorld } from './world.ts';

test('空間隔離', async (t) => {
  const w = await standardWorld();
  const pEv = await openEvent(w, P_HOST);
  const cEv = await openEvent(w, C_HOST);

  await t.test('events of the other space are invisible', async () => {
    const list = ok(await w.as(C_HOST, ALICE, 'events.list', {}));
    assert.deepEqual(list.map((e: { id: string }) => e.id), [cEv]);
    fails(await w.as(C_HOST, ALICE, 'event.get', { eventId: pEv }), 'NOT_FOUND');
    fails(await w.as(C_HOST, ALICE, 'event.draw', { eventId: pEv, reqId: rid() }), 'NOT_FOUND');
    fails(await w.as(C_HOST, OWNER, 'event.adminData', { eventId: pEv }), 'NOT_FOUND');
    fails(await w.as(C_HOST, OWNER, 'prize.save', { eventId: pEv, tier: 'A', name: 'a', remaining: 1 }), 'NOT_FOUND');
  });
  await t.test('non-member of other server cannot log in there', async () => {
    const r = await w.oauth(C_HOST, BOB);
    assert.equal(r.cookie, null);
  });
  await t.test('admin rights do not cross spaces', async () => {
    ok(await w.as(P_HOST, OWNER, 'eventCreator.save', { discordId: ALICE, enabled: true }));
    assert.equal(ok(await w.as(P_HOST, ALICE, 'me')).canCreateEvents, true);
    assert.equal(ok(await w.as(C_HOST, ALICE, 'me')).canCreateEvents, false);
  });
  await t.test('logs, users, serial numbers separated', async () => {
    const pl = ok(await w.as(P_HOST, OWNER, 'logs.list', {}));
    const cl = ok(await w.as(C_HOST, OWNER, 'logs.list', {}));
    assert.ok(pl.items.every((l: { eventId: string }) => l.eventId !== cEv));
    assert.ok(cl.items.every((l: { eventId: string }) => l.eventId !== pEv));
    const cu = ok(await w.as(C_HOST, OWNER, 'owner.data')).users;
    assert.ok(!cu.some((u: { discordId: string }) => u.discordId === BOB));
    const items = ok(await w.as(C_HOST, OWNER, 'events.list', { page: 0 })).items;
    assert.equal(items[0].no, 1);
  });
  await t.test('session lists separated', async () => {
    const s = ok(await w.as(C_HOST, OWNER, 'sessions.list'));
    assert.ok(!s.some((x: { discordId: string }) => x.discordId === BOB));
  });
  await t.test('same user draws in both spaces independently', async () => {
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: pEv, reqId: 'same-req-01' }));
    ok(await w.as(C_HOST, ALICE, 'event.draw', { eventId: cEv, reqId: 'same-req-01' }));
  });
  void GUILD2;
});

test('HTML 注入', async (t) => {
  const w = await standardWorld();
  const tpl = '<!doctype html><html><head><meta charset="utf-8"><title>貓尾草一番賞</title><link rel="icon" href="/favicon.ico"><meta property="og:title" content="貓尾草"></head><body></body></html>';
  await t.test('only current space data, old branding removed', () => {
    const h = w.html(P_HOST, tpl);
    assert.match(h, /<title>penguin 空間<\/title>/);
    assert.ok(!h.includes('貓尾草'));
    assert.match(h, /<script type="application\/json" id="kuji-space">/);
    assert.doesNotMatch(h, /<script>/); // 不需要開放 inline script
    assert.ok(h.includes('小酒館'));
    assert.ok(!h.includes('200000000000000011')); // 身分組 ID 不外流
    assert.ok(!h.includes(OWNER));
    assert.ok(!h.includes('300000000000000001')); // 伺服器 ID 不外流
  });
  await t.test('escapes < in injected JSON and HTML', async () => {
    await w.d1.prepare("UPDATE spaces SET name = '</script><b>x' WHERE host = ?").bind(C_HOST).run();
    const { loadSpace } = await import('../src/context.ts');
    w.spaces[C_HOST] = (await loadSpace(w.env.DB, C_HOST))!;
    const h = w.html(C_HOST, tpl);
    assert.ok(!h.includes('</script><b>'));
    assert.ok(h.includes('&lt;/script&gt;'));
    assert.ok(h.includes('\\u003c/script'));
  });
});

test('資料庫暫時連不上', async (t) => {
  const w = await standardWorld();
  const worker = (await import('../src/index.ts')).default;
  const html = '<!doctype html><html><head><title>x</title></head><body></body></html>';
  const ASSETS = { fetch: async () => new Response(html, { headers: { 'Content-Type': 'text/html' } }) };
  let broken = false;
  const DB = new Proxy(w.env.DB, {
    get(target, k) {
      if (broken && k === 'prepare') throw new Error('D1_ERROR: Network connection lost.');
      const v = (target as unknown as Record<string | symbol, unknown>)[k];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  const env = { ...w.env, DB, ASSETS } as unknown as Parameters<typeof worker.fetch>[1];
  const ectx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const get = (host: string) => worker.fetch(new Request(`https://${host}/`), env, ectx);

  await t.test('space already looked up: page still opens', async () => {
    assert.equal((await get(P_HOST)).status, 200);
    broken = true;
    const res = await get(P_HOST);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /kuji-space/);
  });
  await t.test('no fallback: friendly auto-refresh page, API says OVERLOADED', async () => {
    broken = true;
    const res = await get(C_HOST);
    assert.equal(res.status, 503);
    const body = await res.text();
    assert.match(body, /伺服器忙碌中/);
    assert.match(body, /http-equiv="refresh"/);
    const api = await worker.fetch(new Request(`https://${C_HOST}/api`, { method: 'POST', body: '{}' }), env, ectx);
    assert.equal(((await api.json()) as { code: string }).code, 'OVERLOADED');
  });
});
