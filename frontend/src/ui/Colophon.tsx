import { useEffect, useState } from 'react';
import { SPACE, IS_APP } from '../space';

const REPO = 'https://github.com/dang113108/maplestory-guild-ichi-ban-kuji';

type Build = { hash: string; dirty: boolean; time: string };

/** 版本：commit 短碼（有未提交改動加 *）＋台北時間 */
function Ver({ label, b }: { label: string; b: Build }) {
  const d = new Date(b.time);
  const t = isNaN(+d)
    ? ''
    : d.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const code = b.hash + (b.dirty ? '*' : '');
  return (
    <span className="colophon__ver" title={`${label}建置於 ${t}${b.dirty ? '（含未提交的改動）' : ''}`}>
      {label}{' '}
      {b.hash !== 'unknown' && !b.dirty ? (
        <a href={`${REPO}/commit/${b.hash}`} target="_blank" rel="noopener noreferrer">
          {code}
        </a>
      ) : (
        <code>{code}</code>
      )}
      {t && <small> {t}</small>}
    </span>
  );
}

/** 網頁最下方：公會、公開紀錄、開源連結、前後端版本 */
export function Colophon() {
  const fe = __BUILD__;
  const [be, setBe] = useState<Build | null>(null);
  useEffect(() => {
    if (!IS_APP) return;
    fetch('/api/version', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => b && typeof b.hash === 'string' && setBe(b))
      .catch(() => {});
  }, []);
  // 後端已經是比較新的版本、這個頁面還是舊版：提示重新整理。
  // 前後端每次都從同一個 commit 一起部署（前端先建置、後端 deploy 時才產生版本），
  // 所以同一次部署 commit 相同；commit 不同且後端比較晚 → 頁面是舊的
  const stale = !!be && be.hash !== 'unknown' && fe.hash !== 'unknown' && be.hash !== fe.hash && Date.parse(be.time) > Date.parse(fe.time);

  return (
    <footer className="colophon">
      <div className="colophon__row">
        <span>{SPACE.org}</span>
        <span className="colophon__rule" />
        <span>所有變更公開紀錄</span>
        <span className="colophon__rule" />
        <a href={REPO} target="_blank" rel="noopener noreferrer">
          抽獎程式開源（GitHub）
        </a>
      </div>
      <div className="colophon__row colophon__vers">
        <Ver label="前端" b={fe} />
        {be && <Ver label="後端" b={be} />}
        {stale && (
          <button className="colophon__stale" onClick={() => location.reload()}>
            有新版本・重新整理
          </button>
        )}
      </div>
    </footer>
  );
}
