import assert from 'node:assert/strict';

type R = { ok: boolean; data?: any; code?: string; error?: string };

export function ok(r: R) {
  assert.equal(r.ok, true, `expected ok, got ${r.code}: ${r.error}`);
  return r.data;
}

export function fails(r: R, code: string, msg?: RegExp): void {
  assert.equal(r.ok, false, `expected ${code}, got ok`);
  assert.equal(r.code, code, `expected ${code}, got ${r.code}: ${r.error}`);
  if (msg) assert.match(String(r.error), msg);
}

/** 同 fails，但回傳錯誤內容以便再檢查訊息 */
export function failsWith(r: R, code: string) {
  fails(r, code);
  return r;
}

export { assert };
