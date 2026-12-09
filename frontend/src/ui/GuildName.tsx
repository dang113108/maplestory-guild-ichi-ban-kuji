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

/**
 * 中獎牆標題旁的公會圖例（沒有公會標示的空間不顯示）。
 * 給了 onPick 就變成篩選按鈕：點一下只看這個公會，再點一下取消；counts 顯示各公會張數
 */
export function GuildLegend({ value = '', onPick, counts }: { value?: string; onPick?: (key: string) => void; counts?: Record<string, number> } = {}) {
  if (!SPACE.guildTags.length) return null;
  return (
    <span className={`glegend ${onPick ? 'is-filter' : ''}`} role={onPick ? 'group' : undefined} aria-label={onPick ? '依公會篩選' : '公會圖例'}>
      {SPACE.guildTags.map((g) =>
        onPick ? (
          <button
            key={g.key}
            type="button"
            className={`glegend__item ${value === g.key ? 'is-on' : ''}`}
            style={{ color: g.color, ['--gc' as string]: g.color }}
            aria-pressed={value === g.key}
            title={value === g.key ? '取消篩選' : `只看${g.label}`}
            onClick={() => onPick(value === g.key ? '' : g.key)}
          >
            <img className="gname__icon" src={g.icon} alt="" width={14} height={14} />
            {g.label}
            {counts && <small>{counts[g.key] || 0}</small>}
          </button>
        ) : (
          <span key={g.key} className="glegend__item" style={{ color: g.color }}>
            <img className="gname__icon" src={g.icon} alt="" width={14} height={14} />
            {g.label}
          </span>
        ),
      )}
    </span>
  );
}
