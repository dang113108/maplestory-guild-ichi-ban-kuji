import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { UserRef } from '../types';

const ID_RE = /^\d{17,20}$/;

/**
 * 選成員：打名字／帳號／ID 篩選，或直接貼 Discord ID（還沒登入過的人）。
 * onChange 給的是 Discord ID（選到或貼上合法 ID 時），其他情況是空字串。
 * 父層新增完要清空：換 key 重新掛載。
 */
export function MemberPicker({ users, onChange, placeholder = '輸入名字或貼上 Discord ID' }: { users: UserRef[]; onChange: (id: string) => void; placeholder?: string }) {
  const listId = useId();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  const matches = useMemo(() => {
    const q = text.trim().toLowerCase();
    const list = q ? users.filter((u) => u.name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q) || u.discordId.includes(q)) : users;
    return list.slice(0, 50);
  }, [text, users]);

  // 方向鍵移到清單外時跟著捲
  useEffect(() => {
    if (open) listRef.current?.children[hi]?.scrollIntoView({ block: 'nearest' });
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
        onKeyDown={(e) => {
          // 注音／拼音選字中的 Enter、方向鍵是給輸入法的
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
            return;
          }
          if (!open || !matches.length) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setHi((h) => (h + 1) % matches.length);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHi((h) => (h - 1 + matches.length) % matches.length);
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
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && matches[hi] ? `${listId}-${hi}` : undefined}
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
              // mousedown 先選，免得 input 失焦把清單關掉
              onMouseDown={(e) => {
                e.preventDefault();
                pick(u);
              }}
            >
              <b>{u.name}</b>
              <span>@{u.username}</span>
              <small>{u.discordId}</small>
            </li>
          ))}
          {!matches.length && (
            <li className="mpick__empty" aria-disabled="true">
              {ID_RE.test(text.trim()) ? '沒登入過的成員：送出後直接用這個 ID' : '找不到，可以直接貼上 Discord ID'}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
