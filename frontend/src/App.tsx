import { setCurrentMe } from './lib/session';
import { prefetchStage } from './lib/chunks';
import { ChunkBoundary } from './ui/ChunkBoundary';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { api, getToken, handleOAuthCallback, logoutRemote, onRetryWaiting, setAuthLostHandler } from './api/client';
import type { Me } from './types';
import { guildOf } from './space';
import { GuildPicker } from './ui/GuildPicker';
import { AppUIProvider, useUI } from './ui/AppUI';
import { Masthead } from './pages/Masthead';
import { LoginPage } from './pages/LoginPage';
import { EventListPage } from './pages/EventListPage';
import { EventPage } from './pages/EventPage';
import { SettingsPage } from './pages/SettingsPage';
import { CreateEventPage } from './pages/CreateEventPage';
import { SessionsPage } from './pages/SessionsPage';
import { GrantsPage } from './pages/GrantsPage';
import { Colophon } from './ui/Colophon';
// 管理介面只有管理員會用到，分開載入
const WeatherGallery = import.meta.env.DEV ? lazy(() => import('./dev/WeatherGallery')) : () => null;
const ManagePage = lazy(() => import('./admin/ManagePage').then((m) => ({ default: m.ManagePage })));

type Boot = { kind: 'loading' } | { kind: 'login'; message?: string } | { kind: 'ready'; me: Me };

export function App() {
  return (
    <AppUIProvider>
      <Shell />
    </AppUIProvider>
  );
}

function Shell() {
  const { route, toast, showError } = useUI();
  const [boot, setBoot] = useState<Boot>({ kind: 'loading' });
  // 每次拿 me／登出都換號：慢回來的舊回應不能蓋掉新的（例如登出後又被拉回登入狀態）
  const meSeq = useRef(0);

  useEffect(() => {
    setAuthLostHandler((message) => setBoot({ kind: 'login', message }));
    let cancelled = false;
    const loadMe = () => {
      const n = ++meSeq.current;
      return api<Me>('me')
        .then((me) => {
          if (cancelled || n !== meSeq.current) return;
          setCurrentMe(me);
          setBoot({ kind: 'ready', me });
        })
        .catch((e) => {
          if (cancelled || n !== meSeq.current || /^AUTH_/.test(e.code)) return;
          // 已經在用的人背景重新整理失敗（網路閃一下）：維持現狀，不要踢回登入畫面
          setBoot((b) => (b.kind === 'ready' ? b : { kind: 'login', message: e.message }));
        });
    };

    // 權限變了（例如用掉一次建立權限）：重新拿一次 me，「建立活動」按鈕跟著消失
    window.addEventListener('kuji:reload-me', loadMe);

    handleOAuthCallback().then((r) => {
      if (cancelled || r.kind === 'redirecting') return;
      if (r.kind === 'error') return setBoot({ kind: 'login', message: r.message });
      if (r.kind === 'ok' || getToken()) return void loadMe();
      setBoot({ kind: 'login' });
    });
    return () => {
      cancelled = true;
      window.removeEventListener('kuji:reload-me', loadMe);
    };
  }, []);

  const me = boot.kind === 'ready' ? boot.me : null;

  // 籤筒（three.js，約 1 MB）登入後趁空檔先下載，點進活動時就不用再等
  useEffect(() => {
    if (!me) return;
    const load = prefetchStage;
    if ('requestIdleCallback' in window) {
      const id = requestIdleCallback(load, { timeout: 3000 });
      return () => cancelIdleCallback(id);
    }
    const t = setTimeout(load, 1500);
    return () => clearTimeout(t);
  }, [!!me]); // eslint-disable-line react-hooks/exhaustive-deps

  // 多個公會的人：還沒選過就請他選一次（按「先不選」後這次開啟網站不再問）
  const [pickGuild, setPickGuild] = useState(false);
  const multiGuild = !!me?.guild && me.guild.choices.length > 1;
  useEffect(() => {
    if (multiGuild && !me!.guild!.chosen && !sessionStorage.getItem('kuji_guild_skip')) setPickGuild(true);
  }, [multiGuild, me]);
  // 剛拿到公會身分組：已經自動換成那個公會，告訴他一聲
  const switched = me?.guild?.switched;
  useEffect(() => {
    if (switched) toast(`你已有${guildOf(switched)?.label || '公會'}的身分組，代表公會已換成${guildOf(switched)?.label || '它'}`);
  }, [switched, toast]);
  const choose = async (key: string) => {
    try {
      const r = await api<Pick<Me, 'guild'>>('guild.choose', { key });
      setBoot((b) => (b.kind === 'ready' ? { kind: 'ready', me: { ...b.me, guild: r.guild } } : b));
      setPickGuild(false);
      toast(`之後的抽獎會代表${guildOf(key)?.label || '這個公會'}`);
    } catch (e) {
      showError(e);
    }
  };

  return (
    <>
      <Masthead
        me={me}
        onLogout={() => {
          meSeq.current++;
          logoutRemote();
          setBoot({ kind: 'login' });
        }}
        onPickGuild={() => setPickGuild(true)}
      />
      {pickGuild && me?.guild && (
        <GuildPicker
          info={me.guild}
          onPick={choose}
          onClose={() => {
            sessionStorage.setItem('kuji_guild_skip', '1');
            setPickGuild(false);
          }}
        />
      )}
      <main className="main">
        {boot.kind === 'loading' && <Loading />}
        {boot.kind === 'login' && <LoginPage message={boot.message} />}
        {me && <Routes me={me} route={route} />}
      </main>
      <RetryBanner />
      <Colophon />
    </>
  );
}

function Routes({ me, route }: { me: Me; route: string }) {
  const manage = route.match(/^#\/event\/([A-Za-z0-9-]{1,64})\/manage(?:\/(\w+))?$/);
  if (manage)
    return (
      <ChunkBoundary key={manage[1]}>
        <Suspense fallback={<Loading />}>
          <ManagePage key={manage[1]} eventId={manage[1]} section={manage[2] || 'overview'} me={me} />
        </Suspense>
      </ChunkBoundary>
    );
  const ev = route.match(/^#\/event\/([A-Za-z0-9-]{1,64})(\/preview)?$/);
  if (ev) return <EventPage key={route} eventId={ev[1]} me={me} preview={!!ev[2]} />;
  if (import.meta.env.DEV && route === '#/dev/weather')
    return (
      <Suspense fallback={<Loading />}>
        <WeatherGallery />
      </Suspense>
    );
  const settings = route.match(/^#\/settings(?:\/(\w+))?$/);
  if (settings && me.isOwner) return <SettingsPage me={me} tab={settings[1] || 'defaults'} />;
  if (route === '#/new' && me.canCreateEvents) return <CreateEventPage />;
  if (route === '#/sessions' && me.canManageSessions) return <SessionsPage me={me} />;
  if (route === '#/grants' && me.canGrantCreate) return <GrantsPage />;
  return <EventListPage me={me} />;
}

const RETRY_TEXT: Record<string, string> = {
  lock: '人潮擁擠，自動排隊中…請不要重新整理',
  google: '人潮擁擠，自動排隊中…請不要重新整理',
  OVERLOADED: '人潮擁擠，自動排隊中…請不要重新整理',
  discord: 'Discord 回應較慢，自動重試中…',
  NETWORK: '連線不穩，自動重試中…',
  'user-limit': '操作太頻繁，稍等一下自動繼續…',
  'login-limit': '登入人數多，自動排隊中…',
};

/** 人多時請求會自動排隊重試，這裡告訴使用者「不用重新整理，等一下就好」 */
function RetryBanner() {
  const [st, setSt] = useState({ n: 0, reason: '' });
  useEffect(() => onRetryWaiting((n, reason) => setSt({ n, reason })), []);
  if (!st.n) return null;
  return (
    <div className="retry-banner" role="status">
      <span className="retry-banner__dot" />
      {RETRY_TEXT[st.reason] || RETRY_TEXT.lock}
    </div>
  );
}

export function Loading() {
  return (
    <div className="loading" role="status" aria-label="載入中">
      {/* 小籤箱：籤輪流從洞口跳出來 */}
      <div className="loading__box">
        <span className="loading__ticket" />
        <span className="loading__ticket" />
        <span className="loading__ticket" />
        <span className="loading__front">賞</span>
      </div>
    </div>
  );
}
