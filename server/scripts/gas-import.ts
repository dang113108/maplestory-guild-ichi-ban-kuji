/*
 * 把 GAS 版（Google 試算表）的活動轉成 D1 的 SQL，給 `wrangler d1 execute --file` 用。
 * 只產生 SQL 檔，不連任何資料庫；產生的檔案含使用者 ID，放在 .migrate/（不進 git）。
 *
 * 用法：
 *   node scripts/gas-import.ts --xlsx .migrate/kuji.xlsx --seed seed-penguin.sql --space penguin \
 *     --event <活動 ID> [--event <另一個>] --roles guild --guild-tag cat --out .migrate/import.sql
 *
 *   --seed / --space：從種子 SQL 讀目標空間的 id 與公會身分組（--roles guild 用）
 *   --roles guild：活動限定改成目標空間設定的全部公會身分組；--roles keep：保留原本的（ID 要存在目標伺服器）
 *   --guild-tag：舊抽獎紀錄的公會標示（例如 cat）
 *   --tz：試算表時區與 UTC 差幾小時（預設 8；會用操作紀錄自動核對）
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { readXlsx, type SheetRows } from './xlsx.ts';
import { PUBLIC_LOG_ACTIONS } from '../src/log.ts';

const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf('--' + k);
  return i >= 0 ? args[i + 1] : undefined;
};
const opts = (k: string) => args.flatMap((a: string, i: number) => (a === '--' + k ? [args[i + 1]] : []));
const die = (msg: string): never => {
  console.error('✖ ' + msg);
  process.exit(1);
  throw new Error(msg);
};

const xlsxPath = opt('xlsx') || die('缺少 --xlsx');
const seedPath = opt('seed') || die('缺少 --seed');
const spaceCode = opt('space') || die('缺少 --space');
const eventIds = opts('event');
if (!eventIds.length) die('缺少 --event');
const rolesMode = opt('roles') || 'guild';
const guildTag = opt('guild-tag') || '';
const outPath = opt('out') || die('缺少 --out');
let tz = Number(opt('tz') ?? 8);

/* ---------- 目標空間 ---------- */
const seed = readFileSync(seedPath, 'utf8');
const spaceRow = [...seed.matchAll(/VALUES\s*\('([^']+)',\s*'([^']+)',[\s\S]*?'(\{[\s\S]*?\})'\)/g)].find((m) => m[2] === spaceCode) || die(`種子檔裡找不到空間 ${spaceCode}`);
const spaceId = spaceRow[1];
const spaceConfig = JSON.parse(spaceRow[3].replace(/''/g, "'")) as { guildTags?: { roleId: string; label: string; key: string }[] };
const guildRoles = (spaceConfig.guildTags || []).map((g) => ({ id: g.roleId, label: g.label }));
if (guildTag && !(spaceConfig.guildTags || []).some((g) => g.key === guildTag)) die(`空間 ${spaceCode} 沒有公會代號 ${guildTag}`);

/* ---------- 讀試算表 ---------- */
// 欄位定義以 GAS 的 backend/core/Constants.js 為準（照位置讀，和 GAS 一樣）
const constants = readFileSync(new URL('../../backend/core/Constants.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'utf8');
const gasHeaders = Object.fromEntries(
  [...constants.matchAll(/name:\s*'([^']+)',\s*headers:\s*\[([^\]]*)\]/g)].map((m) => [m[1], [...m[2].matchAll(/'([^']+)'/g)].map((x) => x[1])]),
);
const book = readXlsx(xlsxPath, gasHeaders);
const sheet = (name: string): SheetRows => book[name] || die(`試算表裡沒有工作表 ${name}`);
const events = sheet('Events');
const admins = sheet('EventAdmins');
const prizes = sheet('Prizes');
const draws = sheet('Draws');
const logs = sheet('AuditLog');

const S = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const B = (v: unknown) => (v === true || /^(true|1)$/i.test(S(v)) ? 1 : 0);
const N = (v: unknown, d = 0) => (S(v) === '' || !Number.isFinite(Number(v)) ? d : Math.floor(Number(v)));
/** 試算表日期（Excel 序號，試算表時區）→ UTC 毫秒 */
const T = (v: unknown, required = true): number | null => {
  if (typeof v === 'number') return Math.round((v - 25569) * 86400000 - tz * 3600000);
  const s = S(v);
  if (!s) return required ? die('缺少必填的時間') : null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : die(`看不懂的時間：${s}`);
};
const json = (v: unknown, fallback: string) => {
  const s = S(v).trim();
  if (!s) return fallback;
  try {
    return JSON.stringify(JSON.parse(s));
  } catch {
    return die(`不是合法的 JSON：${s.slice(0, 80)}`);
  }
};
const q = (v: string | number | null) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`);

/* ---------- 時區核對：活動建立紀錄裡的 ISO 時間 vs 試算表的日期 ---------- */
for (const l of logs) {
  if (S(l.action) !== 'event.create') continue;
  const ev = events.find((e) => S(e.id) === S(l.eventId));
  let d: { startAt?: string } = {};
  try {
    d = JSON.parse(S(l.detail));
  } catch {
    continue;
  }
  if (!ev || !d.startAt || typeof ev.startAt !== 'number') continue;
  const diffH = (T(ev.startAt)! - Date.parse(d.startAt)) / 3600000;
  if (Math.abs(diffH) > 0.01) {
    // 建立後可能改過時間：只在剛好差整數小時時修正
    if (Number.isInteger(Math.round(diffH * 100) / 100)) {
      console.warn(`⚠ 時區看起來不是 UTC+${tz}，自動改成 UTC+${tz + diffH}`);
      tz += diffH;
    }
  }
  break;
}

/* ---------- 產生 SQL ---------- */
const out: string[] = [`-- GAS → D1 搬遷（空間 ${spaceCode}），產生時間 ${new Date().toISOString()}`];
const summary: string[] = [];
const hosts = new Set<string>();
const noteImg = (u: string) => {
  try {
    if (u) hosts.add(new URL(u).host);
  } catch {
    hosts.add('(看不懂的網址) ' + u.slice(0, 40));
  }
};

for (const eventId of eventIds) {
  const ev = events.find((e) => S(e.id) === eventId) || die(`找不到活動 ${eventId}`);
  const oldRoles = JSON.parse(json(ev.allowedRoles, '[]')) as { id: string; label: string }[];
  const roles = rolesMode === 'guild' ? guildRoles : oldRoles;
  if (rolesMode === 'guild' && !roles.length) die('目標空間沒有設定公會身分組');
  const startAt = T(ev.startAt)!;
  const endAt = T(ev.endAt)!;
  noteImg(S(ev.coverUrl));
  const theme = json(ev.theme, '{}');
  for (const u of Object.values(JSON.parse(theme) as Record<string, unknown>)) if (typeof u === 'string' && /^https?:/.test(u)) noteImg(u);

  out.push(
    `\n-- 活動：${S(ev.name).replace(/\n/g, ' ')}`,
    `INSERT INTO events (id, space_id, seq, name, description, cover_url, start_at, end_at, closed, allowed_roles, show_to_all, draws_per_user, extra_draws, theme, created_by, created_at, version) VALUES (` +
      [q(eventId), q(spaceId), `(SELECT COALESCE(MAX(seq), 0) + 1 FROM events WHERE space_id = ${q(spaceId)})`, q(S(ev.name)), q(S(ev.description)), q(S(ev.coverUrl)), startAt, endAt, B(ev.closed),
        q(JSON.stringify(roles)), B(ev.showToAll), Math.max(1, N(ev.drawsPerUser, 1)), q(json(ev.extraDraws, '{}')), q(theme), q(S(ev.createdBy)), T(ev.createdAt) ?? startAt, 1].join(', ') +
      ');',
  );

  const evAdmins = admins.filter((a) => S(a.eventId) === eventId);
  for (const a of evAdmins) {
    out.push(
      `INSERT INTO event_admins (event_id, discord_id, name, can_prize, can_access, added_by, added_at) VALUES (${[q(eventId), q(S(a.discordId)), q(S(a.name)), B(a.canPrize), B(a.canAccess), q(S(a.addedBy)), T(a.addedAt) ?? startAt].join(', ')});`,
    );
  }

  const evPrizes = prizes.filter((p) => S(p.eventId) === eventId);
  evPrizes.forEach((p, i) => {
    const variants = json(p.variants, '[]');
    noteImg(S(p.imageUrl));
    for (const v of JSON.parse(variants) as { imageUrl?: string; teaserUrl?: string }[]) {
      noteImg(S(v.imageUrl));
      noteImg(S(v.teaserUrl));
    }
    out.push(
      `INSERT INTO prizes (id, event_id, sort, tier, name, remaining, image_url, variants, sp, hidden, teaser, choose, per_draw, is_distinct) VALUES (` +
        [q(S(p.id)), q(eventId), i, q(S(p.tier)), q(S(p.name)), Math.max(0, N(p.remaining)), q(S(p.imageUrl)), q(variants), B(p.sp), B(p.hidden), B(p.teaser), B(p.choose), Math.max(1, N(p.perDraw, 1)), B(p.distinct)].join(', ') +
        ');',
    );
  });

  const evDraws = draws.filter((d) => S(d.eventId) === eventId);
  for (const d of evDraws) {
    const time = T(d.time)!;
    out.push(
      `INSERT INTO draws (id, space_id, event_id, time, discord_id, name, prize_id, tier, prize_name, req_id, guild_tag, message, message_at, variant_id, variant_img, revealed_at, redo_times) VALUES (` +
        [q(S(d.id)), q(spaceId), q(eventId), time, q(S(d.discordId)), q(S(d.name)), q(S(d.prizeId)), q(S(d.tier)), q(S(d.prizeName)), q(S(d.reqId) || 'gas-' + S(d.id)), q(guildTag), q(S(d.message)), T(d.messageAt, false), q(S(d.variantId)), q(S(d.variantImg)), time, 0].join(', ') +
        ');',
    );
  }

  const evLogs = logs.filter((l) => S(l.eventId) === eventId);
  for (const l of evLogs) {
    const action = S(l.action);
    out.push(
      `INSERT INTO audit_log (space_id, time, actor_id, actor_name, event_id, action, detail, public) VALUES (${[q(spaceId), T(l.time)!, q(S(l.actorId)), q(S(l.actorName)), q(eventId), q(action), q(S(l.detail) || '{}'), PUBLIC_LOG_ACTIONS.includes(action) ? 1 : 0].join(', ')});`,
    );
  }
  // 搬遷本身也記一筆（不公開）
  out.push(
    `INSERT INTO audit_log (space_id, time, actor_id, actor_name, event_id, action, detail, public) VALUES (${[q(spaceId), Date.now(), q('0'), q('系統（搬遷）'), q(eventId), q('event.migrate'), q(JSON.stringify({ from: 'gas', rolesBefore: oldRoles, rolesAfter: roles, guildTag, prizes: evPrizes.length, draws: evDraws.length, admins: evAdmins.length })), 0].join(', ')});`,
  );

  const fmt = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
  summary.push(
    `活動「${S(ev.name)}」`,
    `  時間（台北）：${fmt(startAt)} ～ ${fmt(endAt)}，${B(ev.closed) ? '手動關閉中' : '依時間開放'}`,
    `  建立者：${S(ev.createdBy)}；管理員 ${evAdmins.length} 位：${evAdmins.map((a) => S(a.name) || S(a.discordId)).join('、') || '（無）'}`,
    `  身分組：${oldRoles.map((r) => `${r.label}(${r.id})`).join('、') || '（未設定）'} → ${roles.map((r) => `${r.label}(${r.id})`).join('、')}`,
    `  獎品 ${evPrizes.length} 項（共 ${evPrizes.reduce((s, p) => s + N(p.remaining), 0)} 張剩餘）、抽獎紀錄 ${evDraws.length} 筆、操作紀錄 ${evLogs.length} 筆`,
  );
}

writeFileSync(outPath, out.join('\n') + '\n', 'utf8');
console.log(summary.join('\n'));
console.log(`圖片網域：${[...hosts].join('、') || '（無）'}`);
console.log(`時區：UTC+${tz}`);
console.log(`✔ 已寫入 ${outPath}（${out.length} 行）`);
