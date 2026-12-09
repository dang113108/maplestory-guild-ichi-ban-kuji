import { test } from 'node:test';
import { assert } from './assert.ts';
import { EventRoom, POKE_MSG, REVEAL_DUE_HEADER } from '../src/room.ts';

// node 沒有 Cloudflare 的這個類別
(globalThis as Record<string, unknown>).WebSocketRequestResponsePair ??= class {};

function fakeState(socketCount: number, broken = -1) {
  const store = new Map<string, unknown>();
  let alarm: number | null = null;
  const sent: string[][] = Array.from({ length: socketCount }, () => []);
  const socks = sent.map((box, i) => ({
    send: (m: string) => {
      if (i === broken) throw new Error('gone');
      box.push(m);
    },
    close() {},
  }));
  return {
    sent,
    socks,
    get alarm() {
      return alarm;
    },
    pokes: () => sent.flat().filter((m) => m === POKE_MSG).length,
    state: {
      setWebSocketAutoResponse() {},
      getWebSockets: () => socks,
      storage: {
        get: async (k: string) => store.get(k),
        put: async (k: string, v: unknown) => void store.set(k, v),
        delete: async (k: string) => store.delete(k),
        getAlarm: async () => alarm,
        setAlarm: async (t: number) => void (alarm = t),
        deleteAlarm: async () => void (alarm = null),
      },
    },
  };
}
const notify = (room: EventRoom, due: number | null) =>
  room.fetch(new Request('https://room/notify', { method: 'POST', body: '{}', headers: due === null ? {} : { [REVEAL_DUE_HEADER]: String(due) } }));

test('房間鬧鐘：照伺服器給的時間設；時間到只叫一個分頁', async () => {
  const f = fakeState(3);
  const room = new EventRoom(f.state as unknown as DurableObjectState);
  await notify(room, 123_000);
  assert.equal(f.alarm, 123_000);
  await notify(room, null);
  assert.equal(f.alarm, 123_000, 'pushes without the header leave it alone');
  await room.alarm();
  assert.equal(f.pokes(), 1, 'only one tab is asked');
  assert.ok(f.alarm! > Date.now(), 'retry scheduled in case nothing comes back');
  // 伺服器公開後推送：沒有沒開的籤了 → 取消
  await notify(room, 0);
  assert.equal(f.alarm, null);
});

test('房間鬧鐘：比較舊的推送晚到，不會蓋掉新的', async () => {
  const f = fakeState(1);
  const room = new EventRoom(f.state as unknown as DurableObjectState);
  const send = (v: string) => room.fetch(new Request('https://room/notify', { method: 'POST', body: '{}', headers: { [REVEAL_DUE_HEADER]: v } }));
  await send('500000@2000'); // 新的：有一張沒開
  await send('0@1000'); // 舊的（算的時候還沒抽）晚到
  assert.equal(f.alarm, 500_000);
});

test('房間鬧鐘：叫不到人就重試，最多 5 次；沒人開著就不叫', async () => {
  const f = fakeState(1, 0);
  const room = new EventRoom(f.state as unknown as DurableObjectState);
  await notify(room, 1);
  for (let i = 0; i < 4; i++) {
    await room.alarm();
    assert.ok(f.alarm! > Date.now(), `retry ${i + 1}`);
  }
  const last = f.alarm;
  await room.alarm();
  assert.equal(f.alarm, last, 'gives up after 5 tries');

  const empty = fakeState(0);
  const r2 = new EventRoom(empty.state as unknown as DurableObjectState);
  await notify(r2, 1);
  await r2.alarm();
  assert.equal(empty.alarm, 1, 'no retry when nobody is watching');
});