// G3 (17 Dec, "no one lower on the hierarchy sees a seniors data"): a senior's personal file (ID, bank) opens only for the Owner or the
// person themself, whatever the department. Seniority = allowlist role; the address is EmpPersonal.AuthEmail (EmpMaster's is a row number).
const assert = require('assert'), load = require('./_hier-load');
const ctx = load(['staff-management-api.gs']);
const ALLOW = [['Email', 'Name', 'Campus', 'Role'],
  ['coord.a@example.test', '', 'ALL', 'Coordinator'], ['coord.b@example.test', '', 'ALL', 'Coordinator,Teacher'],
  ['owner@example.test', '', 'ALL', 'Owner'], ['fin@example.test', '', 'ALL', 'FinanceHead'], ['acc@example.test', '', 'ALL', 'FeeClerk,Accounts'],
  ['principal@example.test', '', 'LMS1', 'Principal']];
// Synthetic workbook. EmpMaster.AuthEmail is a bare number, as in the real sheet.
const STAFF = [ // code, school, EmpPersonal.AuthEmail
  ['S-01', 'LMS1', 'coord.a@example.test'], ['S-02', 'LMS1', 'coord.b@example.test'], ['S-03', 'LMS1', 'owner@example.test'],
  ['S-04', 'LMS1', 'fin@example.test'], ['S-05', 'LMS1', 'acc@example.test'], ['S-06', 'LMS1', 'principal@example.test'],
  ['S-07', 'LMS1', 'teacher@example.test'], ['S-08', 'LMS1', ''], ['S-09', 'LMS1', '7']];
const sheet = (rows) => ({ getDataRange: () => ({ getValues: () => rows }) });
const TABS = {
  EmpMaster: sheet([['EmployeeCode', 'SchoolCode', 'AuthEmail']].concat(STAFF.map((s, i) => [s[0], s[1], i + 2]))),
  EmpPersonal: sheet([['EmployeeCode', 'AuthEmail', 'IdNumber']].concat(STAFF.map((s) => [s[0], s[2], 'synthetic-id']))),
};
Object.assign(ctx, {
  openEmpWorkbook_: () => ({ getSheetByName: (n) => TABS[n] || null }),
  readEmpSalaryByCode_: () => ({}), assertScope_() {}, readRowFieldsByCode_: () => null, readClassSubjects_: () => [], readCertificateLinks_: () => [],
  SpreadsheetApp: { openById: () => ({ getSheets: () => [sheet(ALLOW)] }) },
});
const who = (email, roles) => ({ email, roles: roles.split(','), campusId: 'ALL' });
const opens = (c, code) => { try { return !!ctx.employeeDetail_({ employeeCode: code }, c).EmpPersonal; } catch (e) { assert.match(e.message, /Employee not found/); return false; } };
const A = who('coord.a@example.test', 'Coordinator'), O = who('owner@example.test', 'Owner'), F = who('fin@example.test', 'FinanceHead');
const P = who('principal@example.test', 'Principal');
['S-02', 'S-03', 'S-04', 'S-05'].forEach((c) => assert.strictEqual(opens(A, c), false, 'a Coordinator cannot open senior ' + c));
assert.strictEqual(opens(F, 'S-01'), false, 'the Finance Head cannot open a Coordinator');
assert.strictEqual(opens(P, 'S-01'), false, 'nor can a Principal');
assert.strictEqual(opens(A, 'S-01'), true, 'their own file opens');
assert.strictEqual(opens(who('COORD.A@example.test ', 'Coordinator'), 'S-01'), true, 'own file, any case');
['S-06', 'S-07'].forEach((c) => assert.strictEqual(opens(A, c), true, 'a Coordinator opens a junior ' + c));
['S-08', 'S-09'].forEach((c) => assert.strictEqual(opens(A, c), false, 'no real AuthEmail: fail closed ' + c));
['S-01', 'S-02', 'S-04', 'S-08', 'S-09'].forEach((c) => assert.strictEqual(opens(O, c), true, 'the Owner opens ' + c));
assert.strictEqual('AuthEmail' in ctx.employeeDetail_({ employeeCode: 'S-07' }, A).EmpMaster, false, "EmpMaster's row-number AuthEmail is not returned");
console.log('hier-g3-senior-file: all passed');
