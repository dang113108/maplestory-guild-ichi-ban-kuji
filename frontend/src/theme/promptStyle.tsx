import { useCallback, useState } from 'react';
import { comboFromSeed, STYLE_AXES, type StyleCombo } from './spec';
import { hash01 } from '../lib/format';

const KEY = (eventId: string) => `kuji-style:${eventId}`;

function load(eventId: string): StyleCombo {
  try {
    const raw = localStorage.getItem(KEY(eventId));
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    if (Array.isArray(v) && v.length === STYLE_AXES.length && v.every((n) => Number.isInteger(n) && n >= 0)) return v as StyleCombo;
  } catch {
    /* 用預設 */
  }
  // 沒選過：依活動 ID 決定一組，同一活動每次打開都一樣
  return comboFromSeed(Math.floor(hash01(eventId) * 2 ** 32));
}

/** 每個活動一組提示詞風格；同一活動的所有素材共用，存在這台瀏覽器 */
export function usePromptStyle(eventId: string) {
  const [combo, setCombo] = useState<StyleCombo>(() => load(eventId));
  const [prev, setPrev] = useState<StyleCombo | null>(null);
  const save = useCallback(
    (c: StyleCombo) => {
      setCombo(c);
      try {
        localStorage.setItem(KEY(eventId), JSON.stringify(c));
      } catch {
        /* 無痕模式等情況存不了也沒關係 */
      }
    },
    [eventId],
  );
  const reroll = () => {
    setPrev(combo);
    save(comboFromSeed(Math.floor(Math.random() * 2 ** 32)));
  };
  const undo = () => {
    if (!prev) return;
    save(prev);
    setPrev(null);
  };
  const set = (axis: number, value: number) => save(combo.map((v, i) => (i === axis ? value : v)));
  return { combo, reroll, undo, canUndo: !!prev, set };
}

/** 風格組合：每個維度一個下拉選單；整組重抽後可復原 */
export function StylePicker({ style }: { style: ReturnType<typeof usePromptStyle> }) {
  return (
    <div className="style-picker">
      {STYLE_AXES.map((a, i) => (
        <label key={a.key} className="style-chip" title={a.options[style.combo[i] % a.options.length]}>
          <small>{a.label} ▾</small>
          <span className="style-chip__v">{a.options[style.combo[i] % a.options.length]}</span>
          <select value={style.combo[i] % a.options.length} aria-label={a.label} onChange={(e) => style.set(i, Number(e.target.value))}>
            {a.options.map((o, j) => (
              <option key={j} value={j}>
                {o}
              </option>
            ))}
          </select>
        </label>
      ))}
      <div className="style-picker__actions">
        <button type="button" className="btn btn--small" onClick={style.reroll}>
          隨機換一組
        </button>
        {style.canUndo && (
          <button type="button" className="btn btn--small btn--ghost" onClick={style.undo}>
            復原
          </button>
        )}
      </div>
    </div>
  );
}
