import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, fails, ok } from './assert.ts';
import { ALICE, BOB, MIN, OWNER, P_HOST, openEvent, standardWorld } from './world.ts';
import { activeDefaults, GIFT_DEFAULT_LINES, GIFT_MAX_LINES, GIFT_MAX_SHOWN, cleanGiftLine, giftLineError, giftShownUnits, parseGiftMsgs, pickGiftLine } from '../src/giftMsg.ts';

const here = dirname(fileURLToPath(import.meta.url));
const B = '\\' + 'u';
const ch = (hex: string) => String.fromCodePoint(parseInt(hex, 16));

test('祝賀訊息：前後端共用同一份規則', () => {
  const a = readFileSync(join(here, '..', 'src', 'giftMsg.ts'), 'utf8');
  const b = readFileSync(join(here, '..', '..', 'frontend', 'src', 'lib', 'giftMsg.ts'), 'utf8');
  assert.equal(b, a, 'frontend/src/lib/giftMsg.ts 要跟 server/src/giftMsg.ts 一模一樣');
  assert.ok(!a.includes(ch('2028')) && !a.includes(ch('200b')), '原始碼裡不能有看不見的字元（要寫成 ' + B + 'xxxx）');
});

test('祝賀訊息：預設訊息都符合規則，字數上限不會擋掉預設訊息', () => {
  for (const l of GIFT_DEFAULT_LINES) assert.equal(giftLineError(l), '', l);
  assert.ok(Math.max(...GIFT_DEFAULT_LINES.map(giftShownUnits)) <= GIFT_MAX_SHOWN);
});

test('祝賀訊息：整理與檢查', () => {
  // 換行、零寬字元、改文字方向的字元都拿掉；{{ 發放人 }} 統一寫法
  const dirty = `  {{ 發放人 }}\n送你${ch('200b')}${ch('202e')} {{加幾抽}}${ch('feff')} 抽  `;
  assert.equal(cleanGiftLine(dirty), '{{發放人}} 送你 {{加幾抽}} 抽');
  assert.equal(cleanGiftLine(null), '');
  // Tag 字元、變體選擇器、私用區、單獨 surrogate、看起來是空白的字 → 拿掉；emoji 樣式 FE0F 保留
  const sneaky = ['e0041', 'e0100', 'fe00', 'e000', 'd800', '3164', '2800', '115f'].map(ch).join('');
  assert.equal(cleanGiftLine(`好${sneaky}運`), '好運');
  assert.equal(cleanGiftLine(`❤${ch('fe0f')}`), `❤${ch('fe0f')}`);
  // 疊字：最多留 4 個組合符號；緬甸文（一個字 4 個組合符號）不受影響
  assert.equal([...cleanGiftLine('a' + ch('301').repeat(25))].length, 5);
  const myanmar = ['1019', '103c', '102d', '102f', '1037'].map(ch).join('');
  assert.equal(cleanGiftLine(myanmar), myanmar.normalize('NFC'));
  // 家庭 emoji（用 ZWJ 接起來）保留
  const family = ['1f468', '200d', '1f469', '200d', '1f467'].map(ch).join('');
  assert.equal(cleanGiftLine(family), family);
  // 太長的輸入先照字切（不會切出半個 emoji）
  assert.ok(!/[\ud800-\udfff]/.test(cleanGiftLine('😀'.repeat(600)).replace(/[\ud800-\udbff][\udc00-\udfff]/g, '')));
  assert.match(giftLineError('{{你的ID}} 加油'), /沒有「\{\{你的ID\}\}」/);
  assert.match(giftLineError('送你 {加幾抽} 抽'), /大括號要成對/);
  assert.match(giftLineError('{{發放人}} 送你 }} 抽'), /大括號要成對/);
  assert.match(giftLineError('長'.repeat(61)), /太長了/);
  // 名字最長時放不下
  assert.match(giftLineError('{{發放人}}{{抽獎人}}{{發放人}}{{抽獎人}}'), /放不下/);
  // HTML、SQL 字樣照字面保留（只當純文字顯示、寫入用參數綁定）
  assert.equal(giftLineError(`<b>x</b>'; DROP TABLE events;--`), '');
});

test('祝賀訊息：挑句子（自訂比較常出現；可以只關掉部分預設；沒有最大獎時跳過提到最大獎的句子）', () => {
  const msgs = { off: [], lines: ['A {{加幾抽}}', 'B {{最大獎}}'] };
  // rand < 0.7 → 自訂
  assert.equal(pickGiftLine(msgs, true, () => 0.1), 'A {{加幾抽}}');
  assert.ok(GIFT_DEFAULT_LINES.includes(pickGiftLine(msgs, true, () => 0.9)));
  // 沒有最大獎：自訂只剩 A
  const seq = [0.1, 0.99];
  assert.equal(pickGiftLine(msgs, false, () => seq.shift()!), 'A {{加幾抽}}');
  // 預設全關：一定是自訂
  for (const r of [0.01, 0.5, 0.99]) assert.ok(msgs.lines.includes(pickGiftLine({ off: [...GIFT_DEFAULT_LINES], lines: msgs.lines }, true, () => r)));
  // 只留一句預設、沒有自訂：一定是那句
  const keep = GIFT_DEFAULT_LINES[5];
  const only = { off: GIFT_DEFAULT_LINES.filter((l) => l !== keep), lines: [] };
  for (const r of [0.01, 0.5, 0.99]) assert.equal(pickGiftLine(only, true, () => r), keep);
  assert.deepEqual(activeDefaults(only), [keep]);
  // 自訂全部提到最大獎、又沒有最大獎、預設全關：退回全部預設（不會空白）
  const l = pickGiftLine({ off: [...GIFT_DEFAULT_LINES], lines: ['{{最大獎}} 等你'] }, false, () => 0.5);
  assert.ok(GIFT_DEFAULT_LINES.includes(l) && !l.includes('{{最大獎}}'));
  // 壞掉的設定、全關又沒自訂、不認得的預設句 = 全部預設
  assert.deepEqual(parseGiftMsgs('not json'), { off: [], lines: [] });
  assert.deepEqual(parseGiftMsgs(JSON.stringify({ off: GIFT_DEFAULT_LINES, lines: [] })), { off: [], lines: [] });
  assert.deepEqual(parseGiftMsgs(JSON.stringify({ off: ['不是預設的句子', keep], lines: [] })), { off: [keep], lines: [] });
  // 讀回時也整理、去重、丟掉不合規的句子
  assert.deepEqual(parseGiftMsgs(JSON.stringify({ off: [], lines: ['{{ 發放人 }} 好', '{{發放人}} 好', '{{亂寫}}', 3] })), { off: [], lines: ['{{發放人}} 好'] });
});

test('祝賀訊息：管理員設定、權限、紀錄、送到拿到加抽的人', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', 'A賞', 5], ['C', 'C賞', 50]]);
  const set = (who: string, off: unknown, lines: unknown) => w.as(P_HOST, who, 'event.setGiftMsgs', { eventId: ev, off, lines });

  await t.test('一般成員不能改', async () => {
    fails(await set(BOB, [], ['{{發放人}} 加油']), 'FORBIDDEN');
  });

  await t.test('格式不對、不認得的變數、全部關掉都擋下，並說是第幾句', async () => {
    fails(await set(OWNER, [], 'x'), 'BAD_REQUEST');
    fails(await set(OWNER, 'x', []), 'BAD_REQUEST', /預設訊息的選擇/);
    fails(await set(OWNER, ['亂寫的預設句'], []), 'BAD_REQUEST', /預設訊息的選擇/);
    fails(await set(OWNER, [], ['好', 3]), 'BAD_REQUEST', /第 2 句/);
    fails(await set(OWNER, [], ['好', '{{你的ID}}']), 'BAD_REQUEST', /第 2 句沒有/);
    fails(await set(OWNER, GIFT_DEFAULT_LINES, ['', '  ']), 'BAD_REQUEST', /至少要留一句/);
    fails(await set(OWNER, [], Array.from({ length: GIFT_MAX_LINES + 1 }, (_, i) => `第${i}句 {{加幾抽}}`)), 'BAD_REQUEST', /最多 10 句/);
  });

  await t.test('存起來：整理過、去掉重複與空白句；後台看得到；只記在後台紀錄', async () => {
    // 只關掉第 1、3 句預設（順序照預設清單，重複的只算一次）
    const off = [GIFT_DEFAULT_LINES[2], GIFT_DEFAULT_LINES[0], GIFT_DEFAULT_LINES[2]];
    const r = ok(await set(OWNER, off, [' {{ 發放人 }} 請 {{抽獎人}} 再抽 {{加幾抽}} 次', '', '{{發放人}} 請 {{抽獎人}} 再抽 {{加幾抽}} 次']));
    assert.deepEqual(r.giftMsgs, { off: [GIFT_DEFAULT_LINES[0], GIFT_DEFAULT_LINES[2]], lines: ['{{發放人}} 請 {{抽獎人}} 再抽 {{加幾抽}} 次'] });
    const log = await w.q<{ public: number; detail: string }>("SELECT * FROM audit_log WHERE action = 'event.setGiftMsgs'");
    assert.equal(log.length, 1);
    assert.equal(log[0].public, 0);
    // 沒變就不再記
    ok(await set(OWNER, [GIFT_DEFAULT_LINES[0], GIFT_DEFAULT_LINES[2]], ['{{發放人}} 請 {{抽獎人}} 再抽 {{加幾抽}} 次']));
    assert.equal((await w.q("SELECT * FROM audit_log WHERE action = 'event.setGiftMsgs'")).length, 1);
  });

  await t.test('拿到加抽的人：bonusGift 帶設定；全部用預設時不帶', async () => {
    ok(await w.as(P_HOST, OWNER, 'draws.bonus', { eventId: ev, n: 2, prizeIds: [], delayMin: 0 }));
    w.advance(1 * MIN);
    const g = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
    assert.deepEqual(g.bonusGift.msgs, { off: [GIFT_DEFAULT_LINES[0], GIFT_DEFAULT_LINES[2]], lines: ['{{發放人}} 請 {{抽獎人}} 再抽 {{加幾抽}} 次'] });
    ok(await set(OWNER, [], []));
    const g2 = ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
    assert.ok(g2.bonusGift && !('msgs' in g2.bonusGift));
  });
});
