import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { SectionProps } from '../ManagePage';
import { Panel, SaveBar, useDraft } from '../kit';
import { useBusy } from '../../ui/controls';
import { useUI } from '../../ui/AppUI';
import { ASSET_SPECS, promptFor, type AssetSpec, type Theme, type ThemeKey } from '../../theme/spec';
import { drawDefaultNet, drawDefaultTicket, drawFlatGuide, drawNetGuide, probeWebglImage } from '../../event/stage/textures';
import { safeImg } from '../../lib/format';

const KujiStage = lazy(() => import('../../event/stage/KujiStage'));

const ALL_KEYS = ASSET_SPECS.map((s) => s.key);
function normalize(t: Theme | undefined): Record<ThemeKey, string> {
  return Object.fromEntries(ALL_KEYS.map((k) => [k, t?.[k] || ''])) as Record<ThemeKey, string>;
}

function download(canvas: HTMLCanvasElement, filename: string) {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }, 'image/png');
}

/**
 * 外觀：每個活動可以換掉籤箱、籤、封條、海報標題、中獎牆。
 * 每個部位都提供尺寸規格、範本圖與給 AI 的提示詞；沒設定的部位用預設風格。
 */
export function LookSection({ data, call }: SectionProps) {
  const ev = data.event;
  const { draft, patch, isDirty, reset } = useDraft(normalize(ev.theme), 'look', '外觀');
  const [busy, run] = useBusy();
  const save = () => run(() => call('event.setTheme', { theme: draft }, '已儲存外觀', 'look'));

  return (
    <>
      <Panel
        title="外觀"
        desc="每個部位都可以換成自己的圖，沒設定的部位會使用預設風格。下載規格範本、複製提示詞，交給 AI 或設計師產圖，再把圖片網址貼回來。"
      >
        <ol className="look-steps">
          <li>
            <b>下載範本</b>：範本圖標出每一面的位置與尺寸
          </li>
          <li>
            <b>複製提示詞</b>：連同範本一起丟給 AI 生圖
          </li>
          <li>
            <b>上傳到圖床</b>：建議 imgur，3D 用的圖需要允許跨網域讀取
          </li>
          <li>
            <b>貼上網址並儲存</b>：上方預覽會即時更新
          </li>
        </ol>
      </Panel>

      <Panel title="籤箱預覽" desc="拖曳轉動、按「搖一搖」看看效果。這裡點籤不會抽獎。">
        <div className="look-preview">
          <Suspense fallback={<div className="stage stage--loading" />}>
            <KujiStage count={36} title={ev.name} theme={{ boxNet: draft.boxNet, ticket: draft.ticket }} onPick={async () => false} onArrived={() => {}} hint="預覽：點籤不會抽獎" />
          </Suspense>
        </div>
      </Panel>

      {ASSET_SPECS.map((spec) => (
        <AssetCard key={spec.key} spec={spec} eventName={ev.name} prizes={data.prizes} value={draft[spec.key]} onChange={(v) => patch({ [spec.key]: v } as Partial<Record<ThemeKey, string>>)} />
      ))}

      <SaveBar show={isDirty} busy={busy} onSave={save} onDiscard={reset} label="儲存外觀" />
    </>
  );
}

type Probe = { state: 'idle' } | { state: 'checking' } | { state: 'ok'; width: number; height: number } | { state: 'cors' } | { state: 'broken' };

function AssetCard({ spec, eventName, prizes, value, onChange }: { spec: AssetSpec; eventName: string; prizes: { tier: string; name: string }[]; value: string; onChange: (v: string) => void }) {
  const { toast } = useUI();
  const [probe, setProbe] = useState<Probe>({ state: 'idle' });
  const url = safeImg(value);

  // 網址變了就檢查：能不能載入、3D 能不能用、尺寸比例對不對
  useEffect(() => {
    if (!url) return setProbe({ state: 'idle' });
    let alive = true;
    setProbe({ state: 'checking' });
    const t = setTimeout(async () => {
      if (spec.webgl) {
        const r = await probeWebglImage(url);
        if (!alive) return;
        if (r.ok) return setProbe({ state: 'ok', width: r.width!, height: r.height! });
      }
      // 不需要 3D 的部位，或 3D 不能用時：用一般方式載入看看
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.onload = () => alive && setProbe(spec.webgl ? { state: 'cors' } : { state: 'ok', width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => alive && setProbe({ state: 'broken' });
      img.src = url;
    }, 450);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [url, spec.webgl]);

  const defaultThumb = useMemo(() => {
    if (spec.key === 'boxNet') return drawDefaultNet(eventName, 0.25).toDataURL('image/png');
    if (spec.key === 'ticket') return drawDefaultTicket(0.5).toDataURL('image/png');
    return '';
  }, [spec.key, eventName]);

  const ratioOff = probe.state === 'ok' && Math.abs(probe.width / probe.height - spec.width / spec.height) > 0.02;

  return (
    <section className="asset">
      <div className={`asset__thumb asset__thumb--${spec.key}`}>
        {url ? <img src={url} alt="" referrerPolicy="no-referrer" /> : defaultThumb ? <img src={defaultThumb} alt="" /> : <span className={`asset__default asset__default--${spec.key}`}>預設風格</span>}
        <span className={`asset__flag ${url ? 'is-custom' : ''}`}>{url ? '自訂' : '預設'}</span>
      </div>

      <div className="asset__body">
        <header className="asset__head">
          <h3>{spec.label}</h3>
          <span className="muted small">{spec.where}</span>
        </header>
        <dl className="asset__spec">
          <dt>尺寸</dt>
          <dd>
            {spec.width} × {spec.height} px
          </dd>
          <dt>格式</dt>
          <dd>{spec.format}</dd>
        </dl>
        <ul className="asset__notes">
          {spec.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>

        <div className="asset__tools">
          <button className="btn btn--small" onClick={() => download(spec.key === 'boxNet' ? drawNetGuide() : drawFlatGuide(spec), `${spec.key}-範本-${spec.width}x${spec.height}.png`)}>
            下載規格範本
          </button>
          {(spec.key === 'boxNet' || spec.key === 'ticket') && (
            <button className="btn btn--small" onClick={() => download(spec.key === 'boxNet' ? drawDefaultNet(eventName, 1) : drawDefaultTicket(1), `${spec.key}-預設圖.png`)}>
              下載預設圖
            </button>
          )}
          <button
            className="btn btn--small"
            onClick={() =>
              navigator.clipboard
                .writeText(promptFor(spec, eventName, prizes))
                .then(() => toast('已複製提示詞，記得把範本圖一起附上'))
                .catch(() => toast('無法存取剪貼簿', true))
            }
          >
            複製 AI 提示詞
          </button>
        </div>

        <label className="field">
          <span className="field__label">圖片網址</span>
          <span className="asset__url">
            <input type="url" value={value} maxLength={500} placeholder="https://（留空 = 使用預設風格）" onChange={(e) => onChange(e.target.value.trim())} />
            {value && (
              <button type="button" className="btn btn--small btn--ghost" onClick={() => onChange('')}>
                改回預設
              </button>
            )}
          </span>
        </label>
        <ProbeLine probe={probe} webgl={!!spec.webgl} ratioOff={ratioOff} spec={spec} invalid={!!value && !url} />
      </div>
    </section>
  );
}

function ProbeLine({ probe, webgl, ratioOff, spec, invalid }: { probe: Probe; webgl: boolean; ratioOff: boolean; spec: AssetSpec; invalid: boolean }) {
  if (invalid) return <p className="probe probe--bad">網址必須是 https 開頭</p>;
  switch (probe.state) {
    case 'checking':
      return <p className="probe">檢查圖片中…</p>;
    case 'broken':
      return <p className="probe probe--bad">讀不到這張圖，請確認網址是圖片本身（通常以 .png / .jpg 結尾）</p>;
    case 'cors':
      return <p className="probe probe--bad">圖片可以開啟，但這個圖床不允許跨網域讀取，3D 無法使用（會顯示預設風格）。建議改用 imgur。</p>;
    case 'ok':
      return (
        <p className={`probe ${ratioOff ? 'probe--warn' : 'probe--ok'}`}>
          {probe.width} × {probe.height} px{webgl ? '・可用於 3D' : ''}
          {ratioOff && `・比例和規格（${spec.width}×${spec.height}）不同，圖會被拉伸`}
        </p>
      );
    default:
      return null;
  }
}
