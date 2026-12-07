// node tests/payroll/test-game-pay-add-hire.js -- N3 hires to payroll: game-pay.gs gamePayAddHire. Loads game-pay.gs alone in a vm with fakes
// for the Salary Master (payMasterLatest_), payNewMasterRow_, the lock and the log. Checks the key, Owner only, the school, the inputs, the
// idempotent repeat, a different Basic refused, and that no figure reaches a refusal or the log. Synthetic data only (public repo).
'use strict';
const assert = require('assert');
const fs = require('fs'), path = require('path'), vm = require('vm');
const KEY = 'k'.repeat(40);
const BASIC = 12500;
const calls = [], tabs = {}, master = {};
let boom = null;
const insert = (n) => { const rows = []; tabs[n] = { rows, getLastRow: () => rows.length, appendRow: (r) => rows.push(r) }; return tabs[n]; };
const SS = { getSheetByName: (n) => tabs[n] || null, insertSheet: insert };
const g = {
  PAY_ALLOWLIST_SHEET_ID: 'x', PAY_MEMO: new Map(),
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => ({ GAME_KEY: KEY })[k] || null }) },
  SpreadsheetApp: { flush: () => {}, openById: () => ({ getSheets: () => [{ getDataRange: () => ({ getValues: () => [['Email', 'Name', 'Campus', 'Role'],
    ['owner@x.test', 'O', 'ALL', 'Owner'], ['principal@x.test', 'P', 'LMS2', 'Principal']] }) }] }) },
  LockService: { getScriptLock: () => ({ waitLock: () => calls.push(['lock']), releaseLock: () => calls.push(['release']) }) },
  payOpen_: () => SS,
  payMasterLatest_: () => Object.assign({}, master),
  payLocks_: (ss, month) => (g.__locked || {})[month] || {},
  payEntity_: (v) => String(v || '').replace(/\s+/g, '').toUpperCase(),
  payNewMasterRow_: (ss, d, caller) => {
    if (boom) throw new Error(boom);
    calls.push(['payNewMasterRow_', JSON.parse(JSON.stringify(d)), caller.email]);
    master[d.code] = { row: { 'Employee Code': d.code, 'Name': d.name, 'Entity': d.entity, 'Full Basic': d.fullBasic } };
  },
};
vm.createContext(g);
new vm.Script(fs.readFileSync(path.join(__dirname, '../../apps-script/game-pay.gs'), 'utf8')).runInContext(g);
const call = (extra, params) => JSON.parse(JSON.stringify(g.gamePayDispatch_(Object.assign({ action: 'gamePayAddHire', key: KEY, role: 'owner', email: 'owner@x.test',
  campuses: ['LMS2'], params }, extra))));
const P = { code: 'KEL/26/12/001', name: 'Test Person', campus: 'lms2', designation: 'PRT', doj: '2026-12-14', fullBasic: String(BASIC), epf: '1', tuition: '0' };
const writes = () => calls.filter((c) => c[0] === 'payNewMasterRow_');
const noFigure = (r) => assert.ok(!JSON.stringify(r).includes(String(BASIC)) && !JSON.stringify(r).includes('9999'), 'a figure leaked: ' + JSON.stringify(r));

// the gate: bad key, non-owner (by role and by the Allowlist), a school the proxy does not give
assert.deepStrictEqual(call({ key: 'wrong' }, P), { success: false, error: 'not_authorized' });
assert.deepStrictEqual(call({ key: undefined }, P), { success: false, error: 'not_authorized' });
for (const [email, role] of [['principal@x.test', 'owner'], ['owner@x.test', 'principal'], ['stranger@x.test', 'owner'], [null, 'owner']])
  assert.strictEqual(call({ email, role }, P).data.code, 'not_authorized', email + ' ' + role);
assert.strictEqual(call({ campuses: ['LMS1'] }, P).data.code, 'not_found');
// bad inputs: code, date, name, Basic, epf
for (const bad of [{ code: 'kel/26/12/001' }, { code: 'KEL/26/12/1' }, { code: 'KEL-26-12-001' }, { code: '' }, { doj: '14/12/2026' }, { name: ' ' },
  { fullBasic: '0' }, { fullBasic: 'abc' }, { fullBasic: '-5' }, { epf: 'Y' }]) {
  const r = call({}, { ...P, ...bad });
  assert.deepStrictEqual(r.data, { ok: false, code: 'bad_input' }, JSON.stringify(bad));
}
assert.strictEqual(writes().length, 0, 'nothing written for a refused call');

// happy path: one Salary Master row with the contract's fields, inside the lock; logged without a figure
let r = call({}, P);
assert.deepStrictEqual(r, { success: true, data: { ok: true, added: true } });
assert.deepStrictEqual(writes()[0], ['payNewMasterRow_', { code: 'KEL/26/12/001', name: 'Test Person', entity: 'LMS2', designation: 'PRT', doj: '2026-12-14',
  fullBasic: BASIC, epf: true, rrf: true, tuition: 0, remarks: 'Added from the game' }, 'owner@x.test']);
const i = calls.findIndex((c) => c[0] === 'payNewMasterRow_');
assert.deepStrictEqual([calls[i - 1][0], calls[i + 1][0]], ['lock', 'release'], 'written inside the script lock');
assert.strictEqual(g.PAY_MEMO, null, 'reads fresh');
const log = JSON.parse(JSON.stringify(tabs['Game Actions'].rows));
assert.deepStrictEqual(log[1].slice(1), ['owner@x.test', 'hire added', '2026-12', 'LMS2']);
noFigure(log);

// idempotent repeat: same Basic = already, nothing written again, nothing logged again
r = call({}, P);
assert.deepStrictEqual(r, { success: true, data: { ok: true, already: true } });
assert.strictEqual(writes().length, 1);
assert.strictEqual(tabs['Game Actions'].rows.length, 2);
// a different Basic is refused, with no figure in the reply
r = call({}, { ...P, fullBasic: '9999' });
assert.deepStrictEqual(r, { success: true, data: { ok: false, code: 'already_on_payroll' } });
assert.strictEqual(writes().length, 1);
noFigure(r);

// guardian: a code that is on payroll for someone else (a different name, or another school) is NOT reported as done
r = call({}, { ...P, name: 'Someone Else' });
assert.deepStrictEqual(r, { success: true, data: { ok: false, code: 'code_taken' } }); assert.strictEqual(writes().length, 1);
// guardian: a formula in the name or post is stored as text (a quote in front), never as a live formula
r = call({}, { ...P, code: 'KEL/26/12/010', name: '=HYPERLINK("http://x.invalid")', designation: '+SUM(A:A)' });
assert.deepStrictEqual(r.data, { ok: true, added: true });
assert.deepStrictEqual([writes()[1][1].name, writes()[1][1].designation], ['\'=HYPERLINK("http://x.invalid")', '\'+SUM(A:A)']);
// guardian: the code's prefix must be the school's; an impossible date is refused; a locked joining month is refused
assert.deepStrictEqual(call({ campuses: ['LMS1'] }, { ...P, campus: 'LMS1' }).data, { ok: false, code: 'campus_mismatch' });
assert.strictEqual(call({}, { ...P, code: 'KEL/26/12/011', name: 'Bad Date', doj: '2026-02-31' }).data.code, 'bad_input');
g.__locked = { '2026-12': { LMS2: true } };
assert.deepStrictEqual(call({}, { ...P, code: 'KEL/26/12/012', name: 'Locked Test' }).data, { ok: false, code: 'month_locked' });
g.__locked = {};
const before = writes().length; assert.strictEqual(call({}, { ...P, code: 'KEL/26/12/012', name: 'Locked Test' }).data.added, true); assert.strictEqual(writes().length, before + 1);

// runbook G11: a different code for a name already ACTIVE on payroll is a likely duplicate: refused, nothing written (a Left person does not block)
master['KEL/20/01/050'] = { row: { 'Employee Code': 'KEL/20/01/050', 'Name': 'Twin Name', 'Entity': 'LMS2', 'Status (Active/Left)': 'Active', 'Full Basic': 1 } };
master['KEL/19/01/051'] = { row: { 'Employee Code': 'KEL/19/01/051', 'Name': 'Old Name', 'Entity': 'LMS2', 'Status (Active/Left)': 'Left', 'Full Basic': 1 } };
const w0 = writes().length;
assert.deepStrictEqual(call({}, { ...P, code: 'KEL/26/12/030', name: 'twin  NAME' }).data, { ok: false, code: 'maybe_duplicate' }); assert.strictEqual(writes().length, w0);
assert.strictEqual(call({}, { ...P, code: 'KEL/26/12/031', name: 'Old Name' }).data.added, true);

// a thrown error: plain words when safe, never the Basic
boom = 'Unknown school: LMS2';
assert.deepStrictEqual(call({}, { ...P, code: 'KEL/26/12/002', name: 'Boom A' }).data, { ok: false, code: 'refused', say: 'Unknown school: LMS2' });
boom = 'Full Basic ' + BASIC + ' is wrong';
r = call({}, { ...P, code: 'KEL/26/12/003', name: 'Boom B' });
assert.deepStrictEqual(r.data, { ok: false, code: 'refused' }); noFigure(r);
boom = 'Basic 9999 off'; // 4 digits slip past gamePaySay_'s own 5-digit filter: the Basic check catches it
r = call({}, { ...P, code: 'KEL/26/12/004', name: 'Boom C', fullBasic: '9999' });
assert.deepStrictEqual(r.data, { ok: false, code: 'refused' }); noFigure(r);
boom = null;
assert.strictEqual(calls.filter((c) => c[0] === 'lock').length, calls.filter((c) => c[0] === 'release').length, 'the lock is always released');
console.log('ok: test-game-pay-add-hire (key, Owner, school, inputs, idempotent, different Basic refused, no figures in refusals or the log)');
