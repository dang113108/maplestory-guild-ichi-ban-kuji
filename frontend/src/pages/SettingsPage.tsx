import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import type { LogPage, Me, OwnerData } from '../types';
import { useUI } from '../ui/AppUI';
import { AsyncButton, PermTag, useBusy } from '../ui/controls';
import { Loading } from '../App';
import { Field, Panel, SaveBar, useDraft, Workspace, type NavItem } from '../admin/kit';
import { EventFields, type EventForm } from '../admin/EventFields';
import { AdminEditor } from '../admin/AdminEditor';
import { LogTable } from '../admin/LogTable';
import { LOG_GROUPS } from '../lib/logText';
import { fromLocalInput } from '../lib/format';

type Tab = 'create' | 'defaults' | 'sessionAdmins' | 'logs';
const TABS: { key: Tab; label: string; group: string }[] = [
  { key: 'create', label: '建立活動', group: '活動' },
  { key: 'defaults', label: '預設管理員', group: '權限' },
  { key: 'sessionAdmins', label: '登入管理員', group: '權限' },
  { key: 'logs', label: '全部紀錄', group: '紀錄' },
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
      {active.key === 'create' && <CreateEvent />}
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
      {active.key === 'sessionAdmins' && <SessionAdmins d={d} me={me} onData={setD} />}
      {active.key === 'logs' && <OwnerLogs d={d} />}
    </Workspace>
  );
}

function CreateEvent() {
  const { toast, clearDirty } = useUI();
  const empty: EventForm = { name: '', coverUrl: '', startAt: '', endAt: '', description: '' };
  const { draft, patch, isDirty, reset } = useDraft(empty, 'create', '建立活動');
  const [busy, run] = useBusy();
  const submit = () =>
    run(async () => {
      const r = await api<{ eventId: string }>('event.create', { ...draft, startAt: fromLocalInput(draft.startAt), endAt: fromLocalInput(draft.endAt) });
      clearDirty();
      toast('已建立活動，接著設定獎品吧');
      location.hash = `#/event/${r.eventId}/manage/prizes`;
    });
  return (
    <Panel title="建立活動" desc="新活動建立後是關閉狀態，並自動加入預設管理員。設定好獎品與參加資格後再開放。">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <EventFields v={draft} onChange={patch} />
        <div className="form-actions">
          <button type="submit" className={`btn btn--primary ${busy ? 'is-busy' : ''}`} disabled={busy}>
            建立活動
          </button>
        </div>
      </form>
      <SaveBar show={isDirty} busy={busy} onSave={submit} onDiscard={reset} label="建立活動" />
    </Panel>
  );
}

function SessionAdmins({ d, me, onData }: { d: OwnerData; me: Me; onData: (d: OwnerData) => void }) {
  const { ask, toast } = useUI();
  const [pick, setPick] = useState('');
  const [busy, run] = useBusy();
  const listed = new Set(d.sessionAdmins.map((a) => a.discordId));
  const cands = d.users.filter((u) => !listed.has(u.discordId) && u.discordId !== me.user.id);
  const save = async (discordId: string, enabled: boolean) => {
    onData(await api<OwnerData>('sessionAdmin.save', { discordId, enabled }));
    toast('已更新登入管理員');
  };
  return (
    <Panel title="登入管理員" desc="可以在「登入管理」頁撤銷其他成員的登入（擁有者的登入除外）。">
      <ul className="role-list">
        <li>
          <span>
            {me.user.name} <PermTag kind="owner" />
          </span>
          <span className="muted small">固定</span>
        </li>
        {d.sessionAdmins.map((a) => (
          <li key={a.discordId}>
            <span>
              {a.name || a.discordId} <span className="muted small">{a.discordId}</span>
            </span>
            <AsyncButton
              small
              tone="danger"
              onClick={async () => {
                if (await ask(`確定移除「${a.name}」的登入管理權限？`, [{ label: '移除', value: true, tone: 'danger' }])) await save(a.discordId, false);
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
          if (pick) run(() => save(pick, true).then(() => setPick('')));
        }}
      >
        <Field label="新增成員（需要登入過一次）">
          <select value={pick} onChange={(e) => setPick(e.target.value)} required>
            <option value="">{cands.length ? '— 選擇成員 —' : '沒有可新增的成員'}</option>
            {cands.map((u) => (
              <option key={u.discordId} value={u.discordId}>
                {u.name} (@{u.username})
              </option>
            ))}
          </select>
        </Field>
        <button type="submit" className={`btn btn--primary ${busy ? 'is-busy' : ''}`} disabled={busy}>
          新增
        </button>
      </form>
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

  const change = (p: Partial<typeof f>) => {
    const nf = { ...f, ...p };
    setF(nf);
    setLoading(true);
    fetchPage(nf, 0)
      .then(setPage)
      .catch(showError)
      .finally(() => setLoading(false));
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
          <select value={f.actorId} onChange={(e) => change({ actorId: e.target.value })}>
            <option value="">全部</option>
            {d.users.map((u) => (
              <option key={u.discordId} value={u.discordId}>
                {u.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className={loading ? 'is-loading' : ''}>
        <LogTable page={page} eventNames={eventNames} onPage={(off) => fetchPage(f, off).then(setPage)} />
      </div>
    </Panel>
  );
}
