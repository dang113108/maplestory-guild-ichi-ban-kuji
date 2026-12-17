import type { LogItem } from '../types';
import { fmtTime } from './format';

export const ACTION_LABELS: Record<string, string> = {
  draw: '抽獎',
  'event.create': '建立活動',
  'event.migrate': '舊資料轉換',
  'event.migrate.fix': '搬遷補正',
  'event.update': '修改活動資訊',
  'event.close': '手動關閉活動',
  'event.reopen': '重新開放活動',
  'event.openNow': '立即開放活動',
  'event.setRoles': '設定參加身分組',
  'eventAdmin.save': '設定活動管理員',
  'defaultAdmin.save': '設定預設管理員',
  'eventAdmin.temp': '擁有者開啟臨時管理員',
  'eventAdmin.tempEnd': '擁有者結束臨時管理員',
  'prize.create': '新增獎品',
  'prize.update': '修改獎品',
  'draw.choose': '挑選款式',
  'draw.variant': '給款式',
  'prize.delete': '刪除獎品',
  'draw.delete': '刪除抽獎紀錄',
  'draw.redo': '重抽結果',
  'prize.reorder': '調整獎品順序',
  'draws.reset': '全部重來',
  'draws.reset.item': '全部重來（單筆）',
  'session.revoke': '撤銷登入憑證',
  'session.revokeUser': '撤銷某人的全部登入',
  'sessionAdmin.save': '設定登入管理員',
  'roles.forget': '移除記住的身分組',
  'eventCreator.save': '設定活動建立者',
  'createGrant.save': '一次建立權限',
  'event.setDrawsPerUser': '設定每人抽數',
  'draws.grant': '個人加抽',
  'draws.bonus': '預約全體加抽',
  'draws.bonus.private': '預約全體加抽（不預告）',
  'draws.bonusLive': '全體加抽生效',
  'draws.bonusRevoke': '取消全體加抽',
  'draws.bonusRevoke.private': '取消全體加抽（未公開）',
  'draws.bonusHide': '取消預告全體加抽',
  'draw.message': '抽完留言',
  'draw.clearMessage': '刪除留言',
  'draws.claim': '領獎狀態',
  'event.testStart': '開啟測試模式',
  'event.testEnd': '結束測試模式',
  'event.testKeep': '結束測試模式（保留測試抽的籤）',
  'test.reset': '測試：全部重來',
  'test.reset.item': '清掉測試抽的籤（單筆）',
  'test.draw.delete': '測試：刪除抽獎紀錄',
};

/** 系統設定 Log 篩選用的分類 */
export const LOG_GROUPS: { key: string; label: string; actions: string[] }[] = [
  { key: 'draw', label: '抽獎', actions: ['draw', 'draw.variant', 'draw.choose'] },
  { key: 'event', label: '活動設定', actions: ['event.create', 'event.migrate', 'event.migrate.fix', 'event.update', 'event.close', 'event.reopen', 'event.openNow', 'event.testStart', 'event.testEnd', 'event.testKeep'] },
  { key: 'prize', label: '獎品', actions: ['prize.create', 'prize.update', 'prize.delete', 'prize.reorder'] },
  { key: 'draws', label: '抽獎紀錄變更', actions: ['draw.delete', 'draw.redo', 'draws.reset', 'draws.reset.item', 'event.setDrawsPerUser', 'draws.grant', 'draws.bonus', 'draws.bonus.private', 'draws.bonusLive', 'draws.bonusRevoke', 'draws.bonusRevoke.private', 'draws.bonusHide', 'test.reset', 'test.reset.item', 'test.draw.delete', 'draws.claim'] },
  { key: 'message', label: '留言', actions: ['draw.message', 'draw.clearMessage'] },
  { key: 'perm', label: '權限', actions: ['event.setRoles', 'eventAdmin.save', 'eventAdmin.temp', 'eventAdmin.tempEnd', 'defaultAdmin.save', 'sessionAdmin.save', 'roles.forget', 'eventCreator.save', 'createGrant.save'] },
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
export function summarizeLog(l: LogItem & { redo?: LogItem | null }): string {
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
      return `抽到 ${d.tier || ''} ${d.prizeName || ''}${d.quota > 1 ? `（第 ${d.nth}/${d.quota} 抽）` : ''}`;
    case 'event.setDrawsPerUser':
      return `每人 ${d.before} 抽 → ${d.after} 抽`;
    case 'draw.message':
      return `${p(d)}：「${d.message || ''}」`;
    case 'draws.claim': {
      const label: Record<string, string> = { '': '還沒領', sent: '已寄出', done: '已領' };
      const list = (d.draws || []) as { name?: string; tier?: string; prizeName?: string }[];
      const names = list.slice(0, 5).map((x) => `${x.name || ''}（${`${x.tier || ''} ${x.prizeName || ''}`.trim()}）`).join('、');
      return `${list.length} 張標成「${label[d.state] ?? d.state}」：${names}${list.length > 5 ? ` 等 ${list.length} 張` : ''}`;
    }
    case 'draw.clearMessage':
      return `刪除 ${d.name || ''} 的留言（${p(d)}）：「${d.message || ''}」`;
    case 'draws.grant': {
      const s = (n: number) => (n > 0 ? `+${n}` : n < 0 ? String(n) : '不加抽');
      return `給 ${who()} ${s(d.before)} → ${s(d.after)}`;
    }
    case 'draws.bonusHide':
      return `${fmtTime(d.at)} 起每人 +${d.n} 改成不預告（加抽照常）`;
    case 'draws.bonus':
    case 'draws.bonus.private':
      return `${fmtTime(d.at)} 起每人 +${d.n}${d.tiers?.length ? `，之前抽中 ${d.tiers.join('、')} 的除外` : ''}`;
    case 'draws.bonusLive':
      return `每人 +${d.n}${d.tiers?.length ? `，${fmtTime(d.at)} 前抽中 ${d.tiers.join('、')} 的除外` : ''}`;
    case 'draws.bonusRevoke':
    case 'draws.bonusRevoke.private':
      return `${d.live ? '撤回' : '取消預約'} ${fmtTime(d.at)} 起每人 +${d.n}${d.tiers?.length ? `（排除 ${d.tiers.join('、')}）` : ''}`;
    case 'event.create':
      return `「${d.name || ''}」${fmtTime(d.startAt)} ～ ${fmtTime(d.endAt)}${d.viaGrant ? '（用掉一次建立權限）' : ''}`;
    case 'event.migrate':
      // 從 GAS 版（貓尾草）搬到 Cloudflare 版
      if (d.from === 'gas') {
        const roles = Array.isArray(d.rolesAfter) ? (d.rolesAfter as { label?: string }[]).map((r) => r.label || '').filter(Boolean) : [];
        const parts = ['從貓尾草搬過來'];
        if (d.prizes !== undefined) parts.push(`獎品 ${d.prizes} 項`);
        parts.push(`抽獎紀錄 ${d.draws ?? 0} 筆`);
        if (d.admins !== undefined) parts.push(`管理員 ${d.admins} 位`);
        if (roles.length) parts.push(`參加身分組：${roles.join('、')}`);
        return parts.join('、');
      }
      return `獎品 ${d.prizes} 項、抽獎紀錄 ${d.draws} 筆、管理員 ${d.admins} 位`;
    case 'event.migrate.fix':
      return '補回搬遷時漏掉的獎品設定（款式、不公開款式）';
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
    case 'event.openNow': {
      const a = d.before || {};
      const b = d.after || {};
      return fmtTime(a.startAt) !== fmtTime(b.startAt) ? `開始 ${fmtTime(a.startAt)} → ${fmtTime(b.startAt)}` : '';
    }
    case 'event.setRoles': {
      const lbl = (arr: any[]) => (arr || []).map((r) => r.label).join('、') || '不限身分組';
      return d.before ? `${lbl(d.before)} → ${lbl(d.after)}` : lbl(d.after);
    }
    case 'eventAdmin.save':
    case 'defaultAdmin.save':
      return `${who()}：${d.before ? permText(d.before) : '新增'} → ${permText(d.after)}`;
    case 'eventAdmin.temp':
      return `${d.minutes} 分鐘，到 ${fmtTime(d.until)} 自動失效`;
    case 'eventAdmin.tempEnd':
      return d.early ? '提前結束' : '已結束';
    case 'sessionAdmin.save':
      return who() + (d.enabled ? ' 設為登入管理員' : ' 移除登入管理員');
    case 'eventCreator.save':
      return who() + (d.enabled ? ' 設為活動建立者' : ' 移除活動建立者');
    case 'createGrant.save':
      return who() + (d.enabled ? ' 給一次建立活動的權限' : ' 收回一次建立活動的權限');
    case 'roles.forget':
      return `${d.label || ''}（${d.id || ''}）`;
    case 'session.revoke':
    case 'session.revokeUser': {
      const list: any[] = d.sessions || [];
      const names = list.map((s) => s.name).filter((n, i, arr) => arr.indexOf(n) === i);
      return `${d.targetName || names.join('、')}，共 ${list.length} 個登入`;
    }
    case 'prize.create':
      return `${p(d)} ×${d.remaining}` + (d.variants?.length ? `（${d.variants.length} 款：${variantCounts(d.variants)}）` : '');
    case 'draw.variant':
      return `${d.tier || ''} ${d.prizeName || ''}`;
    case 'draw.choose':
      return `${d.tier || ''} ${d.prizeName || ''}${d.random ? '（沒挑，隨機給）' : ''}`;
    case 'prize.update': {
      let s = p(d.before);
      const vb = variantCounts(d.before?.variants), va = variantCounts(d.after?.variants);
      if (vb !== va) s += `，款式數量 ${vb || '無'} → ${va || '無'}`;
      else if (d.before && d.after && String(d.before.remaining) !== String(d.after.remaining)) s += `，數量 ${d.before.remaining} → ${d.after.remaining}`;
      if (d.before && d.after && !!d.before.sp !== !!d.after.sp) s += d.after.sp ? '，設為 SP 賞' : '，取消 SP 賞';
      if (d.before && d.after && !!d.before.hidden !== !!d.after.hidden) s += d.after.hidden ? '，款式改為抽到前不公開' : '，款式改為公開';
      if (d.before && d.after && !!d.before.choose !== !!d.after.choose) s += d.after.choose ? '，改為自己挑款式' : '，改為隨機給款式';
      if (d.before && d.after && (d.before.perDraw || 1) !== (d.after.perDraw || 1)) s += `，一張籤 ${d.before.perDraw || 1} 個 → ${d.after.perDraw || 1} 個`;
      if (d.before && d.after && !!d.before.distinct !== !!d.after.distinct) s += d.after.distinct ? '，改為每個不同款' : '，改為可以同款';
      if (d.before && d.after && !!d.before.teaser !== !!d.after.teaser) s += d.after.teaser ? '，不公開時顯示問號' : '，不再顯示問號';
      if (d.before && d.after && (d.before.tier !== d.after.tier || d.before.name !== d.after.name)) s += `，改名為 ${p(d.after)}`;
      return s;
    }
    case 'prize.delete':
      return `${p(d)}（剩 ${d.remaining}）`;
    case 'draw.delete': {
      let s = drawText(d.draw) + (d.restocked ? '（獎品放回）' : '') + (d.times ? `，第 ${d.times} 次刪除` : '') + (d.reason ? `。原因：${d.reason}` : '');
      if (l.redo !== undefined && d.times) {
        let r: any = null;
        try {
          r = l.redo ? JSON.parse(l.redo.detail) : null;
        } catch {
          /* 略過 */
        }
        s += r ? ` → 重抽結果：${r.tier} ${r.prizeName}（${fmtTime(l.redo!.time)}）` : ' → 尚未重抽';
      }
      return s;
    }
    case 'draw.redo':
      return `第 ${d.times} 次重抽，${d.name} 抽到 ${d.tier} ${d.prizeName}`;
    case 'prize.reorder':
      return (d.after || []).join(' → ');
    case 'draws.reset':
      return `${d.count} 筆${d.restock ? '，獎品全部放回' : ''}`;
    case 'draws.reset.item':
      return drawText(d.draw) + (d.restock ? '（獎品放回）' : '');
    case 'event.testKeep':
      return `保留 ${d.kept} 張`;
    default:
      return '';
  }
}

/** 款式數量：「3+2+1」 */
function variantCounts(vs: unknown): string {
  return Array.isArray(vs) ? vs.map((v: { remaining?: unknown }) => Number(v?.remaining) || 0).join('+') : '';
}

export function prettyJson(s: string): string {
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
}

export type LogLevel = 'high' | 'mid' | 'low';

/** 依公平性影響程度分級：high = 動到結果或機率（紅）、mid = 一般設定變更（黃）、low = 例行紀錄 */
export function logLevel(l: LogItem): LogLevel {
  switch (l.action) {
    case 'draw.delete':
    case 'draw.redo':
    case 'draws.grant':
    case 'draws.bonus':
    case 'draws.bonus.private':
    case 'draws.bonusLive':
    case 'draws.bonusRevoke':
    case 'draws.bonusRevoke.private':
    case 'event.setDrawsPerUser':
    case 'draws.reset':
    case 'draws.reset.item':
    case 'eventAdmin.temp':
    case 'prize.delete':
    case 'event.setRoles':
      return 'high';
    case 'prize.update': {
      try {
        const d = JSON.parse(l.detail || '{}');
        const a = d.before || {};
        const b = d.after || {};
        return String(a.remaining) !== String(b.remaining) || variantCounts(a.variants) !== variantCounts(b.variants) || (a.perDraw || 1) !== (b.perDraw || 1) || !!a.distinct !== !!b.distinct || a.tier !== b.tier || a.name !== b.name ? 'high' : 'mid';
      } catch {
        return 'high';
      }
    }
    case 'prize.create':
    case 'prize.reorder':
    case 'event.update':
    case 'event.close':
    case 'event.reopen':
    case 'event.openNow':
    case 'eventAdmin.save':
    case 'defaultAdmin.save':
    case 'sessionAdmin.save':
    case 'eventCreator.save':
    case 'createGrant.save':
    case 'session.revoke':
    case 'session.revokeUser':
      return 'mid';
    default:
      return 'low';
  }
}

export const LEVEL_LABEL: Record<LogLevel, string> = { high: '重要', mid: '設定', low: '' };

/**
 * 把「重抽結果」併進對應的「刪除抽獎紀錄」那一行（同活動、同名字、同一次）。
 * 刪除那行會帶 redo：找到就是重抽紀錄，null 代表還沒重抽；對應不到的重抽紀錄（例如在別頁）照常單獨顯示。
 */
export function mergeRedo(items: LogItem[]): (LogItem & { redo?: LogItem | null })[] {
  const parse = (l: LogItem): any => {
    try {
      return JSON.parse(l.detail || '{}');
    } catch {
      return {};
    }
  };
  const used = new Set<LogItem>();
  const out = items.map((l) => {
    if (l.action !== 'draw.delete') return l;
    const d = parse(l);
    if (!d.times || !d.draw) return l;
    const redo = items.find((x) => {
      if (x.action !== 'draw.redo' || used.has(x) || (x.eventId || '') !== (l.eventId || '')) return false;
      const r = parse(x);
      return r.name === d.draw.name && r.times === d.times;
    });
    if (redo) used.add(redo);
    return { ...l, redo: redo || null };
  });
  return out.filter((l) => !used.has(l));
}