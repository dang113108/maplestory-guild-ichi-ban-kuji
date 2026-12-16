/* 本機測試用：以 node:sqlite 模擬 D1 的 prepare/bind/first/all/run/batch（batch = 單一交易） */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

type Row = Record<string, unknown>;

class Stmt {
  db: DatabaseSync;
  sql: string;
  params: unknown[];
  constructor(db: DatabaseSync, sql: string, params: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...params: unknown[]) {
    for (const p of params) {
      // D1 不接受 undefined；布林也要自己轉成 0/1，這裡一樣擋下，避免本機過、上線才壞
      if (p === undefined) throw new Error('D1_TYPE_ERROR: undefined bind value in: ' + this.sql.slice(0, 80));
      if (typeof p === 'boolean') throw new Error('D1_TYPE_ERROR: boolean bind value in: ' + this.sql.slice(0, 80));
    }
    return new Stmt(this.db, this.sql, params);
  }
  private exec() {
    const s = this.db.prepare(this.sql);
    const ps = this.params as (string | number | null)[];
    if (s.columns().length) {
      const rows = s.all(...ps) as Row[];
      return { results: rows.map((r) => ({ ...r })), success: true, meta: { changes: 0, rows_read: rows.length } };
    }
    const r = s.run(...ps);
    return { results: [] as Row[], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async first<T = Row>(col?: string): Promise<T | null> {
    const r = this.exec().results[0];
    if (!r) return null;
    return (col ? r[col] : r) as T;
  }
  async all<T = Row>() {
    return this.exec() as unknown as { results: T[]; success: true; meta: Record<string, number> };
  }
  async run() {
    return this.exec();
  }
  _exec() {
    return this.exec();
  }
}

export class FakeD1 {
  db: DatabaseSync;
  /** 測試用：在 batch 的第 n 句之前插入一段程式（模擬同時有別人寫入） */
  beforeBatch?: (stmts: Stmt[]) => void;
  constructor() {
    this.db = new DatabaseSync(':memory:');
  }
  prepare(sql: string) {
    return new Stmt(this.db, sql);
  }
  async batch(stmts: Stmt[]) {
    this.beforeBatch?.(stmts);
    this.db.exec('BEGIN');
    try {
      const out = stmts.map((s) => s._exec());
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  async exec(sql: string) {
    this.db.exec(sql);
    return { count: 0, duration: 0 };
  }
  migrate(dir: string) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) this.db.exec(readFileSync(join(dir, f), 'utf8'));
    return this;
  }
}
