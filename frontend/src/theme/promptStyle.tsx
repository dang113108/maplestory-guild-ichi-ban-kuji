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
  const reroll = () => save(comboFromSeed(Math.floor(Math.random() * 2 ** 32)));
  const cycle = (axis: number) => save(combo.map((v, i) => (i === axis ? (v + 1) % STYLE_AXES[i].options.length : v)));
  return { combo, reroll, cycle };
}

/** 風格組合：每個維度一個標籤，點標籤換該項，或整組重抽 */
export function StylePicker({ style }: { style: ReturnType<typeof usePromptStyle> }) {
  return (
    <div className="style-picker">
      {STYLE_AXES.map((a, i) => (
        <button key={a.key} type="button" className="style-chip" title={`${a.options[style.combo[i] % a.options.length]}（點一下換下一個）`} onClick={() => style.cycle(i)}>
          <small>{a.label}</small>
          <span className="style-chip__v">{a.options[style.combo[i] % a.options.length]}</span>
        </button>
      ))}
      <button type="button" className="btn btn--small" onClick={style.reroll}>
        隨機換一組
      </button>
    </div>
  );
}
