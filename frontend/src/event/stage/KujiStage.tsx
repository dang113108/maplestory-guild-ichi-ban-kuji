import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { ContactShadows } from '@react-three/drei';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { BOX, KujiSim, MAX_SIM, TICKET } from './physics';
import { makeStageTextures, stageMark, type StageTextures } from './textures';
import { PAINT } from '../../space';
import { safeImg } from '../../lib/format';
import type { Theme, ThemeKey } from '../../theme/spec';

/* ------------------------------------------------------------------ */
/* 3D 籤箱：拖曳轉動、搖一搖、點一張籤抽出來。                            */
/* 抽出哪一張只是演出，結果由後端決定（每張機率相同）。                     */
/* ------------------------------------------------------------------ */

export interface KujiStageProps {
  /** 實際剩餘張數 */
  count: number;
  title: string;
  /** 使用者點了一張籤：回傳 true 才把籤抽出來（例如確認視窗按了確定） */
  onPick: () => Promise<boolean>;
  /** 籤飛到眼前、動畫結束 */
  onArrived: () => void;
  /** 活動自訂外觀（籤箱展開圖、籤面） */
  theme?: Theme;
  /** 畫面下方的說明文字 */
  hint?: string;
  /** 自訂圖載入失敗時通知（管理員預覽用） */
  onTextureFail?: (keys: ThemeKey[]) => void;
}

interface Control {
  /** 畫面只在有東西在動時才畫（frameloop="demand"）：操作時叫它要下一幀 */
  invalidate?: () => void;
  yaw: number;
  pitch: number;
  yawV: number;
  pitchV: number;
  tYaw: number;
  tPitch: number;
  dragging: boolean;
  shakeAt: number;
  releasedAt: number;
  /** 閒置提示：上次自己晃的時間；touched 之後就不再晃 */
  nudgeAt: number;
  /** 計時器要求晃一下（下一幀真的開始晃時才記時間、算次數） */
  nudgeAsk: boolean;
  /** 已經晃了幾次 */
  nudges: number;
  touched: boolean;
  /** 籤箱在畫面內（捲出畫面就不晃、不畫） */
  visible: boolean;
  /** 剛捲回畫面：下一幀重新給物理 1.5 秒落定（捲走時中斷的） */
  woke: boolean;
}

function disposeTextures(t: StageTextures) {
  for (const x of Object.values(t.faces)) x.dispose();
  t.ticket.dispose();
}


const mark = stageMark;

export default function KujiStage({ count, title, onPick, onArrived, theme, hint, onTextureFail }: KujiStageProps) {
  const [tex, setTex] = useState<StageTextures | null>(null);
  useEffect(() => mark('stageMount'), []);
  // 3D 畫布要先量到自己的大小才會建立，平常靠瀏覽器的 ResizeObserver 通知；
  // 強制重新整理（Ctrl+Shift+R）後瀏覽器有時不送這個通知，畫布就一直沒建立、卡在「準備中」，要切分頁才醒。
  // 還沒建立就每 0.25 秒發一次 resize 事件（量測元件也聽這個，會直接重新量），建立了就停
  const created = useRef(false);
  useEffect(() => {
    let n = 0;
    const id = window.setInterval(() => {
      if (created.current || ++n > 120) return clearInterval(id);
      mark('kick'); // 最後一次補發的時間
      window.dispatchEvent(new Event('resize'));
    }, 250);
    return () => clearInterval(id);
  }, []);
  // 貼好圖的籤箱真的畫出第一個畫面了（材質好了之後，上傳到顯示卡可能還要一段時間）
  const [shown, setShown] = useState(false);
  // 目前在用的材質（不靠 render 更新）：換圖時釋放舊的、卸載時釋放這份
  const texRef = useRef<StageTextures | null>(null);
  useEffect(
    () => () => {
      if (texRef.current) disposeTextures(texRef.current);
      texRef.current = null;
    },
    [],
  );
  const control = useRef<Control>({ yaw: 0, pitch: 0, yawV: 0, pitchV: 0, tYaw: 0, tPitch: 0, dragging: false, shakeAt: -1, releasedAt: -1, nudgeAt: -100, nudgeAsk: false, nudges: 0, touched: false, visible: true, woke: false });
  // 籤箱捲出畫面：閒置提示不晃（晃一次要連畫 2 秒多、算物理，手機上很吃效能）
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    // 一次可能收到好幾筆（快速捲過去），最後一筆才是現在的狀態
    const io = new IntersectionObserver((es) => {
      const c = control.current;
      c.visible = es[es.length - 1].isIntersecting;
      // 捲回畫面：捲走前還沒停下來的轉動、物理接著畫完
      if (c.visible) {
        c.woke = true;
        c.invalidate?.();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const drag = useRef<{ x: number; y: number; id: number; moved: boolean } | null>(null);
  const boxNet = safeImg(theme?.boxNet);
  const ticketUrl = safeImg(theme?.ticket);
  const stageBg = safeImg(theme?.stageBg);
  const failRef = useRef(onTextureFail);
  failRef.current = onTextureFail;

  useEffect(() => {
    // 換圖時保留舊的籤箱，新的好了再換（後台外觀預覽打字時才不會一直閃）
    let alive = true;
    mark('texStart');
    makeStageTextures(title, { boxNet, ticket: ticketUrl })
      // 自訂圖出任何錯都退回預設籤箱，不要一直停在「準備中」
      .catch(() => makeStageTextures(title, {}).then((t) => ({ ...t, failed: [boxNet && 'boxNet', ticketUrl && 'ticket'].filter(Boolean) as StageTextures['failed'] })))
      .then((t) => {
        mark('texDone' + (t.failed.length ? ' failed=' + t.failed.join(',') : ''));
        if (!alive) return disposeTextures(t);
        // 換圖（後台預覽打字時）：舊的材質從顯示卡釋放
        const old = texRef.current;
        texRef.current = t;
        setTex(t);
        if (old && old !== t) setTimeout(() => disposeTextures(old), 0);
        failRef.current?.(t.failed);
      })
      .catch((e) => console.error('[stage] textures', e));
    return () => {
      alive = false;
    };
  }, [title, boxNet, ticketUrl]);

  const shake = () => {
    control.current.touched = true;
    control.current.shakeAt = performance.now() / 1000;
    control.current.invalidate?.();
  };

  return (
    <div
      ref={rootRef}
      className={'stage' + (stageBg ? ' stage--custom' : '')}
      style={stageBg ? { backgroundImage: `url("${stageBg}")`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}
    >
      <div
        className="stage__canvas"
        onPointerDown={(e) => {
          if (!shown) return; // 還在準備：不能轉
          control.current.touched = true;
          control.current.invalidate?.();
          drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          if (!d.moved && Math.hypot(dx, dy) < 5) return;
          if (!d.moved) {
            d.moved = true;
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            control.current.dragging = true;
          }
          const c = control.current;
          c.tYaw += dx * 0.009;
          c.tPitch = Math.max(-1.0, Math.min(1.0, c.tPitch + dy * 0.008));
          d.x = e.clientX;
          d.y = e.clientY;
          c.invalidate?.();
        }}
        onPointerUp={() => {
          drag.current = null;
          const c = control.current;
          c.dragging = false;
          // 放開後停在原本的角度，閒置一下才慢慢回到正面（見 useFrame）
          c.releasedAt = performance.now() / 1000;
          c.invalidate?.();
        }}
        onPointerCancel={() => {
          // 被系統手勢打斷：跟放開一樣，之後慢慢回正
          drag.current = null;
          const c = control.current;
          c.dragging = false;
          c.releasedAt = performance.now() / 1000;
          c.invalidate?.();
        }}
      >
        <Canvas onCreated={() => {
          created.current = true;
          mark('canvas');
        }}
          // 不跟著頁面捲動重新量位置：預設每次捲動都會更新畫布位置、整個場景重畫一次（含物理），手機捲動會卡。
          // 點擊判定用的是滑鼠在畫布內的座標，不需要畫布在頁面上的位置
          resize={{ scroll: false }}
          frameloop="demand" dpr={[1, 1.75]} camera={{ position: [0, 1.45, 5], fov: 36 }} gl={{ antialias: true, alpha: true }}>
          <Scene count={count} tex={tex} control={control} onPick={onPick} onArrived={onArrived} onShown={() => setShown(true)} />
        </Canvas>
        {/* 字型、自訂圖還在載：先告訴大家在準備，不要留一片空白 */}
        {!shown && <div className="stage__wait">籤箱準備中…</div>}
      </div>
      <div className="stage__bar">
        <span className="stage__hint">{hint || '拖曳轉動籤箱・點一張籤抽出來'}</span>
        <button className="btn btn--small" onClick={shake} disabled={!shown}>
          搖一搖
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

const tmpObj = new THREE.Object3D();
const REDUCE_MOTION = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const UP_G = new THREE.Vector3(0, -9.82, 0);
const RX90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

interface Flight {
  t0: number;
  from: THREE.Vector3;
  fromQ: THREE.Quaternion;
  via: THREE.Vector3;
  done: boolean;
}

function Scene({
  count,
  tex,
  control,
  onPick,
  onArrived,
  onShown,
}: {
  count: number;
  tex: StageTextures | null;
  control: React.MutableRefObject<Control>;
  onPick: () => Promise<boolean>;
  onArrived: () => void;
  onShown: () => void;
}) {
  const { camera, size, clock, invalidate } = useThree();
  // 沒東西在動就不畫（省電、手機不發燙）；外面的操作透過 control.invalidate 叫醒
  useEffect(() => {
    mark('sceneMount');
    control.current.invalidate = invalidate;
    // 閒置提示每 7 秒晃一下；晃 5 次還沒人碰就不再晃。
    // 只由這個計時器要求晃（其他原因重畫時不會順便晃），分頁在背景或籤箱不在畫面內就跳過。
    // 次數在下一幀真的開始晃時才算（手機剛載入很卡時，要求了卻沒畫到，不會白白用掉次數）
    // 第一次在出現後約 3 秒（跟以前一樣），之後每 7 秒
    let id = 0;
    const ask = () => {
      const c = control.current;
      if (c.touched || c.nudges >= 5) return clearInterval(id);
      if (document.hidden || !c.visible || REDUCE_MOTION) return;
      c.nudgeAsk = true;
      invalidate();
    };
    const first = window.setTimeout(() => {
      ask();
      id = window.setInterval(ask, 7200);
    }, 3000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [invalidate, control]);
  const group = useRef<THREE.Group>(null!);
  const inst = useRef<THREE.InstancedMesh>(null!);
  const flyMesh = useRef<THREE.Mesh>(null!);
  const sim = useMemo(() => new KujiSim(count), []); // eslint-disable-line react-hooks/exhaustive-deps
  const hovered = useRef<number>(-1);
  const busy = useRef(false);
  const flight = useRef<Flight | null>(null);
  const quietSince = useRef(performance.now() / 1000);

  // 開場先把籤落定：用計時器分段算（每段最多 12 毫秒），不靠畫面幀數。
  // 瀏覽器在分頁沒有互動、被擋住或省電時會把畫面限速到每秒 1～2 幀，靠幀數的話要等好幾十秒
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    let id = 0;
    const run = () => {
      if (sim.settleSome(12)) {
        mark('settled');
        setSettled(true);
      }
      else id = window.setTimeout(run, 0);
    };
    id = window.setTimeout(run, 0);
    return () => clearTimeout(id);
  }, [sim]);
  // 材質＋落定都好了：等兩幀（把圖上傳到顯示卡）再拿掉「準備中」；畫面被限速時最多等 0.4 秒
  useEffect(() => {
    if (!tex || !settled) return;
    let done = false;
    mark('ready');
    const fire = () => {
      if (done) return;
      done = true;
      mark('shown');
      onShown();
    };
    invalidate();
    const raf = requestAnimationFrame(() => requestAnimationFrame(fire));
    const t = window.setTimeout(fire, 400);
    return () => {
      done = true; // 兩層 rAF 的內層取消不到，用旗標擋
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [tex, settled]); // eslint-disable-line react-hooks/exhaustive-deps

  // 實際剩餘張數變動 → 增減籤
  useEffect(() => {
    if (!busy.current) sim.setCount(count);
    invalidate();
  }, [count, sim, invalidate]);

  // 窄螢幕把鏡頭拉遠
  useEffect(() => {
    const narrow = size.width / size.height < 1;
    camera.position.set(0, narrow ? 1.8 : 1.45, narrow ? 6.6 : 5);
    camera.lookAt(0, -0.05, 0);
  }, [size, camera]);

  // 籤的外觀：每張顏色略有不同
  useEffect(() => {
    const m = inst.current;
    const tints = ['#ffffff', '#fff4e4', '#ffeede', '#f7f1e6', '#fff9f0'];
    const c = new THREE.Color();
    for (let i = 0; i < MAX_SIM; i++) m.setColorAt(i, c.set(tints[(i * 7) % tints.length]));
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2.2); // 籤會動，用固定的大範圍讓點擊判定正確
  }, []);

  // 物理狀態（上一幀）
  const st = useRef({
    q: new THREE.Quaternion(),
    prevQ: new THREE.Quaternion(),
    omega: new THREE.Vector3(),
    prevOmega: new THREE.Vector3(),
    pos: new THREE.Vector3(),
    prevPos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    prevVel: new THREE.Vector3(),
  });

  useFrame((state, rawDt) => {
    const dt = Math.min(Math.max(rawDt, 1 / 240), 1 / 20);
    const c = control.current;
    const s = st.current;

    // 放開 2.5 秒後慢慢轉回正面，方便從窗戶挑籤
    if (!c.dragging && c.releasedAt > 0 && performance.now() / 1000 - c.releasedAt > 2.5) {
      c.tYaw = Math.round(c.yaw / (Math.PI * 2)) * Math.PI * 2;
      c.tPitch = 0;
      c.releasedAt = -1;
    }

    // 轉動：臨界阻尼彈簧追目標角度
    const k = c.dragging ? 160 : 14;
    const damp = 2 * Math.sqrt(k);
    c.yawV += ((c.tYaw - c.yaw) * k - c.yawV * damp) * dt;
    c.pitchV += ((c.tPitch - c.pitch) * k - c.pitchV * damp) * dt;
    c.yaw += c.yawV * dt;
    c.pitch += c.pitchV * dt;

    // 搖晃：一段衰減的來回擺動
    const now = performance.now() / 1000;
    const ts = now - c.shakeAt;
    let roll = 0;
    s.pos.set(0, 0, 0);
    if (c.shakeAt > 0 && ts < 1.0) {
      const fall = 1 - ts / 1.0;
      const w = Math.PI * 2 * 5.5;
      s.pos.set(0.2 * Math.sin(w * ts) * fall, 0.1 * Math.abs(Math.sin(w * ts * 1.5)) * fall, 0.05 * Math.sin(w * ts * 0.7) * fall);
      roll = 0.14 * Math.sin(w * ts + 0.7) * fall;
    } else if (!c.touched && !busy.current && !REDUCE_MOTION) {
      // 閒置提示：每 7 秒自己輕輕晃一下（幅度約搖一搖的 1/4），讓人知道可以拖、可以點（由上面的計時器要求）
      if (c.nudgeAsk && c.visible) {
        c.nudgeAsk = false;
        c.nudgeAt = now;
        c.nudges++;
      }
      const tn = now - c.nudgeAt;
      if (tn < 0.8) {
        const fall = 1 - tn / 0.8;
        const w = Math.PI * 2 * 3;
        s.pos.set(0.05 * Math.sin(w * tn) * fall, 0.03 * Math.abs(Math.sin(w * tn)) * fall, 0);
        roll = 0.045 * Math.sin(w * tn) * fall;
      }
    }

    s.q.setFromEuler(new THREE.Euler(c.pitch, c.yaw, roll, 'YXZ'));
    group.current.quaternion.copy(s.q);
    group.current.position.copy(s.pos);

    // 慣性量（轉成箱子座標系）
    const inv = s.q.clone().invert();
    s.vel.copy(s.pos).sub(s.prevPos).divideScalar(dt);
    const acc = s.vel.clone().sub(s.prevVel).divideScalar(dt).clampLength(0, 45).applyQuaternion(inv);
    const dq = s.q.clone().multiply(s.prevQ.clone().invert());
    if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
    const angle = 2 * Math.acos(Math.min(1, dq.w));
    const sinHalf = Math.sqrt(Math.max(0, 1 - dq.w * dq.w));
    const omegaW = sinHalf > 1e-6 ? new THREE.Vector3(dq.x, dq.y, dq.z).divideScalar(sinHalf).multiplyScalar(angle / dt) : new THREE.Vector3();
    s.omega.copy(omegaW.applyQuaternion(inv)).clampLength(0, 14);
    const alpha = s.omega.clone().sub(s.prevOmega).divideScalar(dt).clampLength(0, 60);
    const gravity = UP_G.clone().applyQuaternion(inv);

    // 開場落定（上面的計時器在算）完成前先不模擬
    if (sim.settleLeft === 0) sim.step(dt, gravity, acc, s.omega, alpha);

    s.prevQ.copy(s.q);
    s.prevPos.copy(s.pos);
    s.prevVel.copy(s.vel);
    s.prevOmega.copy(s.omega);

    // 籤的位置寫回 InstancedMesh
    const m = inst.current;
    sim.bodies.forEach((b, i) => {
      tmpObj.position.set(b.position.x, b.position.y, b.position.z);
      tmpObj.quaternion.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
      tmpObj.scale.setScalar(i === hovered.current ? 1.12 : 1);
      tmpObj.updateMatrix();
      m.setMatrixAt(i, tmpObj.matrix);
    });
    m.count = sim.bodies.length;
    m.instanceMatrix.needsUpdate = true;

    // 被抽出的籤：從箱子裡往上穿過洞口，再飛到鏡頭前
    const f = flight.current;
    const fm = flyMesh.current;
    if (f) {
      const t = (state.clock.elapsedTime - f.t0) / 1.3;
      const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
      const to = camera.position.clone().add(camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(1.7)).add(new THREE.Vector3(0, -0.05, 0));
      const toQ = camera.quaternion.clone().multiply(RX90);
      fm.visible = t < 1.25;
      if (t < 0.45) {
        const u = ease(t / 0.45);
        fm.position.lerpVectors(f.from, f.via, u);
        fm.quaternion.slerpQuaternions(f.fromQ, group.current.quaternion, u);
        fm.scale.setScalar(1);
      } else {
        const u = ease(Math.min(1, (t - 0.45) / 0.55));
        fm.position.lerpVectors(f.via, to, u);
        fm.quaternion.slerpQuaternions(group.current.quaternion, toQ, u);
        fm.scale.setScalar(1 + u * 1.6);
      }
      if (t >= 1 && !f.done) {
        f.done = true;
        onArrived();
      }
      if (t >= 1.25) {
        flight.current = null;
        busy.current = false;
        sim.setCount(count);
      }
    }

    // 還有東西在動就要下一幀，全部停下來就不畫了。
    // 籤堆會一直有微小抖動、不一定睡得著：操作停下後給物理 1.5 秒落定，之後就停（全部睡著就提早停）
    const acting =
      c.dragging ||
      c.releasedAt > 0 ||
      Math.abs(c.yawV) + Math.abs(c.pitchV) > 1e-3 ||
      Math.abs(c.tYaw - c.yaw) + Math.abs(c.tPitch - c.pitch) > 1e-3 ||
      (c.shakeAt > 0 && ts < 1.0) ||
      (!c.touched && !REDUCE_MOTION && now - c.nudgeAt < 0.8) ||
      !!flight.current ||
      busy.current ||
      sim.settleLeft > 0;
    if (acting || c.woke) quietSince.current = now;
    c.woke = false;
    // 捲出畫面就先不畫；捲回來時會再叫醒。
    // 抽籤例外（busy：確認視窗、等伺服器回應、籤飛出來）：要一路畫到飛完才會跳出開籤畫面，不能停
    if (!c.visible && !flight.current && !busy.current) return;
    if (acting || (now - quietSince.current < 1.5 && sim.anyAwake())) state.invalidate();
  });

  const pick = async (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (busy.current || e.delta > 6 || e.instanceId == null) return;
    const body = sim.bodies[e.instanceId];
    if (!body) return;
    busy.current = true;
    hovered.current = -1;
    let ok = false;
    try {
      ok = await onPick();
    } catch {
      ok = false;
    }
    const idx = sim.bodies.indexOf(body);
    if (!ok || idx < 0) {
      busy.current = false;
      control.current.invalidate?.(); // 取消了：再畫一次，剛剛放大的籤縮回去
      return;
    }
    // 箱子座標 → 世界座標
    group.current.updateMatrixWorld();
    const from = new THREE.Vector3(body.position.x, body.position.y, body.position.z).applyMatrix4(group.current.matrixWorld);
    const fromQ = group.current.quaternion.clone().multiply(new THREE.Quaternion(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w));
    const via = new THREE.Vector3(0, BOX.h / 2 + 0.5, 0).applyMatrix4(group.current.matrixWorld);
    sim.remove(idx);
    flyMesh.current.position.copy(from);
    flyMesh.current.quaternion.copy(fromQ);
    flight.current = { t0: clock.elapsedTime, from, fromQ, via, done: false };
  };

  const kraft = useMemo(() => new THREE.MeshStandardMaterial({ color: PAINT.shell, roughness: 0.92 }), []);
  const inside = useMemo(() => new THREE.MeshStandardMaterial({ color: PAINT.inside, roughness: 0.95, side: THREE.BackSide }), []);
  const ticketMat = useMemo(() => new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85 }), []);
  useEffect(() => {
    if (tex) {
      ticketMat.map = tex.ticket;
      ticketMat.needsUpdate = true;
    }
  }, [tex, ticketMat]);

  const topGeo = useMemo(() => {
    const s = new THREE.Shape();
    s.moveTo(-BOX.w / 2, -BOX.d / 2);
    s.lineTo(BOX.w / 2, -BOX.d / 2);
    s.lineTo(BOX.w / 2, BOX.d / 2);
    s.lineTo(-BOX.w / 2, BOX.d / 2);
    s.closePath();
    const hole = new THREE.Path();
    hole.absarc(0, 0, BOX.hole, 0, Math.PI * 2, true);
    s.holes.push(hole);
    const g = new THREE.ExtrudeGeometry(s, { depth: BOX.t, bevelEnabled: false, curveSegments: 40 });
    g.rotateX(Math.PI / 2);
    g.translate(0, BOX.h / 2, 0);
    return g;
  }, []);

  // 頂面印刷（有洞），UV 對應到展開圖頂面的 0~1
  const topPrintGeo = useMemo(() => {
    const s = new THREE.Shape();
    s.moveTo(-BOX.w / 2, -BOX.d / 2);
    s.lineTo(BOX.w / 2, -BOX.d / 2);
    s.lineTo(BOX.w / 2, BOX.d / 2);
    s.lineTo(-BOX.w / 2, BOX.d / 2);
    s.closePath();
    const hole = new THREE.Path();
    hole.absarc(0, 0, BOX.hole, 0, Math.PI * 2, true);
    s.holes.push(hole);
    const g = new THREE.ShapeGeometry(s, 40);
    const pos = g.attributes.position;
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (pos.getX(i) + BOX.w / 2) / BOX.w, (pos.getY(i) + BOX.d / 2) / BOX.d);
    uv.needsUpdate = true;
    return g;
  }, []);

  const { w, h, d, t } = BOX;
  return (
    <>
      <ambientLight intensity={0.75} color="#fff3e0" />
      <directionalLight position={[-3, 5, 4]} intensity={1.6} color="#fff1dc" />
      <directionalLight position={[4, 2, -3]} intensity={0.45} color="#c9d6ff" />

      <group ref={group}>
        {/* 底、背、左右：牛皮紙板 */}
        <mesh position={[0, -h / 2 + t / 2, 0]} material={kraft}>
          <boxGeometry args={[w, t, d]} />
        </mesh>
        <mesh position={[0, 0, -d / 2 + t / 2]} material={kraft}>
          <boxGeometry args={[w, h, t]} />
        </mesh>
        <mesh position={[-w / 2 + t / 2, 0, 0]} material={kraft}>
          <boxGeometry args={[t, h, d]} />
        </mesh>
        <mesh position={[w / 2 - t / 2, 0, 0]} material={kraft}>
          <boxGeometry args={[t, h, d]} />
        </mesh>
        {/* 內側顏色深一點 */}
        <mesh material={inside} raycast={() => null}>
          <boxGeometry args={[w - 2 * t - 0.002, h - 2 * t - 0.002, d - 2 * t - 0.002]} />
        </mesh>
        {/* 頂蓋（有洞）與洞口的黑色紙環 */}
        <mesh geometry={topGeo} material={kraft} />
        <mesh position={[0, h / 2 + 0.004, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}>
          <ringGeometry args={[BOX.hole, BOX.hole + 0.03, 48]} />
          <meshStandardMaterial color="#211a14" roughness={0.8} />
        </mesh>

        {/* 印刷面：同一張展開圖切成六面（版型見 theme/spec.ts） */}
        {tex && (
          <>
            <mesh position={[0, 0, d / 2 + 0.002]} raycast={() => null} renderOrder={2}>
              <planeGeometry args={[w, h]} />
              <meshStandardMaterial map={tex.faces.front} transparent depthWrite={false} roughness={0.55} />
            </mesh>
            <mesh position={[0, 0, -d / 2 - 0.002]} rotation={[0, Math.PI, 0]}>
              <planeGeometry args={[w, h]} />
              <meshStandardMaterial map={tex.faces.back} roughness={0.9} />
            </mesh>
            <mesh position={[-w / 2 - 0.002, 0, 0]} rotation={[0, -Math.PI / 2, 0]}>
              <planeGeometry args={[d, h]} />
              <meshStandardMaterial map={tex.faces.left} roughness={0.9} />
            </mesh>
            <mesh position={[w / 2 + 0.002, 0, 0]} rotation={[0, Math.PI / 2, 0]}>
              <planeGeometry args={[d, h]} />
              <meshStandardMaterial map={tex.faces.right} roughness={0.9} />
            </mesh>
            <mesh geometry={topPrintGeo} position={[0, h / 2 + 0.002, 0]} rotation={[-Math.PI / 2, 0, 0]}>
              <meshStandardMaterial map={tex.faces.top} roughness={0.9} />
            </mesh>
            <mesh position={[0, -h / 2 - 0.002, 0]} rotation={[Math.PI / 2, 0, 0]}>
              <planeGeometry args={[w, d]} />
              <meshStandardMaterial map={tex.faces.bottom} roughness={0.9} />
            </mesh>
          </>
        )}

        {/* 籤 */}
        <instancedMesh
          ref={inst}
          args={[undefined, undefined, MAX_SIM]}
          material={ticketMat}
          onClick={pick}
          onPointerMove={(e) => {
            if (busy.current) return;
            e.stopPropagation();
            if (hovered.current !== (e.instanceId ?? -1)) invalidate();
            hovered.current = e.instanceId ?? -1;
            document.body.style.cursor = 'pointer';
          }}
          onPointerOut={() => {
            hovered.current = -1;
            invalidate();
            document.body.style.cursor = '';
          }}
        >
          <boxGeometry args={[TICKET.w, TICKET.h, TICKET.d]} />
        </instancedMesh>
      </group>

      {/* 正在被抽出的那張 */}
      <mesh ref={flyMesh} visible={false} material={ticketMat} raycast={() => null}>
        <boxGeometry args={[TICKET.w, TICKET.h, TICKET.d]} />
      </mesh>

      {/* 影子本來就糊（blur 2.6），用 256 解析度看不出差別，每畫一幀少算 3/4 的像素 */}
      <ContactShadows position={[0, -h / 2 - 0.02, 0]} opacity={0.45} scale={7} blur={2.6} far={2} resolution={256} color={PAINT.shadow} />
    </>
  );
}
