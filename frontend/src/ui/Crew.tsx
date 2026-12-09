import { useState } from 'react';
import { safeImg } from '../lib/format';
import { guildOf } from '../space';

export type CrewPerson = { discordId: string; name: string; avatar?: string; isOwner?: boolean; tempUntil?: string; guild?: string };

/** 頭像：沒有或載不出來時用名字第一個字 */
export function Avatar({ p, className = '' }: { p: CrewPerson; className?: string }) {
  // 記下載入失敗的是哪個網址；換了網址就再試一次
  const [bad, setBad] = useState('');
  const src = safeImg(p.avatar);
  const name = p.name || '?';
  return (
    <span className={`avatar ${className}`} aria-hidden="true">
      {src && bad !== src ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(src)} /> : [...name][0]}
    </span>
  );
}

/** 名字前的公會小圖示（聯盟空間、知道他代表哪個公會時才有） */
export function GuildIcon({ guild }: { guild?: string }) {
  const g = guildOf(guild);
  return g ? <img className="gname__icon crew__guild" src={g.icon} alt={g.label} title={g.label} width={16} height={16} /> : null;
}

/** 名牌：左邊色塊寫身分（主辦／管理員），右邊一排頭像＋名字 */
export function Crew({ label, tone, people }: { label: string; tone: 'host' | 'staff'; people: CrewPerson[] }) {
  if (!people.length) return null;
  return (
    <div className={`crew crew--${tone}`}>
      <span className="crew__label">{label}</span>
      <span className="crew__people">
        {people.map((p) => (
          <span key={p.discordId} className="crew__person" title={(p.name || p.discordId) + (p.isOwner ? '（擁有者）' : '') + (p.tempUntil ? '・臨時管理員' : '')}>
            <span className="crew__face">
              <Avatar p={p} />
              {p.isOwner && <span className="crew__crown" aria-label="擁有者">★</span>}
            </span>
            <GuildIcon guild={p.guild} />
            <span className="crew__name">{p.name || p.discordId}</span>
            {p.tempUntil && <span className="crew__temp">臨時</span>}
          </span>
        ))}
      </span>
    </div>
  );
}
