import type { LogItem } from '../types';
import { fmtTime } from './format';

export const ACTION_LABELS: Record<string, string> = {
  draw: '抽獎',
  'event.create': '建立活動',
  'event.migrate': '舊資料轉換',
  'event.update': '修改活動資訊',
  'event.close': '手動關閉活動',
  'event.reopen': '重新開放活動',
  'event.setRoles': '設定參加身分組',
  'eventAdmin.save': '設定活動管理員',
  'defaultAdmin.save': '設定預設管理員',
  'prize.create': '新增獎品',
  'prize.update': '修改獎品',
  'prize.delete': '刪除獎品',
  'draw.delete': '刪除抽獎紀錄',
  'draw.redo': '重抽結果',
  'prize.reorder': '調整獎品順序',
  'draws.reset': '全部重來',
  'draws.reset.item': '全部重來（單筆）',
  'session.revoke': '撤銷登入憑證',
  'session.revokeUser': '撤銷某人的全部登入',
  'sessionAdmin.save': '設定登入管理員',
};

/** 系統設定 Log 篩選用的分類 */
export const LOG_GROUPS: { key: string; label: string; actions: string[] }[] = [
  { key: 'draw', label: '抽獎', actions: ['draw'] },
  { key: 'event', label: '活動設定', actions: ['event.create', 'event.migrate', 'event.update', 'event.close', 'event.reopen'] },
  { key: 'prize', label: '獎品', actions: ['prize.create', 'prize.update', 'prize.delete', 'prize.reorder'] },
  { key: 'draws', label: '抽獎紀錄變更', actions: ['draw.delete', 'draw.redo', 'draws.reset', 'draws.reset.item'] },
  { key: 'perm', label: '權限', actions: ['event.setRoles', 'eventAdmin.save', 'defaultAdmin.save', 'sessionAdmin.save'] },
  { key: 'session', label: '登入憑證', actions: ['session.revoke', 'session.revokeUser'] },
];

export function actionLabel(a: string): string {
  return ACTION_LABELS[a] || a;
}

type Perm = { canPrize?: boolean; canAccess?: boolean } | null | undefined;
function permText(x: Perm): string {
  if (!x || (!x.canPrize && !x.canAccess)) return '無';
  return [x.canPrize ? '獎項' : '', x.canAccess ? '權限' : ''].filter(Boolean).join('＋');
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** 把 log detail 轉成一句白話摘要 */
export function summarizeLog(l: LogItem): string {
  let d: any;
  try {
    d = JSON.parse(l.detail || '{}');
  } catch {
    return '';
  }
  const p = (x: any) => (x ? `${x.tier || ''} ${x.name || x.prizeName || ''}`.trim() : '');
  const who = () => d.targetName || d.target || '';
  const drawText = (x: any) => (x ? `${x.name} 抽到的 ${x.tier} ${x.prizeName}` : '');
  switch (l.action) {
    case 'draw':
      return `抽到 ${d.tier || ''} ${d.prizeName || ''}`;
    case 'event.create':
      return `「${d.name || ''}」${fmtTime(d.startAt)} ～ ${fmtTime(d.endAt)}`;
    case 'event.migrate':
      return `獎品 ${d.prizes} 項、抽獎紀錄 ${d.draws} 筆、管理員 ${d.admins} 位`;
    case 'event.update': {
      const parts: string[] = [];
      const a = d.before || {};
      const b = d.after || {};
      if (a.name !== b.name) parts.push(`名稱「${a.name}」→「${b.name}」`);
      if (fmtTime(a.startAt) !== fmtTime(b.startAt)) parts.push(`開始 ${fmtTime(a.startAt)} → ${fmtTime(b.startAt)}`);
      if (fmtTime(a.endAt) !== fmtTime(b.endAt)) parts.push(`結束 ${fmtTime(a.endAt)} → ${fmtTime(b.endAt)}`);
      if (a.description !== b.description) parts.push('說明已修改');
      if (a.coverUrl !== b.coverUrl) parts.push('封面已修改');
      return parts.join('、');
    }
    case 'event.setRoles': {
      const lbl = (arr: any[]) => (arr || []).map((r) => r.label).join('、') || '不限身分組';
      return d.before ? `${lbl(d.before)} → ${lbl(d.after)}` : lbl(d.after);
    }
    case 'eventAdmin.save':
    case 'defaultAdmin.save':
      return `${who()}：${d.before ? permText(d.before) : '新增'} → ${permText(d.after)}`;
    case 'sessionAdmin.save':
      return who() + (d.enabled ? ' 設為登入管理員' : ' 移除登入管理員');
    case 'session.revoke':
    case 'session.revokeUser': {
      const list: any[] = d.sessions || [];
      const names = list.map((s) => s.name).filter((n, i, arr) => arr.indexOf(n) === i);
      return `${d.targetName || names.join('、')}，共 ${list.length} 個登入`;
    }
    case 'prize.create':
      return `${p(d)} ×${d.remaining}`;
    case 'prize.update': {
      let s = p(d.before);
      if (d.before && d.after && d.before.remaining !== d.after.remaining) s += `，數量 ${d.before.remaining} → ${d.after.remaining}`;
      if (d.before && d.after && (d.before.tier !== d.after.tier || d.before.name !== d.after.name)) s += `，改名為 ${p(d.after)}`;
      return s;
    }
    case 'prize.delete':
      return `${p(d)}（剩 ${d.remaining}）`;
    case 'draw.delete':
      return (
        drawText(d.draw) +
        (d.restocked ? '（獎品放回）' : '') +
        (d.times ? `，第 ${d.times} 次刪除` : '') +
        (d.reason ? `。原因：${d.reason}` : '')
      );
    case 'draw.redo':
      return `第 ${d.times} 次重抽，${d.name} 抽到 ${d.tier} ${d.prizeName}`;
    case 'prize.reorder':
      return (d.after || []).join(' → ');
    case 'draws.reset':
      return `${d.count} 筆${d.restock ? '，獎品全部放回' : ''}`;
    case 'draws.reset.item':
      return drawText(d.draw) + (d.restock ? '（獎品放回）' : '');
    default:
      return '';
  }
}

export function prettyJson(s: string): string {
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
}
