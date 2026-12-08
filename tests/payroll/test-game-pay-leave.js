// node tests/payroll/test-game-pay-leave.js -- N3 attendance sheet upload (game-pay-leave.gs). Boots the REAL payroll.gs + payroll-calc.gs on the
// fake org (harness + fixtures: synthetic only, public repo), then loads game-pay.gs and game-pay-leave.gs beside them. Checks: the gate; the staged
// file (bad shapes, a missing part, a code twice); that the preview is payLeaveConvert_ and nothing else (compared with a direct call); unmatched codes;
// the confirmation (a wrong one writes nothing); the write (Leave Records + Paid Days, nothing else); a locked school; no figure or remark in the log.
'use strict';
const assert = require('assert');
const fs = require('fs'), path = require('path');
const vm = require('vm');
const { boot } = require('./harness');
const { buildFixture } = require('./fixtures');

const KEY = 'k'.repeat(40);
const h = boot(buildFixture());
h.ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => ({ GAME_KEY: KEY })[k] || null }) };
for (const f of ['game-pay.gs', 'game-pay-leave.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../../apps-script', f), 'utf8'), h.ctx, { filename: f });
const M = '2027-09'; // 30 days
const UP = 'Up0123456789ab';
const call = (action, params, extra) => JSON.parse(JSON.stringify(h.ctx.gamePayDispatch_(Object.assign({ action, key: KEY, role: 'owner', email: 'owner@test.lms', campuses: ['LMS1', 'LMS2'], params }, extra))));
// a row = [code, Opening, CL, LateLeave, ShortLeave, HalfDay, Leave, Absent, SpecialDayAbsent, CompensatoryLeave]
const A = ['FOX/24/02/090', 0, 0, 3, 1, 0, 0, 0, 0, 0];   // PRT, LMS1: 3 late + 1 short = 1.08, no balance -> unpaid
const B = ['FOX/23/09/104', 3, 0, 0, 0, 0, 0, 1, 0, 0];  // Helper, LMS1: absent = 2 days, 3 CL in hand -> CL
const C = ['OWL/24/01/050', 0, 0, 0, 0, 0, 1, 0, 0, 0];  // LMS2 person: not this school
const Z = ['ZZZ/00/00/001', 0, 1, 0, 0, 0, 0, 0, 0, 0];  // nobody
const stage = (rows, upload = UP, parts = 1, part = 0) => call('gamePayLeaveStage', { upload, part: String(part), parts: String(parts), rows: JSON.stringify(rows) });
const preview = (extra) => call('gamePayLeavePreview', Object.assign({ month: M, school: 'LMS1', upload: UP, parts: '1' }, extra));
const leaveRows = () => { const t = h.ctx.payRows_(h.ctx.payOpen_().getSheetByName('Leave Records')); return t; };
const no = (r, code) => assert.deepStrictEqual([r.success, r.data.ok, r.data.code], [true, false, code], JSON.stringify(r));

// the gate
assert.deepStrictEqual(call('gamePayLeaveStage', {}, { key: 'wrong' }), { success: false, error: 'not_authorized' });
for (const [email, role] of [['principal@test.lms', 'owner'], ['owner@test.lms', 'principal'], ['stranger@x.test', 'owner']]) no(call('gamePayLeaveStage', {}, { email, role }), 'not_authorized');
assert.deepStrictEqual(call('gamePayLeaveFoo', {}), { success: false, error: 'unknown_action' });
no(preview({ school: 'LMS3' }), 'not_found'); // a school the proxy does not give this Owner

// the staged file: bad shapes are refused at the door, a missing part is refused at preview
for (const bad of [[A.slice(0, 5)], [[...A.slice(0, 3), 1.5, ...A.slice(4)]], [[...A.slice(0, 3), -1, ...A.slice(4)]], [[...A.slice(0, 3), '3', ...A.slice(4)]], [['fox/24/02/090', ...A.slice(1)]], [[...A.slice(0, 1), 400, ...A.slice(2)]], 'x'])
  no(stage(bad), 'refused');
assert.ok(stage([A]).data.staged);
no(preview({ parts: '2' }), 'refused'); // part 1 never came
assert.ok(stage([A, A]).data.staged, 'staging itself accepts it');
no(preview(), 'refused'); // the same code twice
assert.ok(stage([A, B, C, Z]).data.staged);

// the preview IS payLeaveConvert_
let p = preview();
assert.strictEqual(p.data.ok, true, JSON.stringify(p));
assert.deepStrictEqual(p.data.unmatched.sort(), [C[0], Z[0]].sort(), 'another school and a stranger need the Owner');
const a = p.data.people.find((x) => x.code === A[0]), b = p.data.people.find((x) => x.code === B[0]);
const want = (counts, cl, vacRule) => h.ctx.payLeaveConvert_({ counts, clBalance: cl, compBalance: 0, vacRule }, 30);
let w = want({ late: 3, short: 1 }, 0, 'Full');
assert.deepStrictEqual([a.charged, a.compUsed, a.clUsed, a.unpaidLeave, a.paidDays], [w.charged, w.compUsed, w.clUsed, w.unpaidLeave, w.paidDays]);
assert.strictEqual(a.paidDays, 28.92); assert.strictEqual(a.changesPay, true); assert.strictEqual(a.paidDaysNow, 30);
w = want({ absent: 1 }, 3, 'Half');
assert.deepStrictEqual([b.charged, b.clUsed, b.unpaidLeave, b.paidDays], [w.charged, w.clUsed, w.unpaidLeave, w.paidDays]);
assert.deepStrictEqual([b.charged, b.clUsed, b.paidDays, b.changesPay], [2, 2, 30, false], 'covered by CL: nothing changes in pay');
assert.ok(!JSON.stringify(p).includes('Remarks'));

// the confirmation: a wrong count writes nothing at all
const before = JSON.stringify(leaveRows());
for (const bad of [{ changed: '0', skipped: '2' }, { changed: '1', skipped: '0' }, {}])
  no(call('gamePayLeaveApply', { month: M, school: 'LMS1', upload: UP, parts: '1', file: 'x.xlsx', ...bad }), 'refused');
assert.strictEqual(JSON.stringify(leaveRows()), before, 'a refused apply wrote nothing');

// apply: the right confirmation
let r = call('gamePayLeaveApply', { month: M, school: 'LMS1', upload: UP, parts: '1', file: 'LMS 1 Sep (final).xlsx', changed: '1', skipped: '2' });
assert.deepStrictEqual(r, { success: true, data: { ok: true, people: 2, changed: 1, skipped: 2 } });
const lr = leaveRows();
assert.deepStrictEqual(lr.map((x) => x['Employee Code']).sort(), [A[0], B[0]].sort());
assert.strictEqual(lr.find((x) => x['Employee Code'] === A[0])['Paid Days'], 28.92);
const reg = h.call('month', { month: M }).rows;
assert.strictEqual(reg.find((x) => x.code === A[0]).paidDays, 28.92, 'the register uses it');
assert.strictEqual(reg.find((x) => x.code === C[0]).paidDays, 30, 'a skipped code changed nothing');
const log = h.ctx.payRows_(h.ctx.payOpen_().getSheetByName('Game Actions')).map((x) => JSON.stringify(x)).join('\n');
assert.match(log, /attendance sheet: LMS 1 Sep \(final\)\.xlsx \(2 people, 1 changed, 2 skipped\)/);
assert.ok(!/28\.92|1\.08/.test(log), 'no figure in the log');

// a repeat of the same file changes nothing more; then a locked school refuses the whole file
r = call('gamePayLeaveApply', { month: M, school: 'LMS1', upload: UP, parts: '1', file: 'x.xlsx', changed: '0', skipped: '2' });
assert.strictEqual(r.data.ok, true, 'same file again: already in force, so nothing changes in pay');
['staff', 'leave', 'adjustments', 'holds', 'review'].forEach((step) => h.call('markstep', { month: M, entity: 'LMS1', step, done: true }));
assert.ok(h.call('lock', { month: M, entity: 'LMS1' }).locked.LMS1);
const mid = JSON.stringify(leaveRows());
stage([[...A.slice(0, 3), 9, ...A.slice(4)], B]);
no(preview(), 'refused');
no(call('gamePayLeaveApply', { month: M, school: 'LMS1', upload: UP, parts: '1', file: 'x.xlsx', changed: '1', skipped: '0' }), 'refused');
assert.strictEqual(JSON.stringify(leaveRows()), mid, 'a locked school is never written');
console.log('game-pay-leave: all passed');
// the counts-only fit check Jarvis runs: per-school headcount on the Salary Master, nothing personal
const fit = JSON.parse(JSON.stringify(h.ctx.gamePayLeaveFit_(M)));
assert.strictEqual(fit.fits, true); assert.strictEqual(fit.limit, 120); assert.strictEqual(fit.perSchool.LMS1, 2); assert.deepStrictEqual(Object.keys(fit).sort(), ['biggest', 'fits', 'limit', 'month', 'perSchool']);
console.log('game-pay-leave fit check ok');
