import { useEffect, useState } from 'react';
import { Celebration, NoticeBox, boxOf, giftText, loadWeather, type WeatherEffect, type WeatherManifest } from '../event/Celebration';

/** 開發用：所有祝賀特效與訊息框一覽（#/dev/weather） */
export default function WeatherGallery() {
  const [m, setM] = useState<WeatherManifest | null>(null);
  const [err, setErr] = useState('');
  const [play, setPlay] = useState<{ e: WeatherEffect; key: number } | null>(null);
  useEffect(() => void loadWeather().then(setM, (e) => setErr(String(e))), []);
  if (!m) return <p>{err || '載入中…'}</p>;
  const label = (e: WeatherEffect) => [...new Set(e.items.map((i) => i.name).filter(Boolean))].join('、') || e.node;
  return (
    <div className="wx-gallery">
      <h2>祝賀特效（{m.effects.length}）</h2>
      <p className="muted small">點一下播放 10 秒。</p>
      <div className="wx-list">
        {m.effects.map((e) => (
          <button key={e.node} type="button" className="bonus-tier" aria-pressed={play?.e === e} onClick={() => setPlay({ e, key: Date.now() })}>
            {label(e)} <span className="muted">#{e.box}</span>
          </button>
        ))}
      </div>
      <h2>訊息框</h2>
      <div className="wx-boxes">
        {[...new Map(m.effects.map((e) => [e.box, e])).values()].map((e) => (
          <div key={e.box} className="wx-boxes-item">
            <div className="muted small">
              框 {e.box}・
              {m.effects
                .filter((x) => x.box === e.box)
                .map(label)
                .join('、')}
            </div>
            <div className="wx-boxes-stage">
              <NoticeBox box={boxOf(m, e)!} scale={1} text="貓尾草 說：這 2 抽我請客，衝 A 賞！" />
            </div>
          </div>
        ))}
      </div>
      {play && <Celebration key={play.key} effect={play.e} box={boxOf(m, play.e)} text={giftText(undefined, { by: '貓尾草', me: '小楓', n: 2, left: 3, top: 'A賞' })} onDone={() => setPlay(null)} />}
    </div>
  );
}
