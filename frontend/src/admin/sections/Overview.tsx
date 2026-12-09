import type { SectionProps } from '../ManagePage';
import { Panel, Stat } from '../kit';
import { fmtTime, STATUS_LABEL } from '../../lib/format';
import { GuildName } from '../../ui/GuildName';
import { ASSET_SPECS } from '../../theme/spec';

/** 總覽：一眼看到活動狀態、籤池、最近抽獎，並連到要處理的地方 */
export function OverviewSection({ data }: SectionProps) {
  const ev = data.event;
  const left = data.prizes.reduce((s, p) => s + p.remaining, 0);
  const total = data.prizes.reduce((s, p) => s + p.total, 0);
  const customized = ASSET_SPECS.filter((s) => ev.theme?.[s.key]).length;
  const base = `#/event/${ev.id}/manage/`;

  const todo: { text: string; href: string }[] = [];
  if (!data.prizes.length) todo.push({ text: '還沒有設定獎品', href: base + 'prizes' });
  if (ev.closed && data.perms.access) todo.push({ text: '手動關閉中：時間到了也不會自動開放', href: base + 'access' });
  if (ev.closed && !data.perms.access) todo.push({ text: '手動關閉中：時間到了也不會自動開放', href: base + 'overview' });
  if (!ev.allowedRoles.length && data.perms.access) todo.push({ text: '沒限制身分組，伺服器成員都能參加', href: base + 'access' });
  if (data.prizes.length && left === 0) todo.push({ text: '獎品已全部抽完', href: base + 'prizes' });

  return (
    <>
      <div className="stats">
        <Stat label="狀態" value={STATUS_LABEL[ev.status]} sub={ev.closed ? '手動關閉中，不會自動開放' : `${fmtTime(ev.startAt)} 起`} />
        <Stat label="剩餘籤數" value={`${left} / ${total}`} sub={`${data.prizes.length} 種獎品`} />
        <Stat
          label="已抽出"
          value={data.draws.length}
          sub={data.draws[0] ? `共 ${new Set(data.draws.map((x) => x.discordId)).size} 人・最近 ${fmtTime(data.draws[0].time)}` : '還沒有人抽'}
        />
        <Stat label="外觀" value={customized ? `自訂 ${customized} 項` : '預設風格'} sub={`共 ${ASSET_SPECS.length} 個可自訂部位`} />
      </div>

      {todo.length > 0 && (
        <Panel title="需要注意">
          <ul className="todo">
            {todo.map((t) => (
              <li key={t.text}>
                <a href={t.href}>{t.text}</a>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel title="最近抽獎" aside={<a href={base + 'draws'}>全部紀錄 →</a>}>
        {!data.draws.length ? (
          <p className="muted">還沒有人抽獎</p>
        ) : (
          <ul className="recent">
            {data.draws.slice(0, 6).map((d) => (
              <li key={d.id}>
                <span className="sub">{fmtTime(d.time)}</span>
                <GuildName name={d.name} guild={d.guild} />
                <b>
                  {d.tier} {d.prizeName}
                </b>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
