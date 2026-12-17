// G2 (17 Dec): the hiring lookups (interview report by phone, row notes by row, EPF exemption by name) read only the caller's own schools.
const assert = require('assert'), load = require('./_hier-load');
const ctx = load(['main.gs', 'salary.gs', 'hiring.gs']);
let caller;
// Columns: Branches = 6, Notes = 12 (HIR_COL is a const, not on the context).
const NOTES = { 2: ['LMS-1', 'note one'], 3: ['LMS-4, LMS-5', 'note four'], 4: ['', 'no school'] };
Object.assign(ctx, {
  verifyCallerToken_: () => caller, supportActAs_: (c) => c, aprResetRequestMemo_() {}, jsonOut_: (o) => o,
  hirSheet_: () => ({ getRange: (r, c) => ({ getValue: () => (c === 6 ? NOTES[r][0] : c === 12 ? NOTES[r][1] : '') }) }),
  hirIrSheet_: () => ({ getDataRange: () => ({ getValues: () => [['h'], ['ts', 'A', 'k-101', 'LMS-1', 'Maths', 'ok', 'pdf1'], ['ts', 'B', 'k-104', 'LMS-4', 'Hindi', 'ok', 'pdf4']] }) }),
  aprValues_: () => [['h'], ['1', 'LMS1', 'EPF Exemption', '', 'Candidate Alpha', '', '', 'Candidate Alpha', '', '', '', '', '', 'Approved']],
});
ctx.APR_STATUS = { APPROVED: 'Approved' };
const get = (roles, campusId, p) => { caller = { roles: roles.split(','), campusId }; return JSON.parse(JSON.stringify(ctx.doGet({ parameter: Object.assign({ idToken: 't' }, p) }))); };
const P1 = ['Principal', 'LMS1'], P2 = ['Principal', 'LMS2'], P4 = ['Principal', 'LMS4'], CO = ['Coordinator', 'ALL'];
const notes = (w, row) => get(w[0], w[1], { action: 'hiringrownotes', row });
assert.strictEqual(notes(P1, 2).notes, 'note one', 'own school row');
assert.deepStrictEqual(notes(P2, 2), { success: false, error: 'Not authorized' }, 'LMS2 cannot read an LMS1 row (same district)');
assert.strictEqual(notes(P4, 3).notes, 'note four', 'a multi-branch row naming LMS-4');
assert.deepStrictEqual(notes(P1, 3), { success: false, error: 'Not authorized' }, 'another district');
assert.deepStrictEqual(notes(P1, 4), { success: false, error: 'Not authorized' }, 'a row with no school stays hidden from a locked caller');
assert.strictEqual(notes(CO, 3).notes, 'note four', 'ALL reads every row');
const ir = (w, phone) => get(w[0], w[1], { action: 'hiringcheckinterviewreport', phone });
assert.strictEqual(ir(P1, 'k101').found, true);
assert.strictEqual(ir(P1, 'k104').found, false, 'an LMS4 report is invisible to LMS1');
assert.strictEqual(ir(P4, 'k104').found, true);
assert.strictEqual(ir(CO, 'k104').found, true);
const epf = (w) => get(w[0], w[1], { action: 'salaryepfexemptionstatus', name: 'candidate alpha' }).approved;
assert.strictEqual(epf(P1), true);
assert.strictEqual(epf(P4), false, 'an LMS1 exemption is invisible to LMS4');
assert.strictEqual(epf(CO), true);
assert.strictEqual(ctx.salEpfExemptionApproved_('candidate alpha'), true, "the Owner's game room (no caller) still sees all");
console.log('hier-g2-hiring-lookups: all passed');
