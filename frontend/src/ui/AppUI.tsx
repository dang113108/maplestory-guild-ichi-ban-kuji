import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { isSilentError } from '../api/client';

/* ------------------------------------------------------------------ */
/* 全站共用：確認視窗、提示訊息、未儲存變更、網址路由                       */
/* ------------------------------------------------------------------ */

export interface AskButton<T> {
  label: string;
  value: T;
  tone?: 'primary' | 'danger';
}

interface Dirty {
  key: string;
  label: string;
}

interface UI {
  ask<T>(message: string, buttons: AskButton<T>[], cancelLabel?: string): Promise<T | null>;
  /** 確認視窗＋必填文字欄（例如刪除原因）；取消時回傳 null */
  askText<T>(message: string, field: { label: string; placeholder?: string; maxLength?: number }, buttons: AskButton<T>[]): Promise<{ value: T; text: string } | null>;
  toast(message: string, error?: boolean): void;
  showError(e: unknown): void;
  dirty: Dirty | null;
  /** 所有還沒儲存的區塊（同一頁可能有好幾個） */
  dirtyKeys: string[];
  markDirty(key: string, label: string): void;
  /** 給 key：只清這一塊；不給：全部清掉 */
  clearDirty(key?: string): void;
  /** 有未儲存的變更時先確認；回傳是否可以繼續 */
  confirmLeave(exceptKey?: string): Promise<boolean>;
  route: string;
}

const Ctx = createContext<UI | null>(null);

export function useUI(): UI {
  const v = useContext(Ctx);
  if (!v) throw new Error('useUI outside provider');
  return v;
}

interface Dialog {
  message: string;
  buttons: AskButton<unknown>[];
  cancelLabel: string;
  resolve: (v: unknown) => void;
  field?: { label: string; placeholder?: string; maxLength?: number };
}

export function AppUIProvider({ children }: { children: ReactNode }) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [toastMsg, setToastMsg] = useState<{ text: string; error: boolean; id: number } | null>(null);
  const [dirty, setDirty] = useState<Dirty | null>(null);
  const dirtyRef = useRef<Dirty | null>(null);
  // 同一頁可能有好幾塊沒儲存（例如加抽訊息＋抽數調整）：全部記著，dirty 是第一塊
  const listRef = useRef<Dirty[]>([]);
  const [dirtyKeys, setDirtyKeys] = useState<string[]>([]);
  const syncDirty = useCallback(() => {
    dirtyRef.current = listRef.current[0] || null;
    setDirty(dirtyRef.current);
    setDirtyKeys(listRef.current.map((d) => d.key));
  }, []);
  const [route, setRoute] = useState(location.hash || '#/');
  const toastTimer = useRef<number>(0);

  const ask = useCallback(<T,>(message: string, buttons: AskButton<T>[], cancelLabel = '取消') => {
    return new Promise<T | null>((resolve) => {
      setDialog({ message, buttons: buttons as AskButton<unknown>[], cancelLabel, resolve: resolve as (v: unknown) => void });
    });
  }, []);

  const [fieldText, setFieldText] = useState('');
  const askText = useCallback(<T,>(message: string, field: { label: string; placeholder?: string; maxLength?: number }, buttons: AskButton<T>[]) => {
    setFieldText('');
    return new Promise<{ value: T; text: string } | null>((resolve) => {
      setDialog({
        message,
        field,
        buttons: buttons as AskButton<unknown>[],
        cancelLabel: '取消',
        resolve: (v) => resolve(v === null ? null : (v as { value: T; text: string })),
      });
    });
  }, []);

  const toast = useCallback((text: string, error = false) => {
    window.clearTimeout(toastTimer.current);
    setToastMsg({ text, error, id: Date.now() });
    toastTimer.current = window.setTimeout(() => setToastMsg(null), 3200);
  }, []);

  const showError = useCallback(
    (e: unknown) => {
      if (!isSilentError(e)) toast((e as Error)?.message || '發生錯誤', true);
    },
    [toast],
  );

  const markDirty = useCallback(
    (key: string, label: string) => {
      if (listRef.current.some((d) => d.key === key)) return;
      listRef.current = [...listRef.current, { key, label }];
      syncDirty();
    },
    [syncDirty],
  );

  const clearDirty = useCallback(
    (key?: string) => {
      const next = key === undefined ? [] : listRef.current.filter((d) => d.key !== key);
      if (next.length === listRef.current.length) return;
      listRef.current = next;
      syncDirty();
    },
    [syncDirty],
  );

  const confirmLeave = useCallback(
    async (exceptKey?: string) => {
      const others = listRef.current.filter((d) => d.key !== exceptKey);
      if (!others.length) return true;
      const ok = await ask(`「${others.map((d) => d.label).join('」「')}」還沒儲存，確定捨棄變更？`, [{ label: '捨棄變更', value: true, tone: 'danger' }], '繼續編輯');
      if (ok) for (const d of others) clearDirty(d.key);
      return !!ok;
    },
    [ask, clearDirty],
  );

  // 換頁前檢查未儲存的變更：先把網址改回來，確認捨棄後再真的換頁
  useEffect(() => {
    let current = location.hash || '#/';
    let suppress = false;
    const onHash = () => {
      const target = location.hash || '#/';
      if (suppress) {
        suppress = false;
        current = target;
        return;
      }
      if (dirtyRef.current) {
        suppress = true;
        location.hash = current;
        confirmLeave().then((ok) => {
          if (ok) location.hash = target;
        });
        return;
      }
      current = target;
      setRoute(target);
      window.scrollTo(0, 0);
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [confirmLeave]);

  // 換頁後清掉上一頁的未儲存狀態
  useEffect(() => {
    clearDirty();
  }, [route, clearDirty]);


  const value = useMemo<UI>(
    () => ({ ask, askText, toast, showError, dirty, dirtyKeys, markDirty, clearDirty, confirmLeave, route }),
    [ask, askText, toast, showError, dirty, dirtyKeys, markDirty, clearDirty, confirmLeave, route],
  );

  const close = (v: unknown) => {
    dialog?.resolve(v);
    setDialog(null);
  };

  return (
    <Ctx.Provider value={value}>
      {children}

      <AnimatePresence>
        {dialog && (
          <motion.div className="modal" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => close(null)}>
            <motion.div
              className="modal__sheet paper"
              role="dialog"
              aria-modal="true"
              initial={{ y: 24, rotate: -1.5, opacity: 0 }}
              animate={{ y: 0, rotate: 0, opacity: 1 }}
              exit={{ y: 12, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 420, damping: 30 }}
              onClick={(e) => e.stopPropagation()}
            >
              <p className="modal__msg">{dialog.message}</p>
              {dialog.field && (
                <label className="field modal__field">
                  <span className="field__label">{dialog.field.label}</span>
                  <textarea
                    rows={2}
                    value={fieldText}
                    maxLength={dialog.field.maxLength}
                    placeholder={dialog.field.placeholder}
                    onChange={(e) => setFieldText(e.target.value)}
                    autoFocus
                  />
                </label>
              )}
              <div className="modal__actions">
                {dialog.buttons.map((b) => (
                  <button
                    key={b.label}
                    className={`btn ${b.tone === 'danger' ? 'btn--danger' : 'btn--primary'}`}
                    disabled={!!dialog.field && !fieldText.trim()}
                    onClick={() => close(dialog.field ? { value: b.value, text: fieldText.trim() } : b.value)}
                  >
                    {b.label}
                  </button>
                ))}
                <button className="btn btn--ghost" onClick={() => close(null)} autoFocus={!dialog.field}>
                  {dialog.cancelLabel}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {toastMsg && (
          <motion.div
            key={toastMsg.id}
            className={`toast ${toastMsg.error ? 'toast--error' : ''}`}
            role="status"
            initial={{ y: 40, opacity: 0, rotate: 2 }}
            animate={{ y: 0, opacity: 1, rotate: -1 }}
            exit={{ y: 20, opacity: 0 }}
          >
            {toastMsg.text}
          </motion.div>
        )}
      </AnimatePresence>
    </Ctx.Provider>
  );
}
