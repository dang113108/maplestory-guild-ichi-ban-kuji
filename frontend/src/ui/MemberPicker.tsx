import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { UserRef } from '../types';

const ID_RE = /^\d{17,20}$/;

/**
 * 選成員：打名字／帳號／ID 篩選，或直接貼 Discord ID（還沒登入過的人）。
 * onChange 給的是 Discord ID（選到或貼上合法 ID 時），其他情況是空字串。
 * 父層新增完要清空：換 key 重新掛載。
 */
export function MemberPicker({ users, onChange, placeholder = '輸入名字或貼上 Discord ID', label }: { users: UserRef[]; onChange: (id: string) => void; placeholder?: string; label?: string }) {
  const listId = useId();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [hiRaw, setHi] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  // Safari 選字按 Enter 時，compositionend 比 keydown 先到：剛選完字的那個 Enter 也要忽略
  const justComposed = useRef(false);

  const matches = useMemo(() => {
    const q = text.trim().toLowerCase();
    const list = q ? users.filter((u) => u.name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q) || u.discordId.includes(q)) : users;
    return list.slice(0, 50);
  }, [text, users]);
  // 名單變短（父層更新）時，高亮不能指到清單外
  const hi = matches.length ? Math.min(hiRaw, matches.length - 1) : -1;

  // 方向鍵移到清單外時跟著捲
  useEffect(() => {
    if (open && hi >= 0) listRef.current?.children[hi]?.scrollIntoView({ block: 'nearest' });
  }, [hi, open]);

  const type = (v: string) => {
    setText(v);
    setOpen(true);
    setHi(0);
    onChange(ID_RE.test(v.trim()) ? v.trim() : '');
  };
  const pick = (u: UserRef) => {
    setText(`${u.name}（@${u.username}）`);
    setOpen(false);
    onChange(u.discordId);
  };

  return (
    <div className="mpick">
      <input
        value={text}
        onChange={(e) => type(e.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onCompositionStart={() => {
          justComposed.current = false;
        }}
        onCompositionEnd={() => {
          justComposed.current = true;
          setTimeout(() => {
            justComposed.current = false;
          }, 0);
        }}
        onKeyDown={(e) => {
          // 注音／拼音選字中的 Enter、方向鍵是給輸入法的
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (justComposed.current && e.key === 'Enter') {
            e.preventDefault();
            return;
          }
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
            return;
          }
          if (!open || !matches.length) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setHi((hi + 1) % matches.length);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHi((hi - 1 + matches.length) % matches.length);
          } else if (e.key === 'Enter' && !ID_RE.test(text.trim())) {
            // 沒打字就按 Enter：不要默默選第一個人（連按兩下會直接送出）
            e.preventDefault();
            if (text.trim() && matches[hi]) pick(matches[hi]);
          } else if (e.key === 'Escape') setOpen(false);
        }}
        placeholder={placeholder}
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-autocomplete="list"
        aria-label={label || placeholder}
        aria-activedescendant={open && hi >= 0 ? `${listId}-${hi}` : undefined}
      />
      {open && (
        // 點清單的捲軸不要讓輸入框失焦（會把清單關掉）
        <ul className="mpick__list" id={listId} role="listbox" ref={listRef} onMouseDown={(e) => e.preventDefault()}>
          {matches.map((u, i) => (
            <li
              key={u.discordId}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === hi}
              className={i === hi ? 'is-hi' : ''}
              onMouseEnter={() => setHi(i)}
              // 放開滑鼠才選（按下後移開可以反悔）；清單的 mousedown 已擋住失焦
              onClick={() => pick(u)}
            >
              <b>{u.name}</b>
              <span>@{u.username}</span>
              <small>{u.discordId}</small>
            </li>
          ))}
          {!matches.length && (
            <li className="mpick__empty" role="option" aria-selected={false} aria-disabled="true">
              {ID_RE.test(text.trim()) ? '沒登入過的成員：送出後直接用這個 ID' : '找不到，可以直接貼上 Discord ID'}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
