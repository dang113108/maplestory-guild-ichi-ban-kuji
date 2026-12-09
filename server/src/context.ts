/* 每個請求的執行環境：空間、現在時間、資料庫、Discord 呼叫（測試時可替換） */
import { ApiError, parseJson } from './util.ts';

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  SESSION_SECRET: string;
  TOKEN_ENC_KEY: string;
  UPLOAD_SECRET?: string;
  UPLOAD_URL?: string;
  SESSION_DAYS?: string;
  [key: string]: unknown;
}

export interface GuildTag {
  roleId: string;
  key: string; // 公會代號，存在 draws.guild_tag
  label: string;
  color: string;
  icon: string; // 靜態資源路徑
}

export interface SpaceConfig {
  title?: string; // 網頁標題，預設 name
  org?: string; // 主辦單位全名（頁尾、海報）
  seal?: [string, string]; // 報頭印章兩行
  themeColor?: string; // 手機瀏覽器網址列顏色
  theme?: 'kraft' | 'frost'; // 配色（前端 styles/theme-*.css）
  description?: string; // OG 說明
  icons?: { ico?: string; png32?: string; png180?: string; og?: string };
  guildTags?: GuildTag[];
  /** 只有這個空間維護中（擁有者以外不能登入） */
  maintenance?: boolean;
}

export interface Space {
  id: string;
  code: string;
  host: string;
  name: string;
  guildId: string;
  clientId: string;
  ownerId: string;
  config: SpaceConfig;
}

export interface SessionUser {
  id: string;
  jti: string;
  name: string;
  avatar: string;
  roles: string[];
  rolesCheckedAt: number;
  cooldownUntil: number;
  expiresAt: number;
}

export interface Ctx {
  env: Env;
  db: D1Database;
  space: Space;
  now: number;
  fetch: typeof fetch;
  /** 公開資料快取（Workers 的 caches.default；測試時沒有） */
  cache?: Cache;
  /** 請求結束後還要做的事（寫快取等） */
  waitUntil?: (p: Promise<unknown>) => void;
}

export function spaceFromRow(r: Record<string, unknown>): Space {
  return {
    id: String(r.id),
    code: String(r.code),
    host: String(r.host),
    name: String(r.name),
    guildId: String(r.guild_id),
    clientId: String(r.client_id),
    ownerId: String(r.owner_id),
    config: parseJson<SpaceConfig>(r.config, {}),
  };
}

export async function loadSpace(db: D1Database, host: string): Promise<Space | null> {
  const r = await db.prepare('SELECT * FROM spaces WHERE host = ?').bind(host.toLowerCase()).first<Record<string, unknown>>();
  return r ? spaceFromRow(r) : null;
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}
