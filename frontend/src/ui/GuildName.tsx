import { SPACE, guildOf } from '../space';

/** 名字前加公會小圖示、名字用公會顏色（聯盟空間才有；沒有公會的人維持原樣） */
export function GuildName({ name, guild, className }: { name: string; guild?: string; className?: string }) {
  const g = guildOf(guild);
  if (!g) return <span className={className}>{name}</span>;
  return (
    <span className={`gname ${className || ''}`} style={{ color: g.color }} title={g.label}>
      <img className="gname__icon" src={g.icon} alt={g.label} width={16} height={16} />
      {name}
    </span>
  );
}

/** 中獎牆標題旁的小圖例（沒有公會標示的空間不顯示） */
export function GuildLegend() {
  if (!SPACE.guildTags.length) return null;
  return (
    <span className="glegend" aria-label="公會圖例">
      {SPACE.guildTags.map((g) => (
        <span key={g.key} className="glegend__item" style={{ color: g.color }}>
          <img className="gname__icon" src={g.icon} alt="" width={14} height={14} />
          {g.label}
        </span>
      ))}
    </span>
  );
}
