import { useState } from 'react';
import { safeImg } from '../lib/format';

/** 抽到「自己挑款式」的獎項：從還有剩的款式挑一款。挑了就不能改 */
export function VariantChooser({ choices, onChoose }: { choices: { id: string; imageUrl: string; remaining: number }[]; onChoose: (variantId: string) => Promise<void> }) {
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const list = choices.filter((c) => c.remaining > 0 && safeImg(c.imageUrl));
  if (!list.length) return <p className="vchoose__empty">目前沒有可以挑的款式，請聯絡管理員</p>;
  return (
    <div className="vchoose">
      <p className="vchoose__title">挑一款帶走</p>
      <ul className="vchoose__list" role="radiogroup" aria-label="款式">
        {list.map((c, k) => (
          <li key={c.id}>
            <button type="button" role="radio" aria-checked={picked === c.id} aria-label={`第 ${k + 1} 款，剩 ${c.remaining} 個`} className={picked === c.id ? 'is-on' : ''} onClick={() => setPicked(c.id)}>
              <img src={safeImg(c.imageUrl)} alt="" />
              <small>剩 {c.remaining}</small>
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className={`btn btn--primary ${busy ? 'is-busy' : ''}`}
        disabled={!picked || busy}
        onClick={async () => {
          setBusy(true);
          setErr('');
          try {
            await onChoose(picked);
          } catch (e) {
            setErr(e instanceof Error ? e.message : '挑選失敗');
            setPicked('');
          } finally {
            setBusy(false);
          }
        }}
      >
        就選這款
      </button>
      <small className={`vchoose__note ${err ? 'is-err' : ''}`}>{err || '選了就不能換'}</small>
    </div>
  );
}
