// G1 (17 Dec, "no one lower on the hierarchy sees a seniors data"): salaryconfig is the Owner's alone; diagpayscale is gone.
const assert = require('assert'), load = require('./_hier-load');
const ctx = load(['main.gs', 'salary.gs']);
let caller;
Object.assign(ctx, {
  verifyCallerToken_: () => caller, supportActAs_: (c) => c, aprResetRequestMemo_() {}, jsonOut_: (o) => o,
  salaryConfig_: () => ({ success: true, payScale: ['synthetic'] }),
});
const get = (roles, campusId, action) => { caller = { roles: roles.split(','), campusId }; return JSON.parse(JSON.stringify(ctx.doGet({ parameter: { idToken: 't', action } }))); };
assert.strictEqual(get('Owner', 'ALL', 'salaryconfig').success, true, 'Owner reads the pay scale');
[['Principal', 'LMS1'], ['Principal', 'ALL'], ['Coordinator', 'ALL'], ['Coordinator,Teacher', 'ALL']].forEach(([r, c]) => {
  const out = get(r, c, 'salaryconfig');
  assert.deepStrictEqual(out, { success: false, error: 'Not authorized' }, r + ' refused');
});
assert.strictEqual(typeof ctx.salDiagnosePayScale_, 'undefined', 'the TEMPORARY probe is deleted');
assert.ok(!/'diagpayscale'/.test(require('fs').readFileSync(require('path').join(__dirname, '../../apps-script/main.gs'), 'utf8')), 'no diagpayscale route');
console.log('hier-g1-salaryconfig: all passed');
