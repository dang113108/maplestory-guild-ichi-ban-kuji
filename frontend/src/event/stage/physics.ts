import * as CANNON from 'cannon-es';
import * as THREE from 'three';

/* ------------------------------------------------------------------ */
/* 籤箱物理：在「箱子自己的座標系」裡模擬，箱子本身不動。                    */
/* 使用者轉動箱子時改變重力方向；搖晃或快速轉動時加上慣性力（平移加速度、     */
/* 角加速度、離心力），籤就會在箱子裡翻滾。牆壁是靜止的，不會穿模。           */
/* ------------------------------------------------------------------ */

export const BOX = { w: 2.4, h: 1.7, d: 1.7, t: 0.07, hole: 0.42 };
export const TICKET = { w: 0.34, h: 0.05, d: 0.22 };
export const MAX_SIM = 300;

const G = 9.82;
const TICKET_MASS = 0.02;

export class KujiSim {
  world: CANNON.World;
  bodies: CANNON.Body[] = [];
  private shape = new CANNON.Box(new CANNON.Vec3(TICKET.w / 2, TICKET.h / 2 + 0.006, TICKET.d / 2));
  private inner = { x: BOX.w / 2 - BOX.t, y: BOX.h / 2 - BOX.t, z: BOX.d / 2 - BOX.t };
  private lastGravity = new THREE.Vector3(0, -G, 0);
  private seed = 12345;

  constructor(count: number) {
    this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -G, 0) });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.allowSleep = true;
    (this.world.solver as CANNON.GSSolver).iterations = 7;
    this.world.defaultContactMaterial.friction = 0.32;
    this.world.defaultContactMaterial.restitution = 0.08;

    // 牆：放在內部空間外側、做得很厚，避免籤高速時穿出去
    const { x, y, z } = this.inner;
    const k = 0.3;
    const walls = new CANNON.Body({ mass: 0, type: CANNON.Body.STATIC });
    const add = (hx: number, hy: number, hz: number, px: number, py: number, pz: number) =>
      walls.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)), new CANNON.Vec3(px, py, pz));
    add(x + k, k / 2, z + k, 0, -y - k / 2, 0); // 底
    add(x + k, k / 2, z + k, 0, y + k / 2, 0); // 頂（畫面上有洞，但物理上封住，籤不會自己掉出去）
    add(k / 2, y + k, z + k, -x - k / 2, 0, 0);
    add(k / 2, y + k, z + k, x + k / 2, 0, 0);
    add(x + k, y + k, k / 2, 0, 0, -z - k / 2);
    add(x + k, y + k, k / 2, 0, 0, z + k / 2);
    this.world.addBody(walls);

    this.setCount(count);
  }

  /**
   * 開場前要先快轉幾步讓籤落定（一開場就是堆好的樣子）。籤一開始就平放成一層層的格子，所以只要少少幾步。
   * 用 settleSome 分幀做，不要一次算完卡住整頁（以前一次 160 步，籤多、電腦慢時要好幾秒）
   */
  settleLeft = 36;

  /** 在 budgetMs 毫秒內盡量往前算；回傳是否已經落定 */
  settleSome(budgetMs: number): boolean {
    const t0 = performance.now();
    while (this.settleLeft > 0 && performance.now() - t0 < budgetMs) {
      this.world.step(1 / 60);
      this.settleLeft--;
    }
    return this.settleLeft === 0;
  }

  private rnd() {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  private spawn(i: number) {
    const { x, y, z } = this.inner;
    const b = new CANNON.Body({
      mass: TICKET_MASS,
      shape: this.shape,
      linearDamping: 0.08,
      angularDamping: 0.12,
      sleepSpeedLimit: 0.12,
      sleepTimeLimit: 0.5,
    });
    // 由下往上一層層平放成格子（彼此不重疊，落定很快）；每層錯開半格、略微轉一下，看起來不會太整齊
    const cols = Math.max(1, Math.floor((2 * x) / (TICKET.w * 1.12)));
    const rows = Math.max(1, Math.floor((2 * z) / (TICKET.d * 1.12)));
    const perLayer = cols * rows;
    const layer = Math.floor(i / perLayer);
    const cell = i % perLayer;
    const cx = -x + ((cell % cols) + 0.5) * ((2 * x) / cols);
    const cz = -z + ((Math.floor(cell / cols) + 0.5) * (2 * z)) / rows;
    const yPos = Math.min(-y + TICKET.h * 1.5 + layer * (TICKET.h * 2.2), y - 0.08);
    // 中心離牆至少留原本的邊距，不會一開始就卡進牆裡
    const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));
    b.position.set(clamp(cx + (this.rnd() - 0.5) * 0.08, x - 0.2), yPos + this.rnd() * 0.03, clamp(cz + (this.rnd() - 0.5) * 0.06, z - 0.15));
    // 傾斜、轉角都給大一點，落下後才會亂亂地疊著（像真的籤箱），不會一層層排得整整齊齊
    b.quaternion.setFromEuler((this.rnd() - 0.5) * 0.7, this.rnd() * Math.PI * 2, (this.rnd() - 0.5) * 0.7);
    this.world.addBody(b);
    this.bodies.push(b);
  }

  /** 調整籤的數量（實際剩餘張數變動時） */
  setCount(n: number) {
    const target = Math.max(0, Math.min(n, MAX_SIM));
    while (this.bodies.length > target) this.world.removeBody(this.bodies.pop()!);
    const start = this.bodies.length;
    for (let i = start; i < target; i++) this.spawn(i);
  }

  /** 拿走一張（被抽出的籤） */
  remove(index: number): CANNON.Body | null {
    const b = this.bodies[index];
    if (!b) return null;
    this.bodies.splice(index, 1);
    this.world.removeBody(b);
    return b;
  }

  wakeAll() {
    for (const b of this.bodies) b.wakeUp();
  }

  /** 還有籤在動（沒睡著）：畫面要繼續畫 */
  anyAwake() {
    return this.bodies.some((b) => b.sleepState !== CANNON.Body.SLEEPING);
  }

  /**
   * 推進一幀。gravity、linAcc、omega、alpha 都是箱子座標系的量。
   * 慣性力 F = -m (a + α×r + ω×(ω×r))
   */
  step(dt: number, gravity: THREE.Vector3, linAcc: THREE.Vector3, omega: THREE.Vector3, alpha: THREE.Vector3) {
    const stirred = linAcc.length() > 1.5 || omega.length() > 0.35 || alpha.length() > 2 || gravity.angleTo(this.lastGravity) > 0.015;
    if (stirred) {
      this.wakeAll();
      this.lastGravity.copy(gravity);
    }
    this.world.gravity.set(gravity.x, gravity.y, gravity.z);

    if (linAcc.lengthSq() > 0.01 || omega.lengthSq() > 0.001 || alpha.lengthSq() > 0.01) {
      const r = new THREE.Vector3();
      const wr = new THREE.Vector3();
      const tmp = new THREE.Vector3();
      const f = new THREE.Vector3();
      const force = new CANNON.Vec3();
      for (const b of this.bodies) {
        r.set(b.position.x, b.position.y, b.position.z);
        f.copy(linAcc); // 平移加速度
        f.add(tmp.copy(alpha).cross(r)); // 角加速度 α×r
        wr.copy(omega).cross(r);
        f.add(tmp.copy(omega).cross(wr)); // 離心 ω×(ω×r)
        f.multiplyScalar(-TICKET_MASS);
        force.set(f.x, f.y, f.z);
        b.applyForce(force);
      }
    }
    this.world.step(1 / 60, Math.min(dt, 1 / 20), 3);
  }
}
