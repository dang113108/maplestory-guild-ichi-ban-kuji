import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { AdminData } from '../types';
import { useUI } from '../ui/AppUI';
import { AsyncButton } from '../ui/controls';
import { fmtTime } from '../lib/format';

const DURATIONS = [
  { minutes: 30, label: '30 分鐘' },
  { minutes: 60, label: '1 小時' },
  { minutes: 120, label: '2 小時' },
];
/** 視窗打開後要等一下才能按確定，避免連點誤觸 */
const ARM_MS = 1500;

function left(until: string, now: number) {
  const s = Math.max(0, Math.floor((Date.parse(until) - now) / 1000));
  const m = Math.floor(s / 60);
  return m >= 1 ? `${m} 分 ${String(s % 60).padStart(2, '0')} 秒` : `${s} 秒`;
}

/**
 * 後台頂端的橫幅：
 * - 唯讀檢視（擁有者但不是這個活動的管理員）→ 說明＋「臨時管理員」按鈕
 * - 臨時管理員中 → 倒數＋「結束臨時管理員」
 * 只有擁有者會看到按鈕；伺服器也只讓擁有者開。
 */
export function OwnerBanner({ data, call, reload }: { data: AdminData; call: (action: string, payload: Record<string, unknown>, okMsg?: string) => Promise<AdminData>; reload: () => void }) {
  const { ask } = useUI();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const until = data.perms.tempUntil || null;

  // 倒數；到期時重新讀取，畫面自動切回唯讀。
  // 這台電腦的時鐘比伺服器快時，第一次重新讀取可能還沒到期 → 之後每 5 秒再讀一次，直到伺服器說到期
  useEffect(() => {
    if (!until) return;
    let last = 0;
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n >= Date.parse(until) && n - last >= 5000) {
        last = n;
        reload();
      }
    }, 1000);
    return () => clearInterval(t);
  }, [until, reload]);

  if (!data.perms.owner) return null;

  if (until) {
    return (
      <div className="ro-banner is-temp" role="status">
        <span className="ro-banner__tag">臨時管理員</span>
        <span className="ro-banner__text">
          你現在可以修改這個活動，<b>剩 {left(until, now)}</b>（{fmtTime(until)} 自動失效）。開啟與結束都會公開記錄。
        </span>
        <AsyncButton
          small
          onClick={async () => {
            const ok = await ask('結束臨時管理員？結束後回到唯讀檢視，這會公開記錄。', [{ label: '結束臨時管理員', value: true, tone: 'danger' }]);
            if (ok) await call('owner.tempAdmin', { enable: false }, '已結束臨時管理員');
          }}
        >
          結束臨時管理員
        </AsyncButton>
      </div>
    );
  }

  if (!data.perms.readOnly) return null;

  return (
    <>
      <div className="ro-banner" role="status">
        <span className="ro-banner__tag">唯讀檢視</span>
        <span className="ro-banner__text">你不是這個活動的管理員：所有內容都看得到，但不能修改。</span>
        <button className="btn btn--small" onClick={() => setOpen(true)}>
          臨時管理員…
        </button>
      </div>
      <AnimatePresence>{open && <TempAdminDialog eventName={data.event.name} onClose={() => setOpen(false)} onConfirm={(minutes) => call('owner.tempAdmin', { enable: true, minutes }, '已開啟臨時管理員')} />}</AnimatePresence>
    </>
  );
}

/** 開臨時管理員的確認視窗：選時間＋勾選了解公開記錄，等一下才能按確定 */
function TempAdminDialog({ eventName, onClose, onConfirm }: { eventName: string; onClose: () => void; onConfirm: (minutes: number) => Promise<unknown> }) {
  const [minutes, setMinutes] = useState(30);
  const [ack, setAck] = useState(false);
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setArmed(true), ARM_MS);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      removeEventListener('keydown', onKey);
    };
  }, [onClose, busy]);

  const go = async () => {
    setBusy(true);
    try {
      await onConfirm(minutes);
      onClose();
    } catch {
      setBusy(false); // 錯誤訊息由 call 顯示
    }
  };

  return (
    <motion.div className="modal" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => !busy && onClose()}>
      <motion.div
        className="modal__sheet paper temp-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="temp-dialog-title"
        initial={{ y: 24, rotate: -1.5, opacity: 0 }}
        animate={{ y: 0, rotate: 0, opacity: 1 }}
        exit={{ y: 12, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 420, damping: 30 }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="temp-dialog-title" className="temp-dialog__title">開啟臨時管理員</h2>
        <p className="modal__msg">
          在「{eventName}」暫時擁有<b>完整管理權限</b>（獎品、資格、管理員都能改）。時間到自動回到唯讀，也可以提早結束。
        </p>
        <fieldset className="temp-dialog__dur" disabled={busy}>
          <legend>時間</legend>
          {DURATIONS.map((d) => (
            <label key={d.minutes} className={minutes === d.minutes ? 'is-on' : ''}>
              <input type="radio" name="temp-min" checked={minutes === d.minutes} onChange={() => setMinutes(d.minutes)} />
              {d.label}
            </label>
          ))}
        </fieldset>
        <label className="temp-dialog__ack">
          <input type="checkbox" checked={ack} disabled={busy} onChange={(e) => setAck(e.target.checked)} />
          <span>
            我了解：開啟與結束都會寫進<b>公開紀錄</b>，參加活動的人都看得到。
          </span>
        </label>
        <div className="modal__actions">
          <button className="btn btn--danger" disabled={!ack || !armed || busy} onClick={go}>
            {busy ? '開啟中…' : armed ? '開啟臨時管理員' : '請稍候…'}
          </button>
          <button className="btn btn--ghost" onClick={onClose} disabled={busy} autoFocus>
            取消
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
