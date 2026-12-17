// G3 (17 Dec): a Coordinator's or Owner's personal file (ID, bank) opens only for the Owner or the person themself, whatever the department.
const assert = require('assert'), load = require('./_hier-load');
const ctx = load(['staff-management-api.gs']);
const ROWS = [['Email', 'Name', 'Campus', 'Role'],
  ['coord.a@example.test', '', 'ALL', 'Coordinator'], ['coord.b@example.test', '', 'ALL', 'Coordinator,Teacher'],
  ['owner@example.test', '', 'ALL', 'Owner'], ['principal@example.test', '', 'LMS1', 'Principal'], ['hr@example.test', '', 'ALL', 'HR']];
const who = (email, roles) => ({ email, roles: roles.split(',') });
const hid = (c, t) => ctx.staffSeniorHidden_(c, t, ROWS);
const A = who('coord.a@example.test', 'Coordinator'), O = who('owner@example.test', 'Owner'), H = who('hr@example.test', 'HR');
assert.strictEqual(hid(A, 'coord.b@example.test'), true, 'a Coordinator cannot open a peer Coordinator');
assert.strictEqual(hid(A, 'COORD.B@example.test '), true, 'email case and spaces do not slip past');
assert.strictEqual(hid(A, 'owner@example.test'), true, 'a Coordinator cannot open the Owner');
assert.strictEqual(hid(H, 'coord.a@example.test'), true, 'HR cannot open a Coordinator');
assert.strictEqual(hid(A, 'coord.a@example.test'), false, 'their own file opens');
assert.strictEqual(hid(O, 'coord.b@example.test'), false, 'the Owner opens everyone');
assert.strictEqual(hid(A, 'principal@example.test'), false, 'a Coordinator still opens a Principal');
assert.strictEqual(hid(A, 'teacher@example.test'), false, 'someone not on the allowlist opens as before');
assert.strictEqual(hid(A, ''), false, 'no email: the old department rule still applies');
// employeeDetail_ runs the check after the scope check and returns no AuthEmail.
const src = require('fs').readFileSync(require('path').join(__dirname, '../../apps-script/staff-management-api.gs'), 'utf8');
const body = src.slice(src.indexOf('function employeeDetail_'), src.indexOf("const detail = { EmpMaster: master };"));
assert.ok(/delete master\.AuthEmail/.test(body) && body.indexOf('staffSeniorHidden_(caller, authEmail') > body.indexOf('assertScope_(caller'), 'gated, AuthEmail never returned');
console.log('hier-g3-senior-file: all passed');
