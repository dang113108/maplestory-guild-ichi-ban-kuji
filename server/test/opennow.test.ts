import { test } from 'node:test';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, OWNER, P_HOST, openEvent, rid, standardWorld } from './world.ts';

const iso = (ms: number) => new Date(ms).toISOString();

test('event.openNow', async (t) => {
  const w = await standardWorld();

  await t.test('upcoming + manually closed: opens and moves start to now; draws work', async () => {
    // 建立時沒勾「直接開放」＝手動關閉；開始時間在一小時後
    const ev = ok(await w.as(P_HOST, OWNER, 'event.create', { name: 'n', startAt: iso(w.now + 3600e3), endAt: iso(w.now + 7200e3) })).eventId;
    ok(await w.as(P_HOST, OWNER, 'prize.save', { eventId: ev, tier: 'A', name: 'a', remaining: 3 }));
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'EVENT_CLOSED');
    const d = ok(await w.as(P_HOST, OWNER, 'event.openNow', { eventId: ev }));
    assert.equal(d.event.closed, false);
    assert.equal(new Date(d.event.startAt).getTime(), w.now);
    assert.equal(d.event.status, 'open');
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    // 公開紀錄看得到，寫了開始時間的前後
    const log = (await w.env.DB.prepare("SELECT detail FROM audit_log WHERE event_id = ? AND action = 'event.openNow'").bind(ev).all<{ detail: string }>()).results;
    assert.equal(log.length, 1);
    assert.equal(JSON.parse(log[0].detail).before.startAt, iso(w.now + 3600e3));
    // 已經開放了：再按一次會被擋，也不會多一筆紀錄
    fails(await w.as(P_HOST, OWNER, 'event.openNow', { eventId: ev }), 'BAD_REQUEST', /已經開放/);
  });

  await t.test('started but manually closed: reopens, keeps the original start time', async () => {
    const ev = await openEvent(w, P_HOST);
    const before = ok(await w.as(P_HOST, OWNER, 'event.setClosed', { eventId: ev, closed: true })).event.startAt;
    const d = ok(await w.as(P_HOST, OWNER, 'event.openNow', { eventId: ev }));
    assert.equal(d.event.closed, false);
    assert.equal(d.event.startAt, before);
  });

  await t.test('ended event cannot be opened now', async () => {
    const ev = ok(await w.as(P_HOST, OWNER, 'event.create', { name: 'old', startAt: iso(w.now - 7200e3), endAt: iso(w.now - 3600e3) })).eventId;
    fails(await w.as(P_HOST, OWNER, 'event.openNow', { eventId: ev }), 'BAD_REQUEST', /結束/);
  });

  await t.test('needs the access permission', async () => {
    const ev = ok(await w.as(P_HOST, OWNER, 'event.create', { name: 'p', startAt: iso(w.now + 3600e3), endAt: iso(w.now + 7200e3) })).eventId;
    fails(await w.as(P_HOST, ALICE, 'event.openNow', { eventId: ev }), 'FORBIDDEN');
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: BOB, canPrize: true }));
    fails(await w.as(P_HOST, BOB, 'event.openNow', { eventId: ev }), 'FORBIDDEN'); // 只有獎品權限
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: BOB, canPrize: true, canAccess: true }));
    ok(await w.as(P_HOST, BOB, 'event.openNow', { eventId: ev }));
  });
});
