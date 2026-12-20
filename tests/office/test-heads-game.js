// The office's head list (apps-script/office-config.gs OFFICE_CATEGORIES) must know every Day Book head the game has
// (lms-game private.daybook_category), with the same direction, group, vehicle need, P&L column and active flag: once a school's Day Book
// is native, the game's rows reach the office sheet by export, and a head the office doesn't know shows as an unknown head there.
// GAME is the game's list as of lms-game 1606 (Redesign R2: Sports and Garden). A new game head = a row here AND in OFFICE_CATEGORIES.
// On the Mac, the latest migration defining private.daybook_category in the sibling lms-game checkout is also read and checked. Synthetic only.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot } = require('./harness');

// [id, direction, group, needs_vehicle, pnl_column, active]: lms-game 1606_clerk_heads_tiles_credit.sql, private.daybook_category
const GAME = [
  ['fee_collection','IN','fee',0,'',1], ['fee_online','IN','fee',0,'',1], ['fee_cheque','IN','fee',0,'',0], ['student_collection','IN','income',0,'',1],
  ['transport_income','IN','transport',1,'income',1], ['donation','IN','income',0,'',1], ['other_in','IN','income',0,'',1],
  ['stationery','OUT','school',0,'',1], ['postage_courier','OUT','school',0,'',1], ['travel_errands','OUT','school',0,'',1],
  ['cleaning_housekeeping','OUT','school',0,'',1], ['snacks_pantry','OUT','school',0,'',1], ['activities_events','OUT','school',0,'',1],
  ['exams_board','OUT','school',0,'',1], ['utilities','OUT','school',0,'',1], ['repairs_hardware','OUT','school',0,'',1],
  ['computers_it','OUT','school',0,'',1], ['printing_photocopy','OUT','school',0,'',1], ['ilp_kitchen','OUT','school',0,'',1],
  ['labour_wages','OUT','school',0,'',1], ['medical_first_aid','OUT','school',0,'',1], ['security_refund','OUT','school',0,'',1],
  ['salary_advance','OUT','school',0,'',1], ['govt_legal','OUT','school',0,'',1], ['chairman_personal','OUT','school',0,'',1],
  ['construction_works','OUT','school',0,'',1], ['student_collection_paid','OUT','school',0,'',1], ['bank_charges','OUT','school',0,'',1],
  ['statutory_dues','OUT','school',0,'',1], ['rent','OUT','school',0,'',1], ['insurance','OUT','school',0,'',1],
  ['security_guards','OUT','school',0,'',1], ['professional_fees','OUT','school',0,'',1], ['generator_diesel','OUT','school',0,'',1],
  ['fee_refund','OUT','fee',0,'',1], ['library_books','OUT','school',0,'',1], ['lab_consumables','OUT','school',0,'',1],
  ['furniture','OUT','school',0,'',1], ['advertising','OUT','school',0,'',1], ['staff_welfare','OUT','school',0,'',1],
  ['other_out','OUT','school',0,'',1], ['transport_legacy','OUT','transport',0,'',0], ['petty_expense','OUT','school',0,'',0],
  ['bill_payment','OUT','school',0,'',0], ['fuel','OUT','transport',1,'fuel',1], ['vehicle_washing','OUT','transport',1,'service',1],
  ['vehicle_service','OUT','transport',1,'service',1], ['vehicle_parts','OUT','transport',1,'service',1],
  ['vehicle_electrical','OUT','transport',1,'service',1], ['vehicle_body','OUT','transport',1,'service',1], ['tyres','OUT','transport',1,'service',1],
  ['vehicle_insurance','OUT','transport',1,'insurance',1], ['vehicle_tax_permit','OUT','transport',1,'taxes',1],
  ['vehicle_gps','OUT','transport',1,'taxes',1], ['parking','OUT','transport',1,'parking',1], ['challan','OUT','transport',1,'challan',1],
  ['loan_interest','OUT','transport',1,'loan_interest',1], ['loan_principal','OUT','transport',1,'loan_principal',1],
  ['driver_travel','OUT','transport',1,'other',1], ['vehicle_other','OUT','transport',1,'other',1], ['deposit_cash_out','OUT','movement',0,'',0],
  ['deposit_bank_in','IN','movement',0,'',0], ['credit_settlement','OUT','movement',0,'',1], ['cash_transfer','OUT','movement',0,'',1],
  ['cash_received','IN','movement',0,'',1], ['fund_transfer_out','OUT','movement',0,'',0], ['fund_transfer_in','IN','movement',0,'',0],
  ['import_adjustment_in','IN','movement',0,'',0], ['import_adjustment_out','OUT','movement',0,'',0], ['sports','OUT','school',0,'',1],
  ['garden','OUT','school',0,'',1]];

/** the head rows of the newest lms-game migration that defines private.daybook_category, or null when no checkout is beside this repo */
function gameHeadsFromCheckout() {
  const dir = path.join(__dirname, '../../../lms-game/db/migrations');
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => /^\d+_.*\.sql$/.test(f)).sort((a, b) => parseInt(b, 10) - parseInt(a, 10));
  for (const f of files) {
    const sql = fs.readFileSync(path.join(dir, f), 'utf8'), at = sql.indexOf('function private.daybook_category(');
    if (at === -1) continue;
    const body = sql.slice(at, sql.indexOf('$$;', at));
    return { file: f, rows: [...body.matchAll(/\('([a-z_]+)','(IN|OUT)','([a-z]+)',(true|false),'([a-z_]*)',(true|false)\)/g)]
      .map((m) => [m[1], m[2], m[3], m[4] === 'true' ? 1 : 0, m[5], m[6] === 'true' ? 1 : 0]) };
  }
  return null;
}

module.exports = function run(t) {
  const office = () => {
    const h = boot();
    return JSON.parse(JSON.stringify(h.ctx.OFFICE_CATEGORIES.map((c) => [c.id, c.direction, c.group, c.needs_vehicle ? 1 : 0, c.pnl_column, c.active ? 1 : 0]))); // out of the vm realm
  };

  t.test('heads: the office knows every game head with the same attributes, and no head the game lacks', () => {
    const o = office(), byId = new Map(o.map((r) => [r[0], r]));
    assert.strictEqual(new Set(o.map((r) => r[0])).size, o.length, 'no head id twice in the office list');
    GAME.forEach((g) => assert.deepStrictEqual(byId.get(g[0]), g, g[0] + ' matches the game'));
    assert.deepStrictEqual(o.map((r) => r[0]).filter((id) => !GAME.some((g) => g[0] === id)), [], 'every office head is a game head');
  });

  t.test('heads: Sports and Garden (Redesign R2, 1606) are offered as money-out school heads with no vehicle, and the Owner can hide them', () => {
    const h = boot({ tokens: { 'c1-token': 'c1@example.org', 'owner-token': 'owner@example.org' },
      allowlist: [['Email', 'Name', 'Campuses', 'Roles'], ['c1@example.org', 'Clerk One', 'LMS1', 'FeeClerk'], ['owner@example.org', 'Owner', 'ALL', 'Owner']] });
    h.addConfig(); h.addBook('LMS1', '2026-27'); h.setNow(new Date('2026-10-21T10:00:00Z'));
    const cats = h.call('config.get', {}, 'c1-token').categories;
    ['sports', 'garden'].forEach((id) => {
      const c = cats.find((x) => x.id === id);
      assert.ok(c, id + ' offered'); assert.equal(c.direction, 'OUT'); assert.equal(c.active, true); assert.equal(c.needs_vehicle, false);
    });
    assert.equal(h.call('heads.hide', { campus: 'LMS1', category: 'garden', hidden: true }, 'owner-token').success, true);
    // the Collections id 'sports' (an IN fund, its own column) is a different list: the head does not replace it
    assert.strictEqual(h.ctx.OFFICE_CATEGORIES.filter((c) => c.id === 'sports').length, 1);
  });

  t.test('heads: on the Mac, the newest game migration agrees (every game head is in the office list, same attributes)', () => {
    const g = gameHeadsFromCheckout();
    if (!g) return; // CI / a clone without the game beside it: the pinned GAME table above is the check
    const byId = new Map(office().map((r) => [r[0], r]));
    assert.ok(g.rows.length > 50, g.file + ': head rows parsed');
    g.rows.forEach((r) => assert.deepStrictEqual(byId.get(r[0]), r, r[0] + ' (' + g.file + ') is in the office list'));
  });
};
