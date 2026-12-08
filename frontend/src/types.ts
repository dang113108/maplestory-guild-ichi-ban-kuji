import type { Theme } from './theme/spec';

export type Status = 'upcoming' | 'open' | 'ended' | 'closed';

export interface User {
  id: string;
  name: string;
  avatar: string;
}

export interface Me {
  user: User;
  isOwner: boolean;
  canManageSessions: boolean;
  canCreateEvents: boolean;
  /** 後端已設定 Cloudflare 圖片上傳 */
  uploadEnabled?: boolean;
}

export interface AdminEntry {
  discordId: string;
  name: string;
  canPrize: boolean;
  canAccess: boolean;
  isOwner?: boolean;
}

export interface EventInfo {
  id: string;
  name: string;
  description: string;
  coverUrl: string;
  startAt: string;
  endAt: string;
  status: Status;
  theme?: Theme;
}

export interface EventSummary extends EventInfo {
  /** 流水號（依建立順序） */
  no: number;
  canEnter: boolean;
  hasRole: boolean;
  isAdmin: boolean;
  admins: AdminEntry[];
  myDraw: { tier: string; prizeName: string } | null;
}

export interface Prize {
  id: string;
  tier: string;
  name: string;
  remaining: number;
  total: number;
  imageUrl: string;
}

export interface Draw {
  id?: string;
  eventId?: string;
  time: string;
  discordId?: string;
  name: string;
  prizeId?: string;
  tier: string;
  prizeName: string;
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
}

export interface EventDetail {
  event: EventInfo;
  prizes: Prize[];
  admins: AdminEntry[];
  myDraw: Draw | null;
  canDraw: boolean;
  hasRole: boolean;
  /** 沒資格時：需要的身分組名稱 */
  requiredRoles?: string[];
  perms: Perms;
  publicLog: LogPage;
  publicDraws: Draw[];
}

export interface DrawResult {
  draw: Draw;
  imageUrl: string;
  prizes: Prize[];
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
  perms: Perms;
  prizes: Prize[];
  draws: Draw[];
  admins: AdminEntry[];
  users?: UserRef[];
  logs?: LogPage;
  guildRoles?: GuildRole[] | null;
  savedRoles?: Role[];
}

export interface OwnerData {
  defaultAdmins: AdminEntry[];
  sessionAdmins: { discordId: string; name: string }[];
  eventCreators: { discordId: string; name: string }[];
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
