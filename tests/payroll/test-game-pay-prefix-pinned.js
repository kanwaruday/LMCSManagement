// node tests/payroll/test-game-pay-prefix-pinned.js -- the Payroll project keeps its own copy of the Roster's school -> employee-code prefix map (the two Apps Script projects cannot share a
// constant). This pins them equal, so a change to one that forgets the other fails here. Synthetic: reads the two source files only.
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const here = path.join(__dirname, '../../apps-script');
const grab = (file, re) => { const m = fs.readFileSync(path.join(here, file), 'utf8').match(re); assert.ok(m, 'map not found in ' + file); const o = {}; m[1].replace(/([A-Z0-9]+):\s*'([A-Z]{3})'/g, (_, k, v) => { o[k] = v; }); return o; };
const roster = grab('staff-management-api.gs', /const STAFF_SCHOOL_PREFIX = \{([^}]*)\}/);
const pay = grab('game-pay.gs', /const GAME_PAY_PREFIX = \{([^}]*)\}/);
assert.ok(Object.keys(roster).length >= 7, 'the Roster map has every school');
assert.deepStrictEqual(pay, roster, 'GAME_PAY_PREFIX (game-pay.gs) must equal STAFF_SCHOOL_PREFIX (staff-management-api.gs)');
console.log('ok: test-game-pay-prefix-pinned (the Payroll copy of the school prefix map equals the Roster\'s)');
