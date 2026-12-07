// node tests/roster/test-game-staff-master-add.js -- N3 hires to payroll: game-staff-master.gs gameStaffMasterAdd (a game hire onto EmpMaster +
// EmpSalary with the game's code). Loads the WHOLE Roster project (projects.json) in a vm as one load check, posts through doPost, fake sheets.
// Checks the key, Owner only, the school, the code (and its prefix against the school), the rows written, the idempotent repeat, the cache bust,
// and that replies are codes only. Synthetic rows only (public repo).
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const here = path.join(__dirname, '../../apps-script');
const projects = JSON.parse(fs.readFileSync(path.join(here, 'projects.json'), 'utf8'));
const KEY = 'k'.repeat(40);
assert.ok(projects.roster.files.includes('game-staff-master'), 'listed under roster');

const fakeSheet = (rows) => ({
  rows,
  getLastColumn: () => rows[0].length,
  getRange: () => ({ getValues: () => [rows[0].slice()] }),
  getDataRange: () => ({ getValues: () => rows.map((r) => r.slice()) }),
  appendRow: (r) => rows.push(r),
});
let EMP, busts, locks, failOpen;
function reset() {
  EMP = {
    EmpMaster: fakeSheet([['DateOfJoining', 'SchoolCode', 'EmployeeCode', 'Name', 'Role', 'ReportsTo', 'Status'], ['', 'LMS2', 'KEL/20/01/001', 'Staff Alpha', 'PRT', '', 'Active']]),
    EmpSalary: fakeSheet([['EmployeeCode', 'Name', 'Designation', 'Department'], ['KEL/20/01/001', 'Staff Alpha', 'PRT', 'Teaching'], ['KEL/20/01/002', 'Staff Beta', 'PRT', 'Teaching'], ['KEL/20/01/003', 'Staff Gamma', 'prt', 'Other']]),
  };
  busts = 0; locks = []; failOpen = false;
}
function boot() {
  const stub = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : stub()), apply: () => stub(), construct: () => stub() });
  const ctx = { console: { log() {}, info() {}, warn() {}, error() {} }, JSON, Date, Math, Object, Array, String, Number, RegExp, Error, encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN };
  ['DriveApp', 'Logger', 'HtmlService', 'Session', 'MailApp', 'GmailApp', 'CalendarApp', 'Drive', 'UrlFetchApp', 'CacheService', 'Utilities', 'LockService'].forEach((s) => { ctx[s] = stub(); });
  ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => ({ ROSTER_GAME_KEY: KEY })[k] ?? null, setProperty: () => {} }) };
  ctx.ContentService = { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType: () => ({ body: s }), body: s }) };
  ctx.SpreadsheetApp = { flush: () => {}, openById: () => ({ getSheetByName: () => null }) };
  vm.createContext(ctx);
  vm.runInContext(projects.roster.files.map((f) => fs.readFileSync(path.join(here, f.includes('/') ? f : f + '.gs'), 'utf8')).join('\n;\n'), ctx, { filename: 'roster.gs' }); // the whole-project load check
  ctx.hrfSelfSetup_ = () => {};
  ctx.openEmpWorkbook_ = () => { if (failOpen) throw new Error('Staff Alpha KEL/20/01/001 12500'); return { getSheetByName: (n) => EMP[n] || null }; };
  ctx.bustStaffListCache_ = () => { busts++; };
  ctx.LockService = { getScriptLock: () => ({ waitLock: () => locks.push('lock'), releaseLock: () => locks.push('release') }) };
  return (extra, params) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(Object.assign({ action: 'gameStaffMasterAdd', key: KEY, role: 'owner', email: 'owner@x.test', campuses: ['LMS2'], params }, extra)) } }).body);
}
const P = { code: 'KEL/26/12/001', name: 'Test Person', campus: 'LMS2', designation: 'PRT', doj: '2026-12-14' };
reset();
const post = boot();
const untouched = () => { assert.strictEqual(EMP.EmpMaster.rows.length, 2); assert.strictEqual(EMP.EmpSalary.rows.length, 4); assert.strictEqual(busts, 0); };

// bad key (missing, wrong, near miss)
for (const key of [undefined, '', 'wrong', KEY.slice(1), KEY + 'x']) assert.deepStrictEqual(post({ key }, P), { success: false, error: 'not_authorized' }, String(key));
// non-owner
for (const role of ['principal', 'coordinator', 'teacher', undefined]) assert.deepStrictEqual(post({ role }, P), { success: true, data: { ok: false, code: 'not_authorized' } }, String(role));
// a school the proxy does not give this Owner
assert.strictEqual(post({ campuses: ['LMS1'] }, P).data.code, 'not_found');
assert.strictEqual(post({ campuses: undefined }, P).data.code, 'not_found');
// bad code / inputs
for (const bad of [{ code: 'kel/26/12/001' }, { code: 'KEL/26/12/01' }, { code: 'KEL-26-12-001' }, { code: '' }, { name: '' }, { doj: '14-12-2026' }, { doj: '2026-13-45' }])
  assert.strictEqual(post({}, { ...P, ...bad }).data.code, 'bad_input', JSON.stringify(bad));
// a prefix that does not match the campus
assert.strictEqual(post({}, { ...P, code: 'KUL/26/12/001' }).data.code, 'campus_mismatch');
assert.strictEqual(post({ campuses: ['LMS1', 'LMS2'] }, { ...P, campus: 'LMS1', code: 'KEL/26/12/001' }).data.code, 'campus_mismatch');
untouched();

// happy path: EmpMaster with the game's code, EmpSalary with the inferred Department (most PRTs are Teaching), cache busted, inside the lock
let r = post({}, P);
assert.deepStrictEqual(r, { success: true, data: { ok: true, added: true } });
const m = EMP.EmpMaster.rows[2];
assert.deepStrictEqual(m.slice(1), ['LMS2', 'KEL/26/12/001', 'Test Person', 'PRT', '', 'Active']);
assert.ok(m[0] instanceof Date && m[0].toISOString().startsWith('2026-12-14'));
assert.deepStrictEqual(EMP.EmpSalary.rows[4], ['KEL/26/12/001', 'Test Person', 'PRT', 'Teaching']);
assert.strictEqual(busts, 1);
assert.deepStrictEqual(locks, ['lock', 'release']);

// idempotent repeat: already, no second row
r = post({}, P);
assert.deepStrictEqual(r, { success: true, data: { ok: true, already: true } });
assert.strictEqual(EMP.EmpMaster.rows.length, 3); assert.strictEqual(EMP.EmpSalary.rows.length, 5);
// a half-done earlier push (EmpMaster written, EmpSalary missing): the retry says already AND fills the EmpSalary row
EMP.EmpSalary.rows.pop();
assert.deepStrictEqual(post({}, P).data, { ok: true, already: true });
assert.strictEqual(EMP.EmpSalary.rows.length, 5);

// guardian: an existing code is "already" only for the SAME person; another name on that code is refused and nothing is filled in
const rowsBefore = [EMP.EmpMaster.rows.length, EMP.EmpSalary.rows.length];
assert.deepStrictEqual(post({}, { ...P, code: 'KEL/20/01/001', name: 'Different Person' }).data, { ok: false, code: 'code_taken' });
assert.deepStrictEqual([EMP.EmpMaster.rows.length, EMP.EmpSalary.rows.length], rowsBefore);
assert.deepStrictEqual(post({}, { ...P, code: 'KEL/20/01/001', name: ' staff   ALPHA ' }).data, { ok: true, already: true }, 'same person, spacing and case aside');
// guardian: a formula in the name or post is stored as text, never as a live formula; an impossible date is refused
const r2 = post({}, { ...P, code: 'KEL/26/12/020', name: '=IMAGE("http://x.invalid")', designation: '@cmd' });
assert.deepStrictEqual(r2.data, { ok: true, added: true });
const added = EMP.EmpMaster.rows[EMP.EmpMaster.rows.length - 1];
assert.ok(added.every((c) => typeof c !== 'string' || !/^[=+\-@]/.test(c)), 'no cell starts a formula: ' + JSON.stringify(added));
assert.ok(EMP.EmpSalary.rows[EMP.EmpSalary.rows.length - 1].every((c) => typeof c !== 'string' || !/^[=+\-@]/.test(c)));
assert.strictEqual(post({}, { ...P, code: 'KEL/26/12/021', doj: '2026-02-31' }).data.code, 'bad_input');

// runbook G11: an ACTIVE person with this name under another code is a likely duplicate: refused, nothing written; an Inactive one does not block
EMP.EmpMaster.rows.push(['', 'LMS2', 'KEL/20/01/060', 'Twin Name', 'PRT', '', 'Active'], ['', 'LMS2', 'KEL/19/01/061', 'Old Name', 'PRT', '', 'Inactive']);
const nrows = EMP.EmpMaster.rows.length;
assert.deepStrictEqual(post({}, { ...P, code: 'KEL/26/12/030', name: 'twin NAME' }).data, { ok: false, code: 'maybe_duplicate' }); assert.strictEqual(EMP.EmpMaster.rows.length, nrows);
assert.strictEqual(post({}, { ...P, code: 'KEL/26/12/031', name: 'Old Name' }).data.added, true);

// a failure is a code only: no row text, no figure
failOpen = true;
r = post({}, { ...P, code: 'KEL/26/12/002' });
assert.deepStrictEqual(r, { success: true, data: { ok: false, code: 'write_failed' } });
assert.ok(!/Staff Alpha|12500/.test(JSON.stringify(r)));
assert.strictEqual(locks.filter((x) => x === 'lock').length, locks.filter((x) => x === 'release').length, 'the lock is always released');
console.log('ok: test-game-staff-master-add (key, Owner, school, code and prefix, rows with the game code, idempotent, half-done retry, codes only)');
