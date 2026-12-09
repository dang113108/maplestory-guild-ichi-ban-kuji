import { useCallback, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useUI } from './AppUI';
import type { Status } from '../types';
import { STATUS_LABEL } from '../lib/format';

type Tone = 'primary' | 'danger' | 'ghost' | 'plain';

function cls(tone: Tone, small?: boolean, extra?: string) {
  return ['btn', tone !== 'plain' && `btn--${tone}`, small && 'btn--small', extra].filter(Boolean).join(' ');
}

/** 執行中會停用並轉圈的按鈕；onClick 回傳 Promise */
export function AsyncButton({
  onClick,
  tone = 'plain',
  small,
  className,
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  onClick: () => Promise<unknown> | unknown;
  tone?: Tone;
  small?: boolean;
}) {
  const { showError } = useUI();
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  // 同 useBusy：StrictMode 重新掛載時要設回 true
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  return (
    <button
      type="button"
      {...rest}
      className={cls(tone, small, `${className || ''} ${busy ? 'is-busy' : ''}`)}
      disabled={busy || rest.disabled}
      aria-busy={busy || undefined}
      onClick={async () => {
        setBusy(true);
        try {
          await onClick();
        } catch (e) {
          showError(e);
        } finally {
          if (alive.current) setBusy(false);
        }
      }}
    >
      {children}
    </button>
  );
}

/** 表單送出用：回傳 [執行中, 包裝函式] */
export function useBusy(): [boolean, (fn: () => Promise<unknown>) => Promise<void>] {
  const { showError } = useUI();
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  // 掛載時要設回 true：開發模式（StrictMode）會先卸載再掛載一次，只在卸載時設 false 會一直卡在「處理中」
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const run = useCallback(
    async (fn: () => Promise<unknown>) => {
      setBusy(true);
      try {
        await fn();
      } catch (e) {
        showError(e);
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [showError],
  );
  return [busy, run];
}

export function SubmitButton({ busy, tone = 'primary', children, small }: { busy: boolean; tone?: Tone; children: ReactNode; small?: boolean }) {
  return (
    <button type="submit" className={cls(tone, small, busy ? 'is-busy' : '')} disabled={busy} aria-busy={busy || undefined}>
      {children}
    </button>
  );
}

/** 「尚未儲存」標示 */
export function Unsaved({ k }: { k: string }) {
  const { dirty } = useUI();
  return dirty?.key === k ? <span className="unsaved">尚未儲存</span> : null;
}

/** 印章風格的狀態標示 */
export function StatusStamp({ status }: { status: Status }) {
  return <span className={`stamp stamp--${status}`}>{STATUS_LABEL[status] || status}</span>;
}

export function PermTag({ kind }: { kind: 'owner' | 'prize' | 'access' | 'session' }) {
  const label = { owner: '擁有者', prize: '獎項', access: '權限', session: '登入管理員' }[kind];
  return <span className={`tag tag--${kind}`}>{label}</span>;
}

/** 「可見：…」標示 */
export function VisibleTo({ children }: { children: ReactNode }) {
  return <span className="visible-to">可見：{children}</span>;
}

export function Tabs<K extends string>({
  tabs,
  active,
  onChange,
}: {
  tabs: { key: K; label: string }[];
  active: K;
  onChange: (k: K) => void;
}) {
  const { dirty, confirmLeave } = useUI();
  return (
    <nav className="index-tabs" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.key}
          role="tab"
          aria-selected={t.key === active}
          className={`index-tab ${t.key === active ? 'is-active' : ''} ${t.key === active && dirty ? 'is-dirty' : ''}`}
          onClick={async () => {
            if (t.key === active) return;
            if (await confirmLeave()) onChange(t.key);
          }}
        >
          {t.label}
        </button>
      ))}
    </nav>
  );
}

export function Pager({ total, offset, count, pageSize, onPage }: { total: number; offset: number; count: number; pageSize: number; onPage: (off: number) => Promise<unknown> }) {
  const shown = offset + count;
  if (total <= count && offset === 0) return null;
  return (
    <div className="pager">
      <span className="muted small">
        {count ? `${offset + 1}–${shown}` : 0} / {total} 筆
      </span>
      {offset > 0 && (
        <AsyncButton small onClick={() => onPage(Math.max(0, offset - pageSize))}>
          ← 較新
        </AsyncButton>
      )}
      {shown < total && (
        <AsyncButton small onClick={() => onPage(shown)}>
          較舊 →
        </AsyncButton>
      )}
    </div>
  );
}
