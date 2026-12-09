import { useState } from 'react';
import { guildOf } from '../space';
import type { GuildInfo } from '../types';

/**
 * 同時有多個公會身分組的人：選要代表哪個公會（只影響名字前的公會標示）。
 * 選了之後的抽獎才會用新的公會，已經抽過的紀錄不變。
 */
export function GuildPicker({ info, onPick, onClose }: { info: GuildInfo; onPick: (key: string) => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState('');
  const pick = async (key: string) => {
    setBusy(key);
    try {
      await onPick(key);
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal__sheet paper gpick" role="dialog" aria-modal="true" aria-labelledby="gpick-title" onClick={(e) => e.stopPropagation()}>
        <p className="modal__msg" id="gpick-title">
          {info.temp ? '你還沒有公會身分組，先選一個要代表的公會' : '你同時屬於好幾個公會，要代表哪一個？'}
        </p>
        <p className="gpick__note">
          {info.temp ? '中獎時名字前會顯示此公會。拿到公會身分組後，會自動換成那個公會。' : '中獎時名字前會顯示此公會，之後可點右上角圖示切換。'}
        </p>
        <div className="gpick__list">
          {info.choices.map((k) => {
            const g = guildOf(k);
            if (!g) return null;
            const on = info.chosen && info.current === k;
            return (
              <button key={k} className={'gpick__item' + (on ? ' is-on' : '')} style={{ color: g.color }} disabled={!!busy} onClick={() => pick(k)}>
                <img src={g.icon} alt="" width={32} height={32} />
                <span>{g.label}</span>
                {on && <span className="gpick__tag">目前</span>}
              </button>
            );
          })}
        </div>
        <div className="modal__actions">
          <button className="btn btn--ghost" onClick={onClose} disabled={!!busy}>
            {info.chosen ? '取消' : '先不選'}
          </button>
        </div>
      </div>
    </div>
  );
}
