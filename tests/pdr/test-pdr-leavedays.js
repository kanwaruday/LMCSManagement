// gamePdrLeaveDays in principal-dr.gs: owner only, key-gated, one school, approved leave days as {code,date,type,half}; complete only when whole. Usage: node tests/pdr/test-pdr-leavedays.js
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const rd = (f) => fs.readFileSync(path.join(__dirname, '../../apps-script', f), 'utf8');
const row = (id, campus, email, status, type, from, to) => { const r = new Array(33).fill(''); r[0] = id; r[1] = campus; r[2] = 'Leave'; r[11] = email; r[13] = status; r[25] = type; r[26] = from; r[27] = to; return r; };
let rows, codes;
const stub = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : stub()), apply: () => stub(), construct: () => stub() });
const sb = { PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'k' }) }, Logger: { log() {} }, aprValues_: () => rows(), tpAuthEmailToCode_: () => codes() };
['DriveApp', 'CacheService', 'LockService', 'Utilities', 'UrlFetchApp', 'ContentService', 'MailApp', 'Session', 'CalendarApp', 'ScriptApp', 'SpreadsheetApp'].forEach((n) => { sb[n] = stub(); });
const ctx = vm.createContext(sb);
vm.runInContext(rd('approvals-leave.gs'), ctx, { filename: 'approvals-leave.gs' }); vm.runInContext(rd('principal-dr.gs'), ctx, { filename: 'principal-dr.gs' });
const call = (b) => JSON.parse(JSON.stringify(vm.runInContext('pdrGame_(' + JSON.stringify(b) + ')', ctx)));
const refused = (r) => !r.success || r.data.ok === false;   // the game dispatch words a refusal as {success:true, data:{ok:false, code}}; the importer needs data.ok
const req = (o) => ({ action: 'gamePdrLeaveDays', key: 'k', role: 'owner', campus: 'LMS1', params: { from: '2026-12-07', to: '2026-12-31' }, ...o });
rows = () => [['h'], row('1', 'LMS1', 'a@x.in', 'Approved', 'Casual Leave', '2026-12-08', '2026-12-09'), row('2', 'LMS1', 'b@x.in', 'Approved', 'Half Leave', '2026-12-10', '2026-12-10'),
  row('3', 'LMS2', 'c@x.in', 'Approved', 'Casual Leave', '2026-12-08', '2026-12-08'), row('4', 'LMS1', 'a@x.in', 'Pending', 'Casual Leave', '2026-12-15', '2026-12-15')];
codes = () => ({ 'a@x.in': '101', 'b@x.in': '102' });
let r = call(req({}));
assert.strictEqual(r.success, true); assert.strictEqual(r.data.complete, true);
assert.deepStrictEqual(r.data.days.map((d) => d.code + d.date + d.type), ['1012026-12-08Casual Leave', '1012026-12-09Casual Leave', '1022026-12-10Half Leave']);   // LMS1 and Approved only
assert.ok(r.data.days.every((d) => d.half === null));                                  // no type records a side: never guessed from the name
vm.runInContext("APR_LV_TYPES['Half Leave'].half = 'am'", ctx);
assert.strictEqual(call(req({})).data.days[2].half, 'am');                              // read from the type's config
codes = () => ({ 'a@x.in': '101' });
assert.strictEqual(call(req({})).data.complete, false);                                 // someone without a code: not complete
codes = () => { throw new Error('x'); };
assert.strictEqual(call(req({})).data.complete, false);                                 // roster unavailable: codes are '' -> not complete
rows = () => { throw new Error('boom'); };
assert.ok(refused(call(req({}))));                                       // read failed: a refusal, never an empty answer
assert.strictEqual(call(req({ key: 'bad' })).error, 'not_authorized');
assert.ok(refused(call(req({ role: 'principal' }))));
assert.ok(refused(call(req({ campus: 'HES' }))));
assert.ok(refused(call(req({ params: { from: '2026-12-31', to: '2026-12-07' } }))));
assert.ok(refused(call(req({ params: { from: '2026-01-01', to: '2027-12-31' } }))));
console.log('pdr leave days: ok');
