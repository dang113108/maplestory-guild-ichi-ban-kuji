import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import type { LogPage, Me, OwnerData } from '../types';
import { useUI } from '../ui/AppUI';
import { AsyncButton, PermTag, useBusy } from '../ui/controls';
import { MemberPicker } from '../ui/MemberPicker';
import { Loading } from '../App';
import { Field, Panel, Workspace, type NavItem } from '../admin/kit';
import { AdminEditor } from '../admin/AdminEditor';
import { LogTable } from '../admin/LogTable';
import { LOG_GROUPS } from '../lib/logText';

type Tab = 'defaults' | 'creators' | 'sessionAdmins' | 'logs' | 'status';
const TABS: { key: Tab; label: string; group: string }[] = [
  { key: 'defaults', label: '預設管理員', group: '權限' },
  { key: 'creators', label: '活動建立者', group: '權限' },
  { key: 'sessionAdmins', label: '登入管理員', group: '權限' },
  { key: 'logs', label: '全部紀錄', group: '紀錄' },
  { key: 'status', label: '忙碌統計', group: '紀錄' },
];

export function SettingsPage({ me, tab }: { me: Me; tab: string }) {
  const { showError, toast } = useUI();
  const [d, setD] = useState<OwnerData | null>(null);

  useEffect(() => {
    api<OwnerData>('owner.data')
      .then(setD)
      .catch((e) => {
        showError(e);
        if (!/^AUTH_/.test(e.code)) location.hash = '#/';
      });
  }, [showError]);

  if (!d) return <Loading />;
  const active = TABS.find((t) => t.key === tab) || TABS[0];
  const nav: NavItem[] = TABS.map((t) => ({ ...t, href: `#/settings/${t.key}` }));

  return (
    <Workspace kicker={<PermTag kind="owner" />} title="系統設定" nav={nav} active={active.key}>
      {active.key === 'defaults' && (
        <Panel title="預設管理員" desc="建立新活動時，這些成員會自動成為活動管理員。">
          <AdminEditor
            list={d.defaultAdmins}
            users={d.users}
            meId={me.user.id}
            isOwner
            save={async (row) => {
              setD(await api<OwnerData>('defaultAdmin.save', { ...row }));
              toast('已更新預設管理員');
            }}
          />
        </Panel>
      )}
      {active.key === 'creators' && <EventCreators d={d} me={me} onData={setD} />}
      {active.key === 'sessionAdmins' && <SessionAdmins d={d} me={me} onData={setD} />}
      {active.key === 'logs' && <OwnerLogs d={d} />}
      {active.key === 'status' && <BusyStats d={d} />}
    </Workspace>
  );
}

function SessionAdmins({ d, me, onData }: { d: OwnerData; me: Me; onData: (d: OwnerData) => void }) {
  return <PeoplePanel title="登入管理員" desc="可撤銷擁有者以外的登入。" list={d.sessionAdmins} action="sessionAdmin.save" d={d} me={me} onData={onData} />;
}

function EventCreators({ d, me, onData }: { d: OwnerData; me: Me; onData: (d: OwnerData) => void }) {
  return (
    <PeoplePanel
      title="活動建立者"
      desc="可以建立活動。建立後自動成為該活動的管理員（獎項＋權限），其他活動不受影響。"
      list={d.eventCreators}
      action="eventCreator.save"
      d={d}
      me={me}
      onData={onData}
    />
  );
}

/** 全站名單（登入管理員、活動建立者）：擁有者固定在內，其他人由擁有者新增／移除 */
function PeoplePanel({
  title,
  desc,
  list,
  action,
  d,
  me,
  onData,
}: {
  title: string;
  desc: string;
  list: { discordId: string; name: string }[];
  action: string;
  d: OwnerData;
  me: Me;
  onData: (d: OwnerData) => void;
}) {
  const { ask, toast } = useUI();
  const [pick, setPick] = useState('');
  const [reset, setReset] = useState(0);
  const [busy, run] = useBusy();
  const listed = new Set(list.map((a) => a.discordId));
  const cands = d.users.filter((u) => !listed.has(u.discordId) && u.discordId !== me.user.id);
  // 連續移除／新增：只套用最後送出的那次結果
  const seq = useRef(0);
  const save = async (discordId: string, enabled: boolean) => {
    const n = ++seq.current;
    const r = await api<OwnerData>(action, { discordId, enabled });
    if (n === seq.current) onData(r);
    toast(`已更新${title}`);
  };
  return (
    <Panel title={title} desc={desc}>
      <ul className="role-list">
        <li>
          <span>
            {me.user.name} <PermTag kind="owner" />
          </span>
          <span className="muted small">固定</span>
        </li>
        {list.map((a) => (
          <li key={a.discordId}>
            <span>
              {a.name || <span className="muted">尚未登入</span>} <span className="muted small">{a.discordId}</span>
            </span>
            <AsyncButton
              small
              tone="danger"
              onClick={async () => {
                if (await ask(`確定把「${a.name || a.discordId}」從${title}移除？`, [{ label: '移除', value: true, tone: 'danger' }])) await save(a.discordId, false);
              }}
            >
              移除
            </AsyncButton>
          </li>
        ))}
      </ul>
      <form
        className="add-row"
        onSubmit={(e) => {
          e.preventDefault();
          const id = pick.trim();
          if (!/^\d{17,20}$/.test(id)) return toast('請選擇成員或貼上 Discord ID', true);
          if (id === me.user.id) return toast('擁有者本來就在名單上', true);
          if (listed.has(id)) return toast('已在名單上', true);
          run(() =>
            save(id, true).then(() => {
              setPick('');
              setReset((n) => n + 1);
            }),
          );
        }}
      >
        <Field label="新增">
          <MemberPicker key={reset} users={cands} onChange={setPick} />
        </Field>
        <button type="submit" className={`btn btn--primary ${busy ? 'is-busy' : ''}`} disabled={busy}>
          新增
        </button>
      </form>
    </Panel>
  );
}

const BUSY_LABEL: Record<string, string> = {
  lock: '排隊（試算表寫入）',
  google: 'Google 過載',
  discord: 'Discord 限流／連不上',
  cooldown: '點太快（抽獎冷卻）',
  'user-limit': '個人操作太頻繁',
  'login-limit': '登入人數上限',
  other: '其他',
};

/** 最近 48 小時，「忙碌」各是什麼原因造成的 */
function BusyStats({ d }: { d: OwnerData }) {
  const rows = d.busyStats || [];
  const keys = Object.keys(BUSY_LABEL).filter((k) => rows.some((r) => r.counts[k]));
  return (
    <Panel title="忙碌統計" desc="最近 48 小時每小時的「忙碌重試」次數與原因。">
      {!rows.length ? (
        <p className="muted">最近 48 小時沒有發生。</p>
      ) : (
        <div className="table-wrap">
          <table className="busy-table">
            <thead>
              <tr>
                <th>時間</th>
                {keys.map((k) => (
                  <th key={k}>{BUSY_LABEL[k]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.hour}>
                  <td>{r.hour}</td>
                  {keys.map((k) => (
                    <td key={k}>{r.counts[k] || ''}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function OwnerLogs({ d }: { d: OwnerData }) {
  const { showError } = useUI();
  const [f, setF] = useState({ eventId: '', group: '', actorId: '' });
  const [page, setPage] = useState<LogPage>(d.logs);
  const [loading, setLoading] = useState(false);
  const eventNames = useMemo(() => Object.fromEntries(d.events.map((e) => [e.id, e.name])), [d.events]);
  const toApi = (x: typeof f) => ({ eventId: x.eventId, actorId: x.actorId, actions: LOG_GROUPS.find((g) => g.key === x.group)?.actions || [] });
  const fetchPage = (x: typeof f, offset: number) => api<LogPage>('logs.list', { eventId: '', filter: toApi(x), offset });

  // 連續換篩選／換頁：只採用最後一次的結果；離開這頁後回來的結果不管
  const seq = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const latest = (n: number) => alive.current && n === seq.current;
  const change = (p: Partial<typeof f>) => {
    const nf = { ...f, ...p };
    setF(nf);
    setLoading(true);
    const n = ++seq.current;
    fetchPage(nf, 0)
      .then((r) => latest(n) && setPage(r))
      .catch((e) => latest(n) && showError(e))
      .finally(() => latest(n) && setLoading(false));
  };
  const turn = (off: number) => {
    const n = ++seq.current;
    setLoading(false);
    return fetchPage(f, off).then((r) => {
      if (latest(n)) setPage(r);
    });
  };

  return (
    <Panel title="全部紀錄" desc="所有活動與全站設定的操作紀錄。">
      <div className="filters">
        <Field label="活動">
          <select value={f.eventId} onChange={(e) => change({ eventId: e.target.value })}>
            <option value="">全部</option>
            <option value="-">不屬於活動（全站設定、登入）</option>
            {d.events.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="類型">
          <select value={f.group} onChange={(e) => change({ group: e.target.value })}>
            <option value="">全部</option>
            {LOG_GROUPS.map((g) => (
              <option key={g.key} value={g.key}>
                {g.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="操作者">
          {/* 空白＝全部；選到人才篩選 */}
          <MemberPicker users={d.users} placeholder="全部（輸入名字篩選）" onChange={(id) => id !== f.actorId && change({ actorId: id })} />
        </Field>
      </div>
      <div className={loading ? 'is-loading' : ''}>
        <LogTable page={page} eventNames={eventNames} onPage={turn} />
      </div>
    </Panel>
  );
}
