import type { Me } from '../types';
import { safeImg } from '../lib/format';
import { guildOf, SPACE } from '../space';

/** 報頭：像印刷品的刊頭 */
export function Masthead({ me, onLogout, onPickGuild }: { me: Me | null; onLogout: () => void; onPickGuild: () => void }) {
  const guild = guildOf(me?.guild?.current);
  const canSwitch = (me?.guild?.choices.length || 0) > 1;
  return (
    <header className="masthead">
      <div className="masthead__inner">
        <a href="#/" className="brand" aria-label="回到活動列表">
          <span className="brand__seal" aria-hidden="true">
            {SPACE.seal[0]}
            <br />
            {SPACE.seal[1]}
          </span>
          <span className="brand__title">{SPACE.title}</span>
        </a>
        {me && (
          <nav className="masthead__nav">
            {me.canManageSessions && (
              <a href="#/sessions" className="navlink">
                登入管理
              </a>
            )}
            {me.canGrantCreate && (
              <a href="#/grants" className="navlink">
                建立權限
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
              {guild &&
                (canSwitch ? (
                  <button className="whoami__guild" onClick={onPickGuild} title={`代表${guild.label}（點一下切換）`} aria-label={`代表${guild.label}，切換代表公會`}>
                    <img src={guild.icon} alt="" />
                  </button>
                ) : (
                  <img className="whoami__guild" src={guild.icon} alt={guild.label} title={guild.label} />
                ))}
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
