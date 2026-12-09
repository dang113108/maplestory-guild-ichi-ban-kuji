import { startLogin } from '../api/client';
import { CONFIG } from '../config';
import { IS_APP, SPACE } from '../space';

export function LoginPage({ message }: { message?: string }) {
  const notice = IS_APP ? CONFIG.MAINTENANCE_APP : CONFIG.MAINTENANCE;
  return (
    <section className="login">
      <div className="login__poster paper">
        <p className="login__kicker">會員限定・公開抽獎</p>
        <h1 className="login__title misprint" style={{ '--chars': Math.max(3, [...SPACE.name].length) } as React.CSSProperties}>
          {SPACE.name}
          <br />
          一番賞
        </h1>
        <button className="btn btn--discord btn--big" onClick={() => startLogin(false)}>
          使用 Discord 登入
        </button>
        {(message || notice) && <p className="login__msg">{message || notice}</p>}
        <div className="login__stub" aria-hidden="true">
          <span>No.</span>
          <span className="login__stub-num">0001</span>
        </div>
      </div>
    </section>
  );
}
