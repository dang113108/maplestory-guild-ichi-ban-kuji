import { useState } from 'react';
import type { SectionProps } from '../ManagePage';
import type { ExtraDraw, Role } from '../../types';
import { Field, Panel, SaveBar, useDraft } from '../kit';
import { RolePicker } from '../RolePicker';
import { AsyncButton, StatusStamp, useBusy } from '../../ui/controls';
import { MemberPicker } from '../../ui/MemberPicker';
import { useUI } from '../../ui/AppUI';
import { fmtTime } from '../../lib/format';

export function AccessSection({ data, call }: SectionProps) {
  const { ask } = useUI();
  const ev = data.event;
  const closing = !ev.closed;
  // 改成依時間開放後會怎樣（看現在在活動時間的哪一段）
  const now = Date.now();
  const start = new Date(ev.startAt).getTime();
  const end = new Date(ev.endAt).getTime();
  const phase = now < start ? 'before' : now < end ? 'during' : 'after';
  const openText = {
    before: `改成依時間開放後，${fmtTime(ev.startAt)} 自動開始。`,
    during: '現在在活動時間內，改成依時間開放後會立刻開抽。',
    after: '活動時間已過，改成依時間開放也不能抽，要先延後結束時間。',
  }[phase];
  // 立即開放：手動關閉中、或還沒到開始時間（結束時間已過就不行）
  const canOpenNow = phase !== 'after' && (ev.closed || phase === 'before');
  const openNow = async () => {
    const before = Date.now() < new Date(ev.startAt).getTime();
    const msg =
      (ev.testMode ? '目前是測試模式：要等結束測試後，其他人才能抽。\n' : '') +
      (before
        ? `立即開放後${ev.testMode ? '（結束測試後）' : ''}所有人馬上可以抽。\n開始時間會從 ${fmtTime(ev.startAt)} 改成現在。\n此變更會公開在活動頁紀錄。確定？`
        : `解除手動關閉，${ev.testMode ? '結束測試後' : ''}所有人馬上可以抽（開始時間不變）。\n此變更會公開在活動頁紀錄。確定？`);
    const ok = await ask(msg, [{ label: '立即開放', value: true, tone: 'primary' }]);
    if (ok) await call('event.openNow', {}, '已開放');
  };

  // 測試模式：還沒有人抽過才能開；結束時預設清掉測試抽的籤
  const testN = data.draws.length;
  const afterTest = ev.closed
    ? '結束後維持手動關閉。'
    : { before: `結束後照原本時間，${fmtTime(ev.startAt)} 自動開始。`, during: '現在在活動時間內，結束後所有人立刻可以抽。', after: '活動時間已過，結束後也不能抽。' }[phase];
  const startTest = async () => {
    const ok = await ask(
      '開啟測試模式後：\n・只有你和其他管理員能進活動頁、能抽（不檢查身分組，每人抽數照設定）\n・其他人看到的是「尚未開始」，時間到了也不會開放\n・結束測試時可以把測試抽的籤清掉並放回\n確定開啟？',
      [{ label: '開啟測試模式', value: true, tone: 'primary' }],
    );
    if (ok) await call('event.setTestMode', { on: true }, '已開啟測試模式');
  };
  const endTest = async () => {
    const how = await ask(
      testN
        ? `測試期間抽了 ${testN} 張。\n清掉：全部刪除並放回籤池（建議）。\n保留：留下來當正式的抽獎紀錄。\n${afterTest}`
        : `結束測試模式？\n${afterTest}`,
      testN
        ? [
            { label: `清掉 ${testN} 張並結束`, value: 'clear', tone: 'primary' },
            { label: '保留並結束', value: 'keep' },
          ]
        : [{ label: '結束測試', value: 'clear', tone: 'primary' }],
    );
    if (how) await call('event.setTestMode', { on: false, clear: how === 'clear' }, how === 'clear' && testN ? `已清掉 ${testN} 張並結束測試` : '已結束測試模式');
  };

  return (
    <>
      <Panel title="測試模式" desc="正式開放前，先讓管理員實際抽抽看；其他人看到的是「尚未開始」。">
        {ev.testMode ? (
          <div className="closed-alert test-alert" role="alert">
            <b>測試模式中：只有管理員能進活動頁、能抽</b>
            <span>
              目前測試抽了 {testN} 張。{afterTest}
            </span>
          </div>
        ) : null}
        <div className="toggle-card">
          <span className="toggle-card__text">
            {ev.testMode
              ? '時間到了也不會開放，要結束測試才會照設定開放。'
              : testN
                ? '已經有人抽過，不能再開測試模式（測試的籤會跟正式的混在一起）。'
                : phase === 'after'
                  ? '活動時間已過，要先延後結束時間。'
                  : '只有管理員能進、能抽，結束時預設把測試抽的籤清掉並放回。'}
          </span>
          <span className="toggle-card__actions">
            {ev.testMode ? (
              <AsyncButton tone="primary" onClick={endTest}>
                結束測試
              </AsyncButton>
            ) : (
              <AsyncButton disabled={!!testN || phase === 'after'} onClick={startTest}>
                開啟測試模式
              </AsyncButton>
            )}
          </span>
        </div>
      </Panel>
      <Panel title="活動開關" desc={ev.testMode ? '測試模式中：這裡的設定要等結束測試後才生效。' : '關閉後可查看、不能抽。'}>
        {ev.closed && (
          <div className="closed-alert" role="alert">
            <b>手動關閉中：時間到了也不會自動開放</b>
            <span>{openText}</span>
          </div>
        )}
        <div className="toggle-card">
          <div>
            <StatusStamp status={ev.status} />
            <span className="toggle-card__text">
              {ev.closed ? '手動關閉中' : `依活動時間開放：${fmtTime(ev.startAt)} ～ ${fmtTime(ev.endAt)}`}
            </span>
          </div>
          <span className="toggle-card__actions">
            {canOpenNow && (
              <AsyncButton tone="primary" onClick={openNow}>
                立即開放
              </AsyncButton>
            )}
            <AsyncButton
            tone={closing ? 'danger' : canOpenNow ? undefined : 'primary'}
            onClick={async () => {
              const ok = await ask(closing ? '關閉後只能看結果、不能抽獎，時間到了也不會自動開放。確定關閉？' : `${openText}確定？`, [
                { label: closing ? '關閉活動' : '依時間開放', value: true, tone: closing ? 'danger' : 'primary' },
              ]);
              if (ok) await call('event.setClosed', { closed: closing }, closing ? '已關閉活動' : phase === 'during' ? '已開放' : '已改成依時間開放');
            }}
          >
            {closing ? '手動關閉活動' : '改成依時間開放'}
          </AsyncButton>
          </span>
        </div>
      </Panel>
      <RolesPanel {...{ data, call }} />
      <DrawsPanel {...{ data, call }} />
    </>
  );
}

/** 加抽名單的一列：可直接填數字，或 +1／−1 */
function ExtraRow({ x, base, grant }: { x: ExtraDraw; base: number; grant: (id: string, name: string, v: number) => Promise<boolean> }) {
  const [v, setV] = useState(String(x.extra));
  const name = x.name || x.discordId;
  const n = Number(v);
  const valid = v !== '' && Number.isInteger(n) && n >= -100 && n <= 100;
  const changed = valid && n !== x.extra;
  return (
    <li className="extra-row">
      <span>
        {name}
        <span className="muted small">
          {' '}
          已抽 {x.used} / {x.quota}
        </span>
      </span>
      <span className="draws-actions">
        <AsyncButton small disabled={base + x.extra <= 0} onClick={() => grant(x.discordId, name, x.extra - 1)}>
          −1
        </AsyncButton>
        <label className="extra-row__input">
          <span>加</span>
          <input
            type="number"
            min={-100}
            max={100}
            value={v}
            aria-label={`${name} 加幾抽`}
            onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && changed) {
                e.preventDefault();
                void grant(x.discordId, name, n).then((ok) => !ok && setV(String(x.extra)));
              }
            }}
          />
          <span>抽</span>
        </label>
        <AsyncButton small onClick={() => grant(x.discordId, name, x.extra + 1)}>
          +1
        </AsyncButton>
        {changed && (
          <AsyncButton small tone="primary" onClick={() => grant(x.discordId, name, n).then((ok) => !ok && setV(String(x.extra)))}>
            設定
          </AsyncButton>
        )}
        <AsyncButton small tone="danger" onClick={() => grant(x.discordId, name, 0)}>
          取消
        </AsyncButton>
      </span>
    </li>
  );
}

/** 抽數：全體每人幾抽 ＋ 個人加抽。都會寫進公開紀錄 */
function DrawsPanel({ data, call }: Pick<SectionProps, 'data' | 'call'>) {
  const { ask } = useUI();
  const ev = data.event;
  const base = ev.drawsPerUser ?? 1;
  const [n, setN] = useState(String(base));
  const [who, setWho] = useState('');
  const [resetKey, setResetKey] = useState(0);
  const [extra, setExtra] = useState('1');
  const [busy, run] = useBusy();
  const list = data.extraDraws || [];
  const users = (data.users || []).filter((u) => !list.some((x) => x.discordId === u.discordId));
  const target = who;

  const saveBase = async () => {
    const v = Number(n);
    if (v === base) return;
    const ok = await ask(`每人可抽次數改成 ${v} 次？\n此變更會公開在活動頁紀錄。`, [{ label: '確定', value: true, tone: 'primary' }]);
    if (ok) await call('event.setDrawsPerUser', { n: v }, '已更新抽數');
  };
  const grant = async (discordId: string, name: string, v: number) => {
    const before = list.find((x) => x.discordId === discordId)?.extra ?? 0;
    const s = (k: number) => (k > 0 ? `+${k}` : String(k));
    const msg = v === 0 ? `取消「${name}」的加抽？` : `「${name}」加抽 ${before ? `${s(before)} → ` : ''}${s(v)}（共 ${Math.max(0, base + v)} 抽）？`;
    const ok = await ask(`${msg}\n此變更會公開在活動頁紀錄。`, [{ label: '確定', value: true, tone: 'primary' }]);
    if (ok) await call('draws.grant', { discordId, n: v, name }, '已更新加抽');
    return !!ok;
  };

  return (
    <Panel title="抽數" desc="設定每人基本抽數與個人加抽，變更會公開。">
      <div className="draws-base">
        <Field label="每人可抽次數">
          <input type="number" min={0} max={100} value={n} onChange={(e) => setN(e.target.value)} />
        </Field>
        <AsyncButton tone="primary" disabled={String(base) === n || n === ''} onClick={saveBase}>
          儲存
        </AsyncButton>
      </div>

      <h3 className="draws-sub">個人加抽</h3>
      {list.length ? (
        <ul className="role-list">
          {list.map((x) => (
            <ExtraRow key={`${x.discordId}:${x.extra}`} x={x} base={base} grant={grant} />
          ))}
        </ul>
      ) : (
        <p className="muted small">目前沒有人加抽。</p>
      )}
      <form
        className="add-row"
        onSubmit={(e) => {
          e.preventDefault();
          const v = Number(extra);
          if (!target || !v) return;
          // 已經在加抽名單上的人（貼 ID 進來的）也用名單上的名字
          const name = users.find((u) => u.discordId === target)?.name || list.find((x) => x.discordId === target)?.name || target;
          run(async () => {
            if (await grant(target, name, v)) {
              setWho('');
              setResetKey((k) => k + 1);
              setExtra('1');
            }
          });
        }}
      >
        <Field label="成員">
          <MemberPicker key={resetKey} users={users} onChange={setWho} />
        </Field>
        <Field label="加幾抽">
          <input type="number" min={-100} max={100} value={extra} onChange={(e) => setExtra(e.target.value)} />
        </Field>
        <button type="submit" className={`btn btn--primary ${busy ? 'is-busy' : ''}`} disabled={busy || !target || !Number(extra)}>
          加抽
        </button>
      </form>
    </Panel>
  );
}

function RolesPanel({ data, call }: Pick<SectionProps, 'data' | 'call'>) {
  const ev = data.event;
  const { draft, patch, isDirty, reset } = useDraft({ roles: ev.allowedRoles, showToAll: ev.showToAll }, 'roles', '可參加的身分組');
  const [busy, run] = useBusy();
  const save = () => run(() => call('event.setRoles', { roles: draft.roles, showToAll: draft.showToAll }, '已儲存身分組設定', 'roles'));

  return (
    <Panel title="可參加的身分組" desc={draft.roles.length ? '有任一身分組即可參加。' : '未設定：所有成員可參加。'}>
      <RolePicker roles={draft.roles} onChange={(roles) => patch({ roles })} guildRoles={data.guildRoles} savedRoles={data.savedRoles} eventId={ev.id} />
      <VisibilityCheck roles={draft.roles} value={draft.showToAll} onChange={(showToAll) => patch({ showToAll })} />
      <SaveBar show={isDirty} busy={busy} onSave={save} onDiscard={reset} label="儲存身分組設定" />
    </Panel>
  );
}

/** 沒有身分組的成員：看得到但不能抽／完全看不到 */
export function VisibilityCheck({ roles, value, onChange }: { roles: Role[]; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className={`check vis-check ${roles.length ? '' : 'is-off'}`}>
      <input type="checkbox" checked={value} disabled={!roles.length} onChange={(e) => onChange(e.target.checked)} />
      <span>
        沒有身分組的成員也看得到活動（但不能抽）
        <small className="muted">{!roles.length ? '設定身分組後才有作用' : value ? '' : '目前：完全看不到'}</small>
      </span>
    </label>
  );
}