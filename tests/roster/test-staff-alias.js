// node tests/roster/test-staff-alias.js -- staff-alias.gs: the employee-code alias rule, the dry-by-default action, conflicts, idempotence, counts only. Synthetic codes and addresses.
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '../../apps-script/staff-alias.gs'), 'utf8');
const KEY = 'k'.repeat(40);

function world(opt = {}) {
  const staff = opt.staff || [], inserted = [], log = [], gets = [];
  const dir = { users: new Map(opt.users || []), groups: new Set(opt.groups || []), aliases: new Map(Object.entries(opt.aliases || {})) };   // users: primary -> true; aliases: primary -> [alias]
  const notFound = () => new Error('Resource Not Found: userKey');
  const ctx = {
    Logger: { log: (s) => log.push(String(s)) },
    afvKeyOk_: (k) => k === KEY,
    gameStaffLogins_: (b) => ({ success: true, staff: staff.filter((s) => b.codes.includes(s.code)) }),
    AdminDirectory: {
      Users: {
        Aliases: {
          list: (email) => { if (opt.listThrows) throw new Error(opt.listThrows === true ? 'Quota exceeded' : opt.listThrows); return { aliases: (dir.aliases.get(email) || []).map((a) => ({ alias: a })) }; },
          insert: (o, email) => { if (opt.insertThrows === o.alias) throw new Error('Entity already exists.'); inserted.push([email, o.alias]); dir.aliases.set(email, [...(dir.aliases.get(email) || []), o.alias]); return o; },
        },
        get: (k) => { gets.push(k); if (opt.getThrows) throw new Error('Quota exceeded'); if (dir.users.has(k)) return { primaryEmail: k }; for (const [u, al] of dir.aliases) if (al.includes(k)) return { primaryEmail: u }; throw notFound(); },
      },
      Groups: { get: (k) => { if (dir.groups.has(k)) return { email: k }; throw new Error('Resource Not Found: groupKey'); }, list: () => ({ groups: [] }) },
    },
  };
  ctx.ScriptApp = { getOAuthToken: () => 'tok' }; ctx.UrlFetchApp = { fetch: () => { if (opt.noToken) throw new Error('x'); return { getContentText: () => JSON.stringify({ scope: (opt.tokenScope || 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/admin.directory.user.alias evil.me@x') }) }; } };
  vm.createContext(ctx); vm.runInContext(src, ctx);
  return { ctx, inserted, log, dir, gets };
}
const J = (x) => JSON.parse(JSON.stringify(x));
const S = (code, email) => ({ code, email });

// 1. the rule: lower case, first "/" dropped, the rest "_": always two underscores; anything else is refused
{ const w = world();
  for (const [code, local] of [['KEL/25/05/123', 'kel25_05_123'], ['DUN/23/03/063', 'dun23_03_063'], ['kel/25/05/123', 'kel25_05_123'], [' NCM/24/09/082 ', 'ncm24_09_082'], ['SAY/26/01/7', 'say26_01_7']]) assert.strictEqual(w.ctx.gsaLocal_(code), local, code);
  for (const bad of ['', null, 'KEL', 'KEL/25/05', 'KEL/25/05/123/1', 'KEL/2/05/123', 'KEL/25/5/123', '1EL/25/05/123', 'KEL/25/05/ABC', 'KEL/25/05/1234567', 'KEL-25-05-123', 'kel2794_26', 'KEL/25/05/123@x', 'KELLYS/25/05/123']) assert.strictEqual(w.ctx.gsaLocal_(bad), '', 'refused: ' + bad);
  assert.strictEqual(w.ctx.gsaAlias_('KEL/25/05/123', 'a.b@lms.org.in'), 'kel25_05_123@lms.org.in'); assert.strictEqual(w.ctx.gsaAlias_('KEL/25/05/123', 'a.b@other.test'), 'kel25_05_123@other.test', 'same domain as the user');
  assert.strictEqual(w.ctx.gsaAlias_('KEL/25/05/123', 'no-at'), '');
  // two underscores for staff, one for students: a student id can never be a staff alias
  assert.ok(!w.ctx.GSA_ALIAS_RE.test('kel2794_26') && w.ctx.GSA_ALIAS_RE.test('kel25_05_123')); }

const asked = (codes, mode) => ({ action: 'gameStaffAliases', key: KEY, codes, ...(mode ? { mode } : {}) });
{ const a = world({ staff: [S('KEL/25/05/123', 'a.b@lms.org.in')] }); assert.deepStrictEqual(J(a.ctx.gameStaffAliases_(asked(['KEL/25/05/123']))).token_scopes, ['drive', 'admin.directory.user.alias'], 'whitelisted names only, in manifest order'); assert.deepStrictEqual(J(world({ noToken: true }).ctx.gsaTokenScopes_()), [], 'unreadable = empty'); }
// 2. dry by default: nothing is written, counts say what a live run would do
{ const w = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in'), S('DUN/23/03/063', 'b@lms.org.in')] });
  const r = J(w.ctx.gameStaffAliases_(asked(['KEL/25/05/123', 'DUN/23/03/063'])));
  assert.deepStrictEqual([r.success, r.mode, r.asked, r.resolved, r.would_add, r.added], [true, 'dry', 2, 2, 2, 0]); assert.strictEqual(w.inserted.length, 0);
  assert.strictEqual(J(w.ctx.gameStaffAliases_(asked(['KEL/25/05/123'], 'dry'))).mode, 'dry'); assert.strictEqual(w.inserted.length, 0); }
// 3. live adds only would_add rows, one alias per user, and a second run is idempotent (already_present, nothing added)
{ const w = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in'), S('DUN/23/03/063', 'b@lms.org.in')] });
  const r = J(w.ctx.gameStaffAliases_(asked(['KEL/25/05/123', 'DUN/23/03/063'], 'live')));
  assert.deepStrictEqual([r.mode, r.would_add, r.added, r.failed], ['live', 2, 2, 0]); assert.deepStrictEqual(w.inserted, [['a@lms.org.in', 'kel25_05_123@lms.org.in'], ['b@lms.org.in', 'dun23_03_063@lms.org.in']]);
  const again = J(w.ctx.gameStaffAliases_(asked(['KEL/25/05/123', 'DUN/23/03/063'], 'live')));
  assert.deepStrictEqual([again.already_present, again.would_add, again.added], [2, 0, 0]); assert.strictEqual(w.inserted.length, 2, 'nothing added twice'); }
// 4. conflicts: the address already exists as another user, as someone else's alias, or as a group: counted, never touched
{ const w = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in'), S('KEL/25/05/124', 'b@lms.org.in'), S('KEL/25/05/125', 'c@lms.org.in'), S('KEL/25/05/126', 'd@lms.org.in')],
    users: [['kel25_05_123@lms.org.in', true]], aliases: { 'other@lms.org.in': ['kel25_05_124@lms.org.in'] }, groups: ['kel25_05_125@lms.org.in'] });
  const r = J(w.ctx.gameStaffAliases_(asked(['KEL/25/05/123', 'KEL/25/05/124', 'KEL/25/05/125', 'KEL/25/05/126'], 'live')));
  assert.deepStrictEqual([r.conflict, r.would_add, r.added], [3, 1, 1]); assert.deepStrictEqual(w.inserted, [['d@lms.org.in', 'kel25_05_126@lms.org.in']], 'only the free one was added'); }
// 5. codes that cannot be resolved or do not have the staff shape: counted, never guessed; two codes mapping to one address: one wins
{ const w = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in'), S('TST/1/2/3', 'z@lms.org.in'), S('KEL/25/05/123', 'dup@lms.org.in')] });
  const r = J(w.ctx.gameStaffAliases_(asked(['KEL/25/05/123', 'NOPE/25/05/999', 'TST/1/2/3'], 'live')));
  assert.deepStrictEqual([r.asked, r.resolved, r.no_login, r.refused_pattern], [3, 3, 0, 1 + 1]); assert.strictEqual(w.inserted.length, 1);   // TST/1/2/3 is not the staff shape; the duplicate code collides
  const w2 = world({ staff: [] }); const r2 = J(w2.ctx.gameStaffAliases_(asked(['KEL/25/05/123'], 'live'))); assert.deepStrictEqual([r2.resolved, r2.no_login, r2.would_add, w2.inserted.length], [0, 1, 0, 0]); }
// 6. a Directory that cannot be asked: unchecked, not added; a failed insert is counted, the run goes on
{ const w = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in')], listThrows: true }); const r = J(w.ctx.gameStaffAliases_(asked(['KEL/25/05/123'], 'live'))); assert.deepStrictEqual([r.unchecked, r.would_add, w.inserted.length], [1, 0, 0]);
  const w2 = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in')], getThrows: true }); const r2 = J(w2.ctx.gameStaffAliases_(asked(['KEL/25/05/123'], 'live'))); assert.deepStrictEqual([r2.unchecked, w2.inserted.length], [1, 0], 'a lookup error is never read as "free"');
  const w3 = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in'), S('KEL/25/05/124', 'b@lms.org.in')], insertThrows: 'kel25_05_123@lms.org.in' }); const r3 = J(w3.ctx.gameStaffAliases_(asked(['KEL/25/05/123', 'KEL/25/05/124'], 'live')));
  assert.deepStrictEqual([r3.would_add, r3.added, r3.failed], [2, 1, 1]); }
// 6b. ONE alias per user: two codes that resolve to the same account: the first is added, the second is counted, never added
{ const w = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in'), S('KEL/25/05/124', 'a@lms.org.in'), S('KEL/25/05/125', 'b@lms.org.in')] });
  const r = J(w.ctx.gameStaffAliases_(asked(['KEL/25/05/123', 'KEL/25/05/124', 'KEL/25/05/125'], 'live'))); assert.deepStrictEqual([r.duplicate_user, r.would_add, r.added], [1, 2, 2]); assert.deepStrictEqual(w.inserted, [['a@lms.org.in', 'kel25_05_123@lms.org.in'], ['b@lms.org.in', 'kel25_05_125@lms.org.in']]); }
// 6c. across runs and letter case: an account that already has a DIFFERENT employee-code alias is never given a second; a non-staff alias (a nickname) does not block; E-mail case never splits one user in two
{ const w = world({ staff: [S('KEL/25/05/124', 'a@lms.org.in'), S('KEL/25/05/130', 'n@lms.org.in')], aliases: { 'a@lms.org.in': ['kel25_05_123@lms.org.in'], 'n@lms.org.in': ['nick@lms.org.in', 'kel2794_26@lms.org.in'] } });
  const r = J(w.ctx.gameStaffAliases_(asked(['KEL/25/05/124', 'KEL/25/05/130'], 'live'))); assert.deepStrictEqual([r.duplicate_user, r.would_add, r.added], [1, 1, 1], 'a nickname and a student-shaped alias do not count as a staff alias');
  assert.deepStrictEqual(w.inserted, [['n@lms.org.in', 'kel25_05_130@lms.org.in']]);
  const w2 = world({ staff: [S('KEL/25/05/131', 'Teacher@lms.org.in'), S('KEL/25/05/132', 'teacher@LMS.org.in')] });
  const r2 = J(w2.ctx.gameStaffAliases_(asked(['KEL/25/05/131', 'KEL/25/05/132'], 'live'))); assert.deepStrictEqual([r2.duplicate_user, r2.added], [1, 1]); assert.strictEqual(w2.inserted.length, 1);
  const w3 = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in')], aliases: { 'a@lms.org.in': ['kel25_05_123@lms.org.in'] } }); const r3 = J(w3.ctx.gameStaffAliases_(asked(['KEL/25/05/123'], 'live'))); assert.deepStrictEqual([r3.already_present, r3.duplicate_user, r3.added], [1, 0, 0], 'the same alias again is already_present, not a duplicate'); }
// 6d. WHY unchecked: the dry reply counts the error CLASS (fixed list), never the message; each realistic failure lands in its class
{ const cases = [['Admin SDK API has not been used in project 123 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/admin.googleapis.com', 'not_enabled'], ['AdminDirectory is not defined', 'not_enabled'],
    ['Authorization is required to perform that action.', 'auth'], ['Insufficient Permission', 'auth'], ['Not Authorized to access this resource/api', 'forbidden'], ['Quota exceeded for quota metric', 'quota'], ['Some surprise', 'other']];
  for (const [msg, cls] of cases) {
    const w = world({ staff: [S('KEL/25/05/123', 'secret.person@lms.org.in'), S('KEL/25/05/124', 'other.person@lms.org.in')], listThrows: msg });
    const r = J(w.ctx.gameStaffAliases_(asked(['KEL/25/05/123', 'KEL/25/05/124'])));
    assert.deepStrictEqual([r.unchecked, r.would_add, r.error_classes], [2, 0, { [cls]: 2 }], msg); assert.ok(!/@|person|console\.developers|project 123|surprise/i.test(JSON.stringify(r) + w.log.join('\n')), 'no message text in the reply or the log: ' + cls);
  }
  const ok = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in')] }); assert.deepStrictEqual(J(ok.ctx.gameStaffAliases_(asked(['KEL/25/05/123']))).error_classes, {}, 'no failure: no classes');
  { const d = world({ staff: [S('KEL/25/05/123', 'a.b@lms.org.in'), S('KEL/25/05/124', 'cd@lms.org.in')] }); const rd = J(d.ctx.gameStaffAliases_(asked(['KEL/25/05/123', 'KEL/25/05/124']))); assert.strictEqual(rd.dotless_auth, 1, 'dotless_auth counts emails with no dot before the @'); assert.deepStrictEqual([rd.error_shape, rd.error_scopes], [{}, []], 'shape and scopes are ALWAYS in the reply, empty when nothing failed'); assert.ok(!/cd@|a\.b/.test(JSON.stringify(rd)), 'count only'); }
  // a lookup that fails on the second call is classed too (Users.get forbidden); a plain 404 is never an error
  const g = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in')], getThrows: true }); assert.deepStrictEqual(J(g.ctx.gameStaffAliases_(asked(['KEL/25/05/123']))).error_classes, { quota: 1 });
  const nf = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in')] }); const rn = J(nf.ctx.gameStaffAliases_(asked(['KEL/25/05/123']))); assert.deepStrictEqual([rn.would_add, rn.error_classes], [1, {}]);
  // the editor self test runs EXACTLY the web path's helper (gsaState_) on one synthetic address and logs state + classes + safe detail, never an address
  const mk = (over = {}) => { const w = world(over); w.ctx.Session = { getEffectiveUser: () => ({ getEmail: () => 'admin.person@lms.org.in' }) }; return w; };
  const st = mk(); const r0 = J(st.ctx.gsaSelfTest()); assert.deepStrictEqual([r0.state, r0.errors, r0.detail, r0.groups], ['free', {}, {}, 'ok']); assert.ok(!/@|person/.test(st.log.join('\n')), 'the self test logs no address'); assert.strictEqual(st.inserted.length, 0);
  assert.ok(st.gets.some((k) => /^zz00_00_0@lms\.org\.in$/.test(k)), 'it looked up the synthetic alias, exactly as the web path looks up a staff alias');
  const stub = mk(); stub.ctx.gsaState_ = (a, e, errs, det) => { stub.called = [a, e]; return 'free'; }; stub.ctx.gsaSelfTest(); assert.deepStrictEqual(stub.called, ['zz00_00_0@lms.org.in', 'admin.person@lms.org.in'], 'the self test calls gsaState_ (the same helper)');
  const bad = mk(); bad.ctx.AdminDirectory.Users.get = () => { const e = new Error('Not Authorized to access this resource/api for admin.person@lms.org.in'); e.name = 'GoogleJsonResponseException'; e.details = { code: 403 }; throw e; };
  const r1 = J(bad.ctx.gsaSelfTest()); assert.deepStrictEqual([r1.state, r1.errors, r1.detail], ['unchecked', { forbidden: 1 }, { 'GoogleJsonResponseException:403/users_get': 1 }]); assert.ok(!/@|person/.test(JSON.stringify(r1) + bad.log.join('\n')));
  const gl = mk(); gl.ctx.AdminDirectory.Groups.list = () => { throw new Error('Not Authorized to access this resource/api'); }; const r2 = J(gl.ctx.gsaSelfTest()); assert.deepStrictEqual([r2.state, r2.groups], ['free', 'forbidden']);
  // the web path's reply carries the same fingerprints: name, status, and which call; a ReferenceError has status 0; a bare 4xx in the message is read; a plain 404 on the address is NOT an error
  const ref = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in')] }); ref.ctx.AdminDirectory.Users.Aliases.list = () => { throw new ReferenceError('GSA_X is not defined'); };
  const rr = J(ref.ctx.gameStaffAliases_(asked(['KEL/25/05/123']))); assert.deepStrictEqual([rr.unchecked, rr.error_detail, rr.error_classes], [1, { 'ReferenceError:0/aliases_list': 1 }, { other: 1 }]);
  const four = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in')] }); four.ctx.AdminDirectory.Groups.get = () => { const e = new Error('Invalid Input: groupKey (400)'); throw e; };
  assert.deepStrictEqual(J(four.ctx.gameStaffAliases_(asked(['KEL/25/05/123']))).error_detail, { 'Error:400/groups_get': 1 });
  const healthy = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in')] }); assert.deepStrictEqual(J(healthy.ctx.gameStaffAliases_(asked(['KEL/25/05/123']))).error_detail, {}, 'the two expected 404s of a free address are not errors');
  assert.ok(!/@|person|surprise|Invalid Input/.test(JSON.stringify(J(four.ctx.gameStaffAliases_(asked(['KEL/25/05/123'])))) ), 'no message text or address in the reply');
}
// 6e. the live case (Roster v89): a plain Exception, status 0, whose message matched no class. The reply now also carries a FIXED shape token and any Google scope NAMES the message mentions
{ const mkw = (msg) => { const w = world({ staff: [S('KEL/25/05/123', 'secret.person@lms.org.in'), S('KEL/25/05/124', 'other.person@lms.org.in')] }); w.ctx.AdminDirectory.Users.Aliases.list = () => { throw Object.assign(new Error(msg), { name: 'Exception' }); }; return w; };
  const perm = mkw('You do not have permission to call AdminDirectory.Users.Aliases.list for secret.person@lms.org.in. Required permissions: https://www.googleapis.com/auth/admin.directory.user.alias https://www.googleapis.com/auth/admin.directory.user.readonly');
  const r = J(perm.ctx.gameStaffAliases_(asked(['KEL/25/05/123', 'KEL/25/05/124'])));
  assert.deepStrictEqual([r.error_classes, r.error_detail, r.error_shape], [{ auth: 2 }, { 'Exception:0/aliases_list': 2 }, { perm_required: 2 }]); assert.deepStrictEqual(r.error_scopes, ['admin.directory.user.alias', 'admin.directory.user.readonly']);
  assert.ok(!/@|person/.test(JSON.stringify(r) + perm.log.join('\n')), 'the address in the message never reaches the reply or the log');
  for (const [msg, shape] of [['Invalid argument: userKey', 'invalid_arg'], ['Request failed for admin.googleapis.com returned code 400', 'request_failed'], ['Argument cannot be null: userKey', 'null_arg'], ['Something nobody has seen for x@lms.org.in', 'unknown']]) {
    const w = mkw(msg); const q = J(w.ctx.gameStaffAliases_(asked(['KEL/25/05/123']))); assert.deepStrictEqual(q.error_shape, { [shape]: 1 }, msg); assert.deepStrictEqual(q.error_scopes, []); assert.ok(!/@|nobody|seen/.test(JSON.stringify(q)), 'no message text: ' + msg);
  }
  const st = world(); st.ctx.Session = { getEffectiveUser: () => ({ getEmail: () => 'admin.person@lms.org.in' }) }; st.ctx.AdminDirectory.Users.Aliases.list = () => { throw Object.assign(new Error('You do not have permission to call X. Required permissions: https://www.googleapis.com/auth/admin.directory.user.alias'), { name: 'Exception' }); };
  const sr = J(st.ctx.gsaSelfTest()); assert.deepStrictEqual([sr.state, sr.shape, sr.scopes, sr.detail], ['unchecked', { perm_required: 1 }, ['admin.directory.user.alias'], { 'Exception:0/aliases_list': 1 }]); }
// 6f. G3's probe: a name glued onto a scope URL never leaks; only EXACT manifest scope names are reported
{ const w = world(); const sc = (msg) => J(w.ctx.gsaScopesIn_(new Error(msg)));
  assert.deepStrictEqual(sc('x https://www.googleapis.com/auth/admin.directory.user.john.doe@lms.org.in y'), [], "G3's probe: 'admin.directory.user.john.doe' is dropped");
  assert.deepStrictEqual(sc('https://www.googleapis.com/auth/admin.directory.user.readonly@lms.org.in'), ['admin.directory.user.readonly'], 'a real scope followed by an address: the name only, the address is never captured');
  assert.deepStrictEqual(sc('https://www.googleapis.com/auth/admin.directory.user.readonly.jane'), [], 'text glued onto a real scope name');
  assert.deepStrictEqual(sc('https://www.googleapis.com/auth/admin.directory.user.alias.'), ['admin.directory.user.alias'], 'sentence punctuation is trimmed');
  assert.deepStrictEqual(sc('needs https://www.googleapis.com/auth/drive, https://www.googleapis.com/auth/gmail.send and https://www.googleapis.com/auth/drive'), ['drive', 'gmail.send'], 'deduped, exact names kept');
  assert.deepStrictEqual(sc('https://www.googleapis.com/auth/admin.directory.user https://www.googleapis.com/auth/admin.directory.userx https://www.googleapis.com/auth/not.a.scope'), [], 'a prefix of a name, a longer name, an unknown name: dropped');
  assert.deepStrictEqual(sc('no scopes here for a@lms.org.in'), []);
  // the fixed list is exactly the roster manifest's scope names (a scope added to the manifest must be added here too)
  const names = JSON.parse(fs.readFileSync(path.join(__dirname, '../../apps-script/projects.json'), 'utf8')).roster.manifest.oauthScopes.map((x) => x.replace(/^.*\/auth\//, ''));
  assert.deepStrictEqual([...J(w.ctx.GSA_SCOPE_NAMES)].sort(), [...names].sort(), 'GSA_SCOPE_NAMES = the manifest scope names');
  const probe = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in')] }); probe.ctx.AdminDirectory.Users.Aliases.list = () => { throw Object.assign(new Error('Required permissions: https://www.googleapis.com/auth/admin.directory.user.john.doe@lms.org.in'), { name: 'Exception' }); };
  const pr = J(probe.ctx.gameStaffAliases_(asked(['KEL/25/05/123']))); assert.deepStrictEqual(pr.error_scopes, []); assert.ok(!/john|doe|@/.test(JSON.stringify(pr) + probe.log.join('\n'))); }
// 7. key-gated and strict: wrong or missing key, bad mode, empty / over-long / malformed code lists
{ const w = world({ staff: [S('KEL/25/05/123', 'a@lms.org.in')] });
  for (const bad of [{ codes: ['KEL/25/05/123'] }, { key: 'wrong', codes: ['KEL/25/05/123'] }, null]) assert.deepStrictEqual(J(w.ctx.gameStaffAliases_(bad)), { success: false, error: 'not_authorized' });
  for (const bad of [{ key: KEY, codes: [] }, { key: KEY }, { key: KEY, codes: 'KEL/25/05/123' }, { key: KEY, codes: Array.from({ length: 201 }, (_, i) => 'KEL/25/05/' + i) }, { key: KEY, codes: ['KEL/25/05/123 ; DROP'] }, { key: KEY, codes: ['KEL/25/05/123'], mode: 'LIVE' }, { key: KEY, codes: ['KEL/25/05/123'], mode: true }, { key: KEY, codes: ['KEL/25/05/123'], mdoe: 'live' }, { key: KEY, codes: ['KEL/25/05/123'], live: true }, { key: KEY, codes: ['KEL/25/05/123'], mode: 'live', dry: false }])
    assert.deepStrictEqual(J(w.ctx.gameStaffAliases_(bad)), { success: false, error: 'bad_input' }, JSON.stringify(bad).slice(0, 60));
  assert.strictEqual(w.inserted.length, 0); assert.strictEqual(w.gets.length, 0, 'no Directory call before the key and the input are checked'); }
// 8. counts only: the reply and the log carry no code, name or address
{ const w = world({ staff: [S('KEL/25/05/123', 'a.person@lms.org.in')] }); const r = w.ctx.gameStaffAliases_(asked(['KEL/25/05/123'], 'live'));
  assert.deepStrictEqual(Object.keys(J(r)).sort(), ['added', 'already_present', 'asked', 'conflict', 'dotless_auth', 'duplicate_user', 'error_classes', 'error_detail', 'error_scopes', 'error_shape', 'failed', 'mode', 'no_login', 'refused_pattern', 'resolved', 'success', 'token_scopes', 'unchecked', 'would_add']);
  assert.ok(!/@|kel25|person|KEL\//i.test(JSON.stringify(r) + w.log.join('\n')), 'no address, code or name in the reply or the log'); }
// 9. house rules: wired into the Roster's doPost behind the key gate; only the alias API writes; no const/let at top level
assert.ok(!/^(const|let)\s/m.test(src));
assert.ok(/body\.action === 'gameStaffAliases'\) return staffJsonOut_\(gameStaffAliases_\(body\)\)/.test(fs.readFileSync(path.join(__dirname, '../../apps-script/employee-roster.gs'), 'utf8')), 'dispatched from doPost');
assert.ok(!/AdminDirectory\.(Users\.(insert|patch|update|remove|makeAdmin)|Groups\.(insert|patch|update|remove)|Members)/.test(src.replace(/^\s*\/\/.*$/gm, '')), 'only Users.Aliases.insert writes');
const pj = JSON.parse(fs.readFileSync(path.join(__dirname, '../../apps-script/projects.json'), 'utf8'));
assert.ok(pj.roster.files.includes('staff-alias'));
// EVERY AdminDirectory call in the alias code has a scope in the manifest that lets it run (the vm mock cannot show a missing scope, G3). Accepted scopes per Google's Directory reference.
{
  const NEEDS = { 'Users.Aliases.list': ['user.alias', 'user.alias.readonly', 'user', 'user.readonly'], 'Users.Aliases.insert': ['user.alias', 'user'], 'Users.get': ['user.readonly', 'user'], 'Groups.get': ['group.readonly', 'group'], 'Groups.list': ['group.readonly', 'group'] };
  const have = new Set(pj.roster.manifest.oauthScopes.map((x) => x.replace(/^.*\/auth\//, '')));
  const calls = [...new Set([...src.replace(/^\s*\/\/.*$/gm, '').matchAll(/AdminDirectory\.([A-Za-z.]+?)\(/g)].map((m) => m[1]))];
  assert.ok(calls.length >= 5, 'the calls were found: ' + calls);
  for (const c of calls) { assert.ok(NEEDS[c], 'a Directory call with no scope mapping: ' + c); assert.ok(NEEDS[c].some((x) => have.has('admin.directory.' + x)), c + ' has no scope in the roster manifest (needs one of ' + NEEDS[c].join(', ') + ')'); }
}
// the roster manifest: EXACTLY what is live (spreadsheets, drive, external_request, scriptapp) + the four new ones, nothing from the never-live repo manifest
const G = 'https://www.googleapis.com/auth/';
assert.deepStrictEqual(pj.roster.manifest.oauthScopes, ['spreadsheets', 'drive', 'script.external_request', 'script.scriptapp', 'admin.directory.user.alias', 'admin.directory.user.readonly', 'admin.directory.group.readonly', 'admin.directory.group.member.readonly', 'gmail.send'].map((x) => G + x));
assert.deepStrictEqual(pj.roster.manifest.enabledAdvancedServices.map((x) => x.userSymbol), ['AdminDirectory', 'Gmail']);
console.log('staff-alias: ok');
