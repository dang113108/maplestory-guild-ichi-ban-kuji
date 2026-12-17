import type { GiftMsgs } from './lib/giftMsg';
import type { Theme } from './theme/spec';

export type Status = 'upcoming' | 'open' | 'ended' | 'closed';

export interface User {
  id: string;
  name: string;
  avatar: string;
}

/** 自己拿到、還沒用完的全體加抽（播祝賀特效用）；msgs：活動有自訂祝賀訊息時才有 */
export type BonusGift = { id: string; /** 生效時間（ms） */ at: number; n: number; by: string; left: number; msgs?: GiftMsgs };

export interface Me {
  user: User;
  isOwner: boolean;
  canManageSessions: boolean;
  canCreateEvents: boolean;
  /** 只有活動建立者給的「一次」建立權限（建立完就沒了） */
  createOnce?: boolean;
  /** 活動建立者／擁有者：可以給別人一次建立權限 */
  canGrantCreate?: boolean;
  /** 後端已設定 Cloudflare 圖片上傳 */
  uploadEnabled?: boolean;
  /** 公會標示（聯盟空間、有公會身分組才有） */
  guild?: GuildInfo;
}

export interface GuildInfo {
  /** 這個人有的公會（依設定順序） */
  choices: string[];
  /** 目前代表的公會 */
  current: string;
  /** 自己選過（多個公會的人沒選過時會跳出選單） */
  chosen: boolean;
  /** 沒有公會身分組，暫時自己選的（拿到身分組後會自動換掉） */
  temp?: boolean;
  /** 剛拿到公會身分組，已自動換成這個公會（只通知一次） */
  switched?: string;
}

export interface AdminEntry {
  discordId: string;
  name: string;
  canPrize: boolean;
  canAccess: boolean;
  isOwner?: boolean;
  avatar?: string;
  /** 擁有者開的臨時管理員：到這個時間自動失效 */
  tempUntil?: string;
  /** 代表的公會（聯盟空間） */
  guild?: string;
}

/** 主辦者（建立活動的人）；匯入的舊活動可能沒有 */
export type Organizer = { discordId: string; name: string; avatar?: string; guild?: string } | null;

export interface EventInfo {
  id: string;
  name: string;
  description: string;
  coverUrl: string;
  startAt: string;
  endAt: string;
  status: Status;
  theme?: Theme;
  /** 每人可抽次數（全體） */
  drawsPerUser?: number;
  /** 測試模式（只有管理員看得到這個欄位）：只有管理員能進、能抽 */
  testMode?: boolean;
}

export interface EventSummary extends EventInfo {
  /** 流水號（依建立順序） */
  no: number;
  canEnter: boolean;
  hasRole: boolean;
  isAdmin: boolean;
  /** 看得到後台（管理員；擁有者一律可唯讀檢視） */
  canView?: boolean;
  admins: AdminEntry[];
  organizer?: Organizer;
  /** 我抽到的第一張 */
  myDraw: { tier: string; prizeName: string } | null;
  myDrawCount?: number;
  drawsLeft?: number;
}

export interface Prize {
  id: string;
  tier: string;
  name: string;
  remaining: number;
  total: number;
  /** 封面（獎池顯示）；有款式但沒封面時用第 1 款 */
  imageUrl: string;
  /** 款式：抽到這個獎項時依各款剩餘數量隨機給一款（舊後端沒有這欄）。保密時一般成員拿到空陣列 */
  variants?: PrizeVariant[];
  /** 款式數（保密時也有） */
  variantCount?: number;
  /** SP 賞：特效和 2 獎同級（銅色），固定排在最後 */
  sp?: boolean;
  /** 抽到前不公開款式 */
  hidden?: boolean;
  /** 抽到的人自己挑款式 */
  choose?: boolean;
  /** 不公開時仍展示每款的問號預覽（跑馬燈） */
  teaser?: boolean;
  /** 每張籤給幾個（預設 1） */
  perDraw?: number;
  /** 每張籤的多個不能同款 */
  distinct?: boolean;
  /** 管理頁：還沒挑款式的張數 */
  pending?: number;
}

export interface PrizeVariant {
  id: string;
  /** 不公開＋展示問號時，一般成員拿到空字串 */
  imageUrl: string;
  /** 不公開時的預覽圖（沒有就用預設問號） */
  teaserUrl?: string;
  /** 款式名字（選填；點開大圖時顯示） */
  name?: string;
  remaining: number;
  total: number;
}

/** 領獎狀態：'' 還沒領、'sent' 已寄出、'done' 已領 */
export type Claim = '' | 'sent' | 'done';

export interface Draw {
  id?: string;
  eventId?: string;
  time: string;
  discordId?: string;
  name: string;
  prizeId?: string;
  tier: string;
  prizeName: string;
  /** 抽完時留的話（特效廣播） */
  message?: string;
  /** 抽獎當下所屬公會代號（聯盟空間才有） */
  guild?: string;
  /** 抽到的款式（有款式的獎項才有） */
  variantId?: string;
  /** 抽到那一款的圖 */
  imageUrl?: string;
  /** 一張籤多個時的每一個 */
  variantIds?: string[];
  imageUrls?: string[];
  /** 每個款式的名字（沒取名是空字串） */
  variantNames?: string[];
  /** 可以自己挑款式、還沒挑 */
  variantPending?: boolean;
  /** 還沒公開（Cloudflare 版）：開籤後通知伺服器 draw.reveal，才會上中獎牆 */
  held?: boolean;
  /** 領獎：'sent' 已寄出、'done' 已領；沒有 = 還沒領 */
  claim?: Claim;
  /** 管理頁：標的時間與管理員 */
  claimAt?: string;
  claimBy?: string;
  /** 還沒挑款式時：可以挑的款式（只有本人拿得到） */
  choices?: { id: string; imageUrl: string; remaining: number; name?: string }[];
  /** 要挑幾個、能不能同款 */
  chooseCount?: number;
  chooseDistinct?: boolean;
}

export interface LogItem {
  time: string;
  actorId?: string;
  actorName: string;
  eventId?: string;
  action: string;
  detail: string;
}

export interface LogPage {
  items: LogItem[];
  total: number;
  offset: number;
  pageSize: number;
}

export interface Perms {
  prize: boolean;
  access: boolean;
  /** 看得到後台（擁有者一律可以，唯讀） */
  view?: boolean;
}

export interface AdminPerms extends Perms {
  /** 擁有者但不是這個活動的管理員：全部看得到、不能改 */
  readOnly?: boolean;
  owner?: boolean;
  /** 臨時管理員到期時間 */
  tempUntil?: string | null;
}

export interface EventDetail {
  /** 活動版本號（新後端才有） */
  version?: number;
  event: EventInfo;
  prizes: Prize[];
  admins: AdminEntry[];
  organizer?: Organizer;
  /** 最新一張 */
  myDraw: Draw | null;
  /** 我抽到的全部（新的在前） */
  myDraws?: Draw[];
  drawQuota?: number;
  drawsLeft?: number;
  canDraw: boolean;
  hasRole: boolean;
  /** 沒資格時：需要的身分組名稱 */
  requiredRoles?: string[];
  perms: Perms;
  publicLog: LogPage;
  publicDraws: Draw[];
  /** 全體加抽（舊後端沒有） */
  bonus?: PublicBonus[];
  /** 自己拿到、還沒用完的全體加抽（祝賀特效） */
  bonusGift?: BonusGift | null;
}

export interface DrawResult {
  draw: Draw;
  imageUrl: string;
  prizes: Prize[];
  drawsLeft?: number;
}

export interface Role {
  id: string;
  label: string;
}

export interface GuildRole {
  id: string;
  name: string;
  color: number;
}

export interface UserRef {
  discordId: string;
  name: string;
  username: string;
}

export interface AdminData {
  event: EventInfo & { allowedRoles: Role[]; showToAll: boolean; closed: boolean };
  perms: AdminPerms;
  prizes: Prize[];
  draws: Draw[];
  admins: AdminEntry[];
  users?: UserRef[];
  logs?: LogPage;
  guildRoles?: GuildRole[] | null;
  savedRoles?: Role[];
  extraDraws?: ExtraDraw[];
  bonusRounds?: BonusRound[];
  giftMsgs?: GiftMsgs;
  quotaTable?: QuotaTable;
}

/** 一輪全體加抽（預約）：at 起生效，生效前抽中 prizeIds 的人不加 */
export interface BonusRound {
  id: string;
  n: number;
  prizeIds: string[];
  tiers: string[];
  prizes: { tier: string; name: string }[];
  at: string;
  createdAt: string;
  byName: string;
  announce: boolean;
  live: boolean;
  revokedAt: string | null;
}

/** 後台抽數總覽 */
export interface QuotaTable {
  base: number;
  /** 還沒抽過的人可抽幾次 */
  fresh: number;
  rows: { discordId: string; name: string; base: number; bonus: number; skipped: string[]; personal: number; quota: number; used: number }[];
}

/** 活動頁的全體加抽：已生效的（排除名單只列已開籤的）和預告中的 */
export interface PublicBonus {
  n: number;
  tiers: string[];
  at: string;
  live: boolean;
  excluded: string[];
  /** 被排除的人數（excluded 最多列 50 個） */
  excludedCount?: number;
}

export interface ExtraDraw {
  discordId: string;
  name: string;
  /** 比全體多幾抽（可為負） */
  extra: number;
  used: number;
  quota: number;
}

/** 一次建立權限：還沒用掉的名單＋可以給的成員（已是活動建立者的不列） */
export interface CreateGrants {
  grants: { discordId: string; name: string; grantedBy: string; grantedByName: string; grantedAt: string }[];
  users: UserRef[];
  /** 最近的給／收回／用掉（新的在前） */
  history: { time: string; kind: 'grant' | 'revoke' | 'used'; byId: string; byName: string; targetId: string; targetName: string; eventName: string }[];
}

export interface OwnerData {
  defaultAdmins: AdminEntry[];
  sessionAdmins: { discordId: string; name: string }[];
  eventCreators: { discordId: string; name: string }[];
  /** 最近 48 小時各原因的「忙碌」次數（新的在前） */
  busyStats?: { hour: string; counts: Record<string, number> }[];
  users: UserRef[];
  events: { id: string; name: string }[];
  logs: LogPage;
}

export interface SessionRow {
  jti: string;
  discordId: string;
  name: string;
  createdAt: string;
  expiresAt: string;
  isOwner: boolean;
  isMine: boolean;
  canRevoke: boolean;
}
