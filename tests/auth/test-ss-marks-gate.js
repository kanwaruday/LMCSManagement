// 2026-12-17 hotfix: SS marks are read only by a Principal or the Owner. Pins main.gs: teachers' allowlist has no SS action, the SS reads are gated.
const assert = require('assert'); const fs = require('fs'); const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../../apps-script/main.gs'), 'utf8');
const list = src.match(/const PDR_TEACHER_GET_ACTIONS = \[([^\]]*)\]/)[1];
assert.ok(!/myssstats|myrankscore/.test(list), 'a teacher cannot call the SS self-reads');
assert.ok(/\(action === 'ssdashboard' \|\| action === 'teacherstats'\) && !\(callerHasRole_\(caller, 'Principal'\) \|\| callerHasRole_\(caller, 'Owner'\)\)/.test(src), 'ssdashboard + teacherstats: Principal or Owner only');
assert.ok(/action === 'myssstats'\) return jsonOut_\(\{ success: true, found: false/.test(src) && /action === 'myrankscore'\) return jsonOut_\(\{ success: true, found: false/.test(src), 'even an elevated caller gets no SS from the self-reads');
console.log('ss-marks-gate: all passed');
