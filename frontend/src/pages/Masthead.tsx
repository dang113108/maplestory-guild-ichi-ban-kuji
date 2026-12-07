import type { Me } from '../types';
import { safeImg } from '../lib/format';

/** 報頭：像印刷品的刊頭 */
export function Masthead({ me, onLogout }: { me: Me | null; onLogout: () => void }) {
  return (
    <header className="masthead">
      <div className="masthead__inner">
        <a href="#/" className="brand" aria-label="回到活動列表">
          <span className="brand__seal" aria-hidden="true">
            貓尾
            <br />
            草印
          </span>
          <span className="brand__text">
            <span className="brand__kicker">GUILD ICHIBAN KUJI</span>
            <span className="brand__title">貓尾草一番賞</span>
          </span>
        </a>
        {me && (
          <nav className="masthead__nav">
            {me.canManageSessions && (
              <a href="#/sessions" className="navlink">
                登入管理
              </a>
            )}
            {me.isOwner && (
              <a href="#/settings" className="navlink">
                系統設定
              </a>
            )}
            <span className="whoami">
              {safeImg(me.user.avatar) && <img src={safeImg(me.user.avatar)} alt="" />}
              {me.user.name}
            </span>
            <button className="navlink" onClick={onLogout}>
              登出
            </button>
          </nav>
        )}
      </div>
      <div className="masthead__rule" />
    </header>
  );
}
