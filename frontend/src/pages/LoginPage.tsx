import { startLogin } from '../api/client';
import { CONFIG } from '../config';
import { SPACE } from '../space';

export function LoginPage({ message }: { message?: string }) {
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
        {(message || CONFIG.MAINTENANCE) && <p className="login__msg">{message || CONFIG.MAINTENANCE}</p>}
        <div className="login__stub" aria-hidden="true">
          <span>No.</span>
          <span className="login__stub-num">0001</span>
        </div>
      </div>
    </section>
  );
}
