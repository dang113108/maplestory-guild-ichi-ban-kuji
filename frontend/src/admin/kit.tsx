import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useUI } from '../ui/AppUI';

/* ------------------------------------------------------------------ */
/* 管理介面共用：側欄版面、草稿（未儲存偵測）、底部儲存列、抽屜             */
/* ------------------------------------------------------------------ */

export interface NavItem {
  key: string;
  label: string;
  href: string;
  group: string;
  note?: ReactNode;
}

/** 左側選單＋右側內容的工作區版面（手機改成上方橫向捲動選單） */
export function Workspace({ title, kicker, actions, nav, active, children }: { title: ReactNode; kicker?: ReactNode; actions?: ReactNode; nav: NavItem[]; active: string; children: ReactNode }) {
  const groups = nav.reduce<string[]>((acc, n) => (acc.includes(n.group) ? acc : [...acc, n.group]), []);
  const { dirty } = useUI();
  return (
    <section className="ws">
      <header className="ws__head">
        <div>
          {kicker && <div className="ws__kicker">{kicker}</div>}
          <h1 className="ws__title">{title}</h1>
        </div>
        {actions && <div className="ws__actions">{actions}</div>}
      </header>
      <div className="ws__body">
        <nav className="ws__nav" aria-label="管理選單">
          {groups.map((g) => (
            <div key={g} className="ws__group">
              <span className="ws__group-label">{g}</span>
              {nav
                .filter((n) => n.group === g)
                .map((n) => (
                  <a key={n.key} href={n.href} className={`ws__link ${n.key === active ? 'is-active' : ''}`} aria-current={n.key === active ? 'page' : undefined}>
                    <span>{n.label}</span>
                    {n.key === active && dirty ? <span className="ws__dot" title="尚未儲存" /> : n.note}
                  </a>
                ))}
            </div>
          ))}
        </nav>
        <div className="ws__main">{children}</div>
      </div>
    </section>
  );
}

/** 區塊標題＋說明 */
export function Panel({ title, desc, aside, children }: { title: ReactNode; desc?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel">
      <header className="panel__head">
        <div>
          <h2 className="panel__title">{title}</h2>
          {desc && <p className="panel__desc">{desc}</p>}
        </div>
        {aside && <div className="panel__aside">{aside}</div>}
      </header>
      {children}
    </section>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 表單草稿：和伺服器資料不同時自動標記「未儲存」，
 * 換頁、切換區塊前會提醒。伺服器資料更新後草稿自動重設。
 */
export function useDraft<T>(server: T, key: string, label: string) {
  const { markDirty, clearDirty, dirtyKeys } = useUI();
  const [draft, setDraft] = useState<T>(server);
  const base = useRef<T>(server);
  const serverJson = JSON.stringify(server);

  useEffect(() => {
    base.current = JSON.parse(serverJson) as T;
    setDraft(JSON.parse(serverJson) as T);
  }, [serverJson]);

  const isDirty = !same(draft, base.current);
  useEffect(() => {
    if (isDirty) markDirty(key, label);
    else clearDirty(key);
  }, [isDirty, key, label, markDirty, clearDirty]);
  // 別的地方確認「捨棄變更」把這塊清掉了：草稿也跟著丟掉
  const marked = useRef(false);
  const listed = dirtyKeys.includes(key);
  useEffect(() => {
    if (listed) marked.current = true;
    else if (marked.current) {
      marked.current = false;
      if (isDirty) setDraft(base.current);
    }
  }, [listed, isDirty]);

  const patch = (p: Partial<T>) => setDraft((d) => ({ ...d, ...p }));
  const reset = () => setDraft(base.current);
  return { draft, setDraft, patch, isDirty, reset };
}

/** 有未儲存變更時從底部浮出的儲存列 */
export function SaveBar({ show, busy, onSave, onDiscard, label = '儲存變更', disabled = false, stackKey }: { show: boolean; busy: boolean; onSave: () => void; onDiscard: () => void; label?: string; disabled?: boolean; /** 同一頁有好幾條儲存列時（各自的 dirty key）往上疊，不會蓋住彼此 */ stackKey?: string }) {
  const { dirtyKeys } = useUI();
  const i = stackKey ? Math.max(0, dirtyKeys.indexOf(stackKey)) : 0;
  return (
    <AnimatePresence>
      {show && (
        <motion.div className="savebar" style={i ? { bottom: 18 + i * 64 } : undefined} role="region" aria-label="未儲存的變更" initial={{ y: 80, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 80, opacity: 0 }} transition={{ type: 'spring', stiffness: 400, damping: 34 }}>
          <span className="savebar__msg">變更尚未儲存</span>
          <button type="button" className="btn btn--ghost" onClick={onDiscard} disabled={busy}>
            捨棄
          </button>
          <button type="button" className={`btn btn--primary ${busy ? 'is-busy' : ''}`} onClick={onSave} disabled={busy || disabled} aria-busy={busy || undefined}>
            {label}
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** 右側滑出的編輯抽屜 */
export function Drawer({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="drawer" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <motion.aside
            className="drawer__sheet paper"
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 380, damping: 38 }}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="drawer__head">
              <h2>{title}</h2>
              <button className="btn btn--ghost btn--small" onClick={onClose} aria-label="關閉">
                ✕
              </button>
            </header>
            <div className="drawer__body">{children}</div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** 置中的對話框（內容多時用）：標題列固定、內容捲動、底部按鈕列固定。關閉（✕、Esc、點背景）都走 onClose */
export function Dialog({ open, title, onClose, children, foot }: { open: boolean; title: string; onClose: () => void; children: ReactNode; foot?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // 裡面還有其他對話框（例如圖片工具）開著時，讓那個先處理
      if (e.key === 'Escape' && document.querySelectorAll('.modal').length === 0) onClose();
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="dlg" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
          <motion.section
            className="dlg__sheet paper"
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={{ y: 24, scale: 0.97 }}
            animate={{ y: 0, scale: 1 }}
            exit={{ y: 24, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
          >
            <header className="dlg__head">
              <h2>{title}</h2>
              <button type="button" className="btn btn--ghost btn--small" onClick={onClose} aria-label="關閉">
                ✕
              </button>
            </header>
            <div className="dlg__body">{children}</div>
            {foot && <footer className="dlg__foot">{foot}</footer>}
          </motion.section>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Field({ label, hint, children, full }: { label: string; hint?: ReactNode; children: ReactNode; full?: boolean }) {
  return (
    <label className={`field ${full ? 'field--full' : ''}`}>
      <span className="field__label">{label}</span>
      {children}
      {hint && <span className="field__hint">{hint}</span>}
    </label>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="stat">
      <span className="stat__label">{label}</span>
      <span className="stat__value">{value}</span>
      {sub && <span className="stat__sub">{sub}</span>}
    </div>
  );
}
