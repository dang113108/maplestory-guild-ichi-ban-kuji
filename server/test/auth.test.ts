import { test } from 'node:test';
import { assert, fails, failsWith, ok } from './assert.ts';
import { ALICE, BOB, C_HOST, GUILD, MIN, OWNER, P_HOST, ROLE_A, openEvent, rid, standardWorld } from './world.ts';
import { safeReturn, startLogin } from '../src/auth.ts';

test('OAuth 登入', async (t) => {
  const w = await standardWorld();

  await t.test('owner login sets __Host- HttpOnly cookie and returns to page', async () => {
    const r = await w.oauth(P_HOST, OWNER);
    assert.ok(r.cookie);
    assert.equal(r.location, '/#/event/x');
    const me = ok(await w.raw(P_HOST, r.cookie, 'me'));
    assert.equal(me.user.id, OWNER);
    assert.equal(me.isOwner, true);
  });

  await t.test('space without a Discord app shows a message instead of going to Discord', async () => {
    await w.d1.prepare("UPDATE spaces SET client_id = 'none' WHERE host = ?").bind(C_HOST).run();
    const { loadSpace } = await import('../src/context.ts');
    const saved = w.spaces[C_HOST];
    w.spaces[C_HOST] = (await loadSpace(w.env.DB, C_HOST))!;
    const res = await startLogin(w.ctx(C_HOST), new Request(`https://${C_HOST}/auth/login`));
    assert.equal(res.status, 302);
    assert.match(res.headers.get('Location') || '', /^\/\?login_error=/);
    w.spaces[C_HOST] = saved;
    await w.d1.prepare('UPDATE spaces SET client_id = ? WHERE host = ?').bind(saved.clientId, C_HOST).run();
  });
  await t.test('authorize url: scopes, prompt=none first, state signed', async () => {
    const r = await w.oauth(P_HOST, OWNER);
    assert.equal(r.authorizeUrl.searchParams.get('scope'), 'identify guilds.members.read');
    assert.equal(r.authorizeUrl.searchParams.get('prompt'), 'none');
    assert.equal(r.authorizeUrl.searchParams.get('client_id'), w.spaces[P_HOST].clientId);
    assert.equal(r.authorizeUrl.searchParams.get('redirect_uri'), `https://${P_HOST}/auth/callback`);
  });

  await t.test('non-member login rejected', async () => {
    const r = await w.oauth(P_HOST, '100000000000000099');
    assert.equal(r.cookie, null);
    assert.match(decodeURIComponent(r.location), /不是這個 Discord 伺服器的成員/);
  });

  await t.test('tampered state rejected', async () => {
    const r = await w.oauth(P_HOST, OWNER, { tamperState: true });
    assert.equal(r.cookie, null);
    assert.match(decodeURIComponent(r.location), /登入驗證失敗/);
  });

  await t.test('state without nonce cookie rejected', async () => {
    const r = await w.oauth(P_HOST, OWNER, { noCookie: true });
    assert.equal(r.cookie, null);
  });

  await t.test('state from another space rejected', async () => {
    const { finishLogin } = await import('../src/auth.ts');
    const s = await startLogin(w.ctx(C_HOST), new Request(`https://${C_HOST}/auth/login`));
    const state = new URL(s.headers.get('Location')!).searchParams.get('state')!;
    const nonce = s.headers.get('Set-Cookie')!.split(';')[0];
    const res = await finishLogin(w.ctx(P_HOST), new Request(`https://${P_HOST}/auth/callback?code=code-${OWNER}&state=${encodeURIComponent(state)}`, { headers: { Cookie: nonce } }));
    assert.match(decodeURIComponent(res.headers.get('Location')!), /登入驗證失敗/);
  });

  await t.test('expired state rejected', async () => {
    const { finishLogin } = await import('../src/auth.ts');
    const s = await startLogin(w.ctx(P_HOST), new Request(`https://${P_HOST}/auth/login`));
    const state = new URL(s.headers.get('Location')!).searchParams.get('state')!;
    const nonce = s.headers.get('Set-Cookie')!.split(';')[0];
    w.advance(6 * MIN);
    const res = await finishLogin(w.ctx(P_HOST), new Request(`https://${P_HOST}/auth/callback?code=code-${OWNER}&state=${encodeURIComponent(state)}`, { headers: { Cookie: nonce } }));
    assert.match(decodeURIComponent(res.headers.get('Location')!), /登入驗證失敗/);
  });

  await t.test('bad code rejected', async () => {
    const r = await w.oauth(P_HOST, OWNER, { code: 'nope' });
    assert.equal(r.cookie, null);
  });

  await t.test('missing scope rejected', async () => {
    w.scope = 'identify';
    const r = await w.oauth(P_HOST, OWNER);
    w.scope = 'identify guilds.members.read';
    assert.equal(r.cookie, null);
    assert.match(decodeURIComponent(r.location), /請允許/);
  });

  await t.test('prompt=none failure retries with consent screen', async () => {
    const r = await w.oauth(P_HOST, OWNER, { error: 'consent_required' });
    assert.match(r.location, /^\/auth\/login\?c=1/);
  });

  await t.test('user cancel shows error', async () => {
    const r = await w.oauth(P_HOST, OWNER, { error: 'access_denied' });
    assert.match(decodeURIComponent(r.location), /取消/);
  });

  await t.test('discord token stored encrypted', async () => {
    const rows = await w.q<{ token_enc: string }>('SELECT token_enc FROM sessions');
    assert.ok(rows.length > 0);
    for (const r of rows) assert.ok(!String(r.token_enc).includes('tok-'));
  });

  await t.test('discordId stored as string', async () => {
    const rows = await w.q<{ discord_id: unknown }>('SELECT discord_id FROM users');
    for (const r of rows) assert.equal(typeof r.discord_id, 'string');
  });

  await t.test('safeReturn only allows in-site hash paths', () => {
    assert.equal(safeReturn('#/event/abc'), '#/event/abc');
    assert.equal(safeReturn('https://evil.example'), '#/');
    assert.equal(safeReturn('//evil.example'), '#/');
    assert.equal(safeReturn('#/<script>'), '#/');
  });
});

test('憑證驗證', async (t) => {
  const w = await standardWorld();
  const owner = await w.login(P_HOST, OWNER);

  await t.test('no cookie rejected', async () => fails(await w.raw(P_HOST, null, 'me'), 'AUTH_REQUIRED'));
  await t.test('garbage cookie rejected', async () => fails(await w.raw(P_HOST, '__Host-kuji=garbage', 'me'), 'AUTH_INVALID'));
  await t.test('forged signature rejected', async () => {
    const [name, val] = owner.split('=');
    const [body] = decodeURIComponent(val).split('.');
    fails(await w.raw(P_HOST, `${name}=${body}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`, 'me'), 'AUTH_INVALID');
  });
  await t.test('cookie from another space only says re-login', async () => {
    const r = failsWith(await w.raw(C_HOST, owner, 'me'), 'AUTH_INVALID');
    assert.doesNotMatch(String(r.error), /公會|空間|聯盟/);
  });
  await t.test('wrong Origin rejected', async () => fails(await w.raw(P_HOST, owner, 'me', {}, 'https://evil.example'), 'FORBIDDEN'));
  await t.test('missing Origin rejected', async () => fails(await w.raw(P_HOST, owner, 'me', {}, ''), 'FORBIDDEN'));
  await t.test('unknown action rejected', async () => fails(await w.raw(P_HOST, owner, 'nope'), 'BAD_REQUEST'));
  await t.test('no log delete action', async () => fails(await w.raw(P_HOST, owner, 'logs.delete'), 'BAD_REQUEST'));
  await t.test('bad json → generic error', async () => {
    const { handleApi } = await import('../src/router.ts');
    const res = await handleApi(w.ctx(P_HOST), new Request(`https://${P_HOST}/api`, { method: 'POST', headers: { Origin: `https://${P_HOST}`, Cookie: owner }, body: '{bad' }));
    const j = (await res.json()) as { code: string };
    assert.equal(j.code, 'BAD_REQUEST');
  });
  await t.test('session expires', async () => {
    const c = await w.login(P_HOST, ALICE);
    ok(await w.raw(P_HOST, c, 'me'));
    w.advance(8 * 86400e3);
    fails(await w.raw(P_HOST, c, 'me'), 'AUTH_EXPIRED');
  });
});

test('名稱清理', async () => {
  const w = await standardWorld();
  w.setMember(GUILD, BOB, { roles: [], nick: 'B‮ob​=cmd' });
  const me = ok(await w.as(P_HOST, BOB, 'me'));
  assert.equal(me.user.name, 'Bob=cmd');
});

test('身分組確認與 Discord 限流', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST, [['A', 'A賞', 50]]);
  ok(await w.as(P_HOST, OWNER, 'event.setRoles', { eventId: ev, roles: [{ id: ROLE_A, label: 'A' }] }));
  ok(await w.as(P_HOST, OWNER, 'event.setDrawsPerUser', { eventId: ev, n: 10 }));
  w.setMember(GUILD, ALICE, { roles: [ROLE_A] });
  await w.login(P_HOST, ALICE);

  await t.test('draw within 10 min uses cached roles (no Discord call)', async () => {
    const before = w.memberCalls;
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal(w.memberCalls, before);
  });

  await t.test('me refreshes after 5 min', async () => {
    w.advance(6 * MIN);
    const before = w.memberCalls;
    ok(await w.as(P_HOST, ALICE, 'me'));
    assert.equal(w.memberCalls, before + 1);
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal(w.memberCalls, before + 1);
  });

  await t.test('429: draw still works within 20 min, cool-down stops calling Discord', async () => {
    w.discord = '429';
    w.advance(11 * MIN);
    const before = w.memberCalls;
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    ok(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }));
    assert.equal(w.memberCalls, before + 1);
  });

  await t.test('429: page still works', async () => {
    ok(await w.as(P_HOST, ALICE, 'event.get', { eventId: ev }));
    ok(await w.as(P_HOST, ALICE, 'events.list', {}));
  });

  await t.test('429 beyond 20 min → BUSY, busy stats recorded', async () => {
    w.advance(10 * MIN);
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'BUSY');
    // 擁有者自己也超過 10 分鐘沒確認 → 管理操作同樣回忙碌
    fails(await w.as(P_HOST, OWNER, 'owner.data'), 'BUSY');
    w.discord = 'ok';
    w.advance(31_000); // 等 Discord 冷卻結束
    const stats = ok(await w.as(P_HOST, OWNER, 'owner.data')).busyStats;
    assert.ok(stats.some((s: { counts: Record<string, number> }) => s.counts.discord > 0));
  });

  await t.test('after limit lifts, removed role is enforced', async () => {
    w.discord = 'ok';
    w.advance(MIN);
    w.setMember(GUILD, ALICE, { roles: [] });
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'FORBIDDEN');
  });

  await t.test('left the server → session revoked', async () => {
    w.setMember(GUILD, ALICE, null);
    w.advance(11 * MIN);
    fails(await w.as(P_HOST, ALICE, 'event.draw', { eventId: ev, reqId: rid() }), 'FORBIDDEN');
    fails(await w.as(P_HOST, ALICE, 'me'), 'AUTH_REVOKED');
  });
});

test('管理操作：Discord 限流時最多沿用到 10 分鐘', async (t) => {
  const w = await standardWorld();
  const ev = await openEvent(w, P_HOST);
  await t.test('within 5 min no Discord call', async () => {
    const before = w.memberCalls;
    ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
    assert.equal(w.memberCalls, before);
  });
  await t.test('6 min + 429 → still allowed', async () => {
    w.advance(6 * MIN);
    w.discord = '429';
    ok(await w.as(P_HOST, OWNER, 'event.setClosed', { eventId: ev, closed: true }));
  });
  await t.test('11 min + 429 → BUSY', async () => {
    w.advance(5 * MIN);
    fails(await w.as(P_HOST, OWNER, 'event.setClosed', { eventId: ev, closed: false }), 'BUSY');
  });
  await t.test('Discord down (5xx) treated the same', async () => {
    w.discord = 'down';
    fails(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }), 'BUSY');
    w.discord = 'ok';
    fails(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }), 'BUSY'); // 429 的冷卻時間內不再問 Discord
    w.advance(31_000);
    ok(await w.as(P_HOST, OWNER, 'event.adminData', { eventId: ev }));
  });
  await t.test('kicked admin loses admin access', async () => {
    ok(await w.as(P_HOST, OWNER, 'eventAdmin.save', { eventId: ev, discordId: BOB, canPrize: true, canAccess: true }));
    ok(await w.as(P_HOST, BOB, 'event.adminData', { eventId: ev }));
    w.setMember(GUILD, BOB, null);
    w.advance(6 * MIN);
    fails(await w.as(P_HOST, BOB, 'event.adminData', { eventId: ev }), 'FORBIDDEN');
  });
});

test('登出', async () => {
  const w = await standardWorld();
  const c = await w.login(P_HOST, ALICE);
  ok(await w.raw(P_HOST, c, 'logout'));
  fails(await w.raw(P_HOST, c, 'me'), 'AUTH_REVOKED');
  const rows = await w.q<{ token_enc: string | null }>('SELECT token_enc FROM sessions WHERE discord_id = ?', ALICE);
  assert.equal(rows[0].token_enc, null);
});

test('維護模式：只有擁有者能登入、使用', async () => {
  const w = await standardWorld();
  const c = await w.login(P_HOST, ALICE);
  w.env.MAINTENANCE = '1';
  fails(await w.raw(P_HOST, c, 'me'), 'AUTH_MAINTENANCE', /維護中/);
  const r = await w.oauth(P_HOST, ALICE);
  assert.equal(r.cookie, null);
  assert.match(decodeURIComponent(r.location), /維護中/);
  const o = await w.oauth(P_HOST, OWNER);
  assert.ok(o.cookie);
  ok(await w.raw(P_HOST, o.cookie, 'me'));
  w.env.MAINTENANCE = '0';
  ok(await w.raw(P_HOST, c, 'me'));
});

test('維護模式：只維護單一空間', async () => {
  const w = await standardWorld();
  w.spaces[C_HOST] = { ...w.spaces[C_HOST], config: { ...w.spaces[C_HOST].config, maintenance: true } };
  const r = await w.oauth(C_HOST, ALICE);
  assert.equal(r.cookie, null);
  assert.match(decodeURIComponent(r.location), /維護中/);
  assert.ok((await w.oauth(C_HOST, OWNER)).cookie, 'owner still gets in');
  assert.ok((await w.oauth(P_HOST, ALICE)).cookie, 'other space unaffected');
});