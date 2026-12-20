// The game's bridge into the Office backend (apps-script/office-game.gs, lms-game W2). Synthetic data only.
'use strict';
const assert = require('assert');
const { boot } = require('./harness');

const fixture = {
  tokens: { 'owner-token': 'owner@example.org' },
  allowlist: [['Email', 'Name', 'Campuses', 'Roles'], ['owner@example.org', 'Owner', 'ALL', 'Owner']],
};
const KEY = 'k'.repeat(40);
const SEAL = 'ob:00000000-0000-4000-8000-000000000002:2026-11-25T09:00:00.123456+00:00'; // the game server's seal id (audit #7)
const J = (x) => JSON.parse(JSON.stringify(x));
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 7)]);

module.exports = function run(t) {
  const fresh = () => {
    const h = boot(fixture);
    h.addConfig();
    ['LMS1', 'LMS2', 'HES'].forEach((c) => h.addBook(c, '2026-27'));
    ['LMS1', 'LMS2', 'HES'].forEach((c) => ['petty', 'fee', 'other'].forEach((b) => h.ctx.officeWriteRow_(h.ctx.officeOpen_(c, '2026-27'), 'Opening', { id: 'seed-' + b, campus: c, mode: 'cash', bucket: b, amount_paise: 1000000000 }))); // lane-d: cash never below zero
    h.setNow(new Date('2026-10-21T10:00:00Z'));
    h.props.OFFICE_GAME_KEY = KEY;
    h.props.OFFICE_WEBAPP_URL = 'https://script.google.com/macros/s/OFFICE/exec';
    h.game = (action, params, o) => J(h.ctx.officeGame_(Object.assign({ action, key: KEY, role: 'fee_clerk', campus: 'LMS1', email: 'c1@example.org', params: params || {} }, o)));
    return h;
  };
  const handover = { id: 'h1', date: '2026-10-21', from_account: 'cash:LMS1', to_account: 'cash:HES', amount_paise: '20000', bucket: 'fee', note: 'Fee cash for HES' };

  t.test('game bridge: a wrong, missing or unset key is refused before anything runs', () => {
    const h = fresh();
    assert.deepStrictEqual(h.game('gameToday', {}, { key: 'x' }), { success: false, error: 'not_authorized' });
    assert.deepStrictEqual(h.game('gameToday', {}, { key: undefined }), { success: false, error: 'not_authorized' });
    delete h.props.OFFICE_GAME_KEY;
    assert.deepStrictEqual(h.game('gameToday', {}), { success: false, error: 'not_authorized' });
  });

  t.test('game bridge: only listed game actions and the game roles; a Principal reaches only the cash approvals', () => {
    const h = fresh();
    assert.strictEqual(h.game('gameDayDelete', {}).data.code, 'unknown_action');
    assert.strictEqual(h.game('gameToday', {}, { role: 'principal' }).data.code, 'unknown_action');
    assert.strictEqual(h.game('gameToday', {}, { role: 'driver' }).data.code, 'unknown_action');
    assert.notStrictEqual(h.game('gamePending', {}, { role: 'principal' }).data.code, 'unknown_action');
    assert.strictEqual(h.game('gameToday', {}, { campus: '' }).data.code, 'campus_needed');
  });

  t.test('game bridge: every entry runs an office action of the same read/write kind', () => {
    const h = fresh(), all = h.ctx.officeAllActions_(), map = h.run('OFFICE_GAME_ACTIONS');
    Object.entries(map).forEach(([name, s]) => {
      assert.match(name, /^game[A-Z]\w*$/);
      if (s.ticket) return;
      assert.ok(all[s.act], name + ' → ' + s.act + ' exists');
      if (s.act !== 'file.view') assert.strictEqual(!!s.write, !!all[s.act].write, name + ' write flag');
    });
  });

  t.test('game bridge: the Owner reads; any write by the Owner is refused (read-only here)', () => {
    const h = fresh();
    assert.strictEqual(h.game('gameHandovers', {}, { role: 'owner', email: null }).success, true);
    assert.strictEqual(h.game('gameHandover', handover, { role: 'owner' }).data.code, 'read_only');
    assert.strictEqual(h.game('gameFileTicket', { id: 'file-000001', category: 'bill', mime: 'image/jpeg' }, { role: 'owner' }).data.code, 'read_only');
  });

  t.test('game bridge: a Fee Clerk\'s handover runs the office\'s own action, audited as them', () => {
    const h = fresh();
    const r = h.game('gameHandover', handover);
    assert.strictEqual(r.success, true, JSON.stringify(r));
    assert.strictEqual(r.data.ok, undefined);
    const audit = h.ctx.officeRows_(h.ctx.officeOpen_('LMS1', '2026-27'), 'Audit').filter((a) => a.action === 'cash.handover');
    assert.ok(audit.length >= 1 && audit.every((a) => a.who === 'c1@example.org'));
    assert.ok(h.game('gameHandovers', {}).data.handovers.some((x) => x.id === 'h1'));
  });

  t.test('game bridge: the school is the proxy\'s, never a param; the office\'s own rules still refuse', () => {
    const h = fresh();
    // a campus param is ignored: the handover is still the LMS1 clerk's, so moving LMS2's cash is the office's own refusal
    const r = h.game('gameHandover', Object.assign({}, handover, { campus: 'LMS2', from_account: 'cash:LMS2' }));
    assert.strictEqual(r.success, true);
    assert.strictEqual(r.data.ok, false);
    assert.match(r.data.code, /^[A-Z_]+$/);
    assert.strictEqual(h.ctx.officeRows_(h.ctx.officeOpen_('LMS2', '2026-27'), 'DayBook').length, 0);
  });

  t.test('game bridge: writes need the proxy\'s verified email; bad numbers and JSON are refused', () => {
    const h = fresh();
    assert.strictEqual(h.game('gameHandover', handover, { email: null }).data.code, 'who');
    assert.strictEqual(h.game('gameHandover', Object.assign({}, handover, { amount_paise: '12.5' })).data.code, 'BAD_INPUT');
    assert.strictEqual(h.game('gameReportSubmit', { id: 'r1', report_date: '2026-10-21', hourly: '[', cash: '{}', footfall: '1' }).data.code, 'BAD_INPUT');
  });

  t.test('game bridge: the daily report (with cash) goes in and reads back; a bad amount is the office\'s code', () => {
    const h = fresh();
    const p = { id: 'rep-1', report_date: '2026-10-21', hourly: JSON.stringify([{ text: '10:00 opened' }]), footfall: '12', feedback_pos: 'ok', feedback_neg: '', leave_status: '', external_docs: '',
      cash: JSON.stringify({ petty: 100, fee: 200, other: 0 }) };
    assert.strictEqual(h.game('gameReportSubmit', Object.assign({}, p, { cash: JSON.stringify({ petty: -1, fee: 0, other: 0 }) })).data.code, 'BAD_AMOUNT');
    const r = h.game('gameReportSubmit', p);
    assert.strictEqual(r.data.id, 'rep-1');
    const got = h.game('gameReportGet', { report_date: '2026-10-21' }, { role: 'owner', email: null });
    assert.strictEqual(got.data.report.footfall, 12);
    assert.strictEqual(got.data.report.created_by, 'c1@example.org');
  });

  t.test('photo ticket: minted for the clerk, uploaded in parts, then burnt; tampered, expired or reused tickets fail', () => {
    const h = fresh();
    const tk = h.game('gameFileTicket', { id: 'file-000001', category: 'bill', mime: 'image/jpeg', name: 'bill.jpg' });
    assert.strictEqual(tk.success, true);
    const u = new URL(tk.data.url);
    assert.strictEqual(u.origin + u.pathname, 'https://script.google.com/macros/s/OFFICE/exec');
    assert.strictEqual(u.searchParams.get('action'), 'gameUploadPart');
    const ticket = u.searchParams.get('ticket');
    assert.ok(!ticket.includes(KEY) && !ticket.includes('c1@example.org'.replace('@', '%40')));
    const b64 = JPEG.toString('base64'), half = Math.floor(JPEG.length / 2);
    const part = (n, of, data, tkt) => J(h.ctx.officeGame_({ action: 'gameUploadPart', ticket: tkt || ticket, part: n, of, base64: data }));
    assert.deepStrictEqual(part(1, 2, JPEG.subarray(0, half).toString('base64')), { success: true });
    assert.deepStrictEqual(part(1, 2, JPEG.subarray(0, half).toString('base64')), { success: true }); // a resent part replaces itself
    const last = part(2, 2, JPEG.subarray(half).toString('base64'));
    assert.deepStrictEqual(last, { success: true, fileId: 'file-000001' });
    const files = h.ctx.officeRows_(h.ctx.officeOpen_('LMS1', '2026-27'), 'Files');
    assert.strictEqual(files.length, 1);
    assert.strictEqual(files[0].created_by, 'c1@example.org');
    assert.strictEqual(Number(files[0].size), JPEG.length);
    assert.deepStrictEqual(part(1, 1, b64), { success: false, error: 'not_authorized' }, 'burnt');
    const tk2 = new URL(h.game('gameFileTicket', { id: 'file-000002', category: 'bill', mime: 'image/jpeg' }).data.url).searchParams.get('ticket');
    assert.deepStrictEqual(part(1, 1, b64, tk2.slice(0, -2) + 'xx'), { success: false, error: 'not_authorized' }, 'tampered');
    assert.deepStrictEqual(part(1, 0, b64, tk2), { success: false, error: 'BAD_PART' });
    h.setNow(new Date('2026-10-21T10:11:00Z'));
    assert.deepStrictEqual(part(1, 1, b64, tk2), { success: false, error: 'not_authorized' }, 'expired');
  });

  t.test('photo ticket: the office\'s own file rules still apply (a non-image is refused)', () => {
    const h = fresh();
    const tk = new URL(h.game('gameFileTicket', { id: 'file-000003', category: 'bill', mime: 'image/jpeg' }).data.url).searchParams.get('ticket');
    const r = J(h.ctx.officeGame_({ action: 'gameUploadPart', ticket: tk, part: 1, of: 1, base64: Buffer.from('not an image').toString('base64') }));
    assert.deepStrictEqual(r, { success: false, error: 'BAD_MIME' });
  });

  t.test('game bridge: attach a pump video to a saved fuel entry runs the office\'s own daybook.attach_video (replace is true/false only)', () => {
    const h = fresh();
    assert.strictEqual(h.game('gameDaybookAttachVideo', { id: 'vid-000001', entry_id: 'nope-0001', file_id: 'vid-000001', replace: 'maybe' }).data.code, 'BAD_INPUT');
    assert.strictEqual(h.game('gameDaybookAttachVideo', { id: 'vid-000001', entry_id: 'nope-0001', file_id: 'vid-000001', replace: 'false' }).data.code, 'NOT_FOUND');
    assert.strictEqual(h.game('gameDaybookAttachVideo', { id: 'vid-000001', entry_id: 'nope-0001', file_id: 'vid-000001' }, { role: 'owner' }).data.code, 'read_only');
  });

  t.test('game bridge: a service bill\'s parts arrive as a comma list and reach daybook.add as the array it checks', () => {
    const h = fresh();
    // no such vehicle in the fake config: the office refuses at the vehicle check, after the parts were parsed (no BAD_INPUT)
    const r = h.game('gameDaybookAdd', { id: 'dbk-000001', entry_date: '2026-10-21', direction: 'OUT', category: 'vehicle_service', account: 'cash:LMS1', bucket: 'petty',
      amount_paise: '1000', vehicle: 'HP00XX0000', components: 'engine_oil,oil_filter', file_id: 'file-000001' });
    assert.strictEqual(r.data.code, 'BAD_VEHICLE');
    const seen = [];
    h.run('var __d = officeDispatch_; officeDispatch_ = function (c, a, d) { __seen.push(d.components); return { success: true }; }');
    h.ctx.__seen = seen;
    h.game('gameDaybookAdd', { id: 'dbk-000002', components: 'engine_oil, oil_filter' });
    h.game('gameDaybookAdd', { id: 'dbk-000003', components: '' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(seen)), [['engine_oil', 'oil_filter'], []]);
    h.run('officeDispatch_ = __d');
  });

  t.test('starting data: the Fee Clerk sees and fills their quests (cash, odometers) through the office\'s own start.* rules', () => {
    const h = fresh();
    const g = h.game('gameStartGet', {});
    assert.strictEqual(g.success, true, JSON.stringify(g));
    assert.deepStrictEqual(g.data.quests.map((q) => q.id), ['cash', 'odometer']);
    const saved = h.game('gameStartSave', { quest: 'cash', item: 'LMS1', fields: JSON.stringify({ amount: '1500.50', held_by: 'Desk box' }) });
    assert.strictEqual(saved.data.ok, undefined, JSON.stringify(saved));
    const cash = h.game('gameStartGet', {}).data.items.find((i) => i.quest === 'cash' && i.item === 'LMS1');
    assert.strictEqual(cash.fields.held_by.status, 'confirmed');
    assert.strictEqual(cash.fields.held_by.by, 'c1@example.org');
    // another school's cash is the office's own refusal; a bank quest isn't theirs
    assert.strictEqual(h.game('gameStartSave', { quest: 'cash', item: 'LMS2', fields: JSON.stringify({ amount: '1', held_by: 'x' }) }).data.code, 'FORBIDDEN_CAMPUS');
    assert.strictEqual(h.game('gameStartSave', { quest: 'bank', item: 'b1', fields: JSON.stringify({ bank: 'x' }) }).data.code, 'FORBIDDEN_ROLE');
    assert.strictEqual(h.game('gameStartSave', { quest: 'cash', item: 'LMS1', fields: '{', skip: 'false' }).data.code, 'BAD_INPUT');
    assert.strictEqual(h.game('gameStartSubmit', { quest: 'cash' }).data.ok, undefined);   // cash is complete for LMS1: submitted
    assert.strictEqual(h.game('gameStartSave', { quest: 'cash', item: 'LMS1', fields: JSON.stringify({ amount: '9' }) }).data.code, 'START_LOCKED');
    assert.strictEqual(h.game('gameStartSave', { quest: 'cash', item: 'LMS1', fields: '{}' }, { role: 'owner' }).data.code, 'read_only');
  });

  t.test('accounts set-up (lane-d): the Owner adds an account, its opening balance, vehicles and a collection head; a Fee Clerk cannot', () => {
    const h = fresh();
    const O = { role: 'owner', email: 'owner@example.org', campus: 'LMS2' };
    // a Fee Clerk is refused for all five, before the office runs
    for (const [a, p] of [['gameAccountAdd', { id: 'bank:LMS2:demo', kind: 'bank', label: 'Demo bank' }], ['gameAccountOpening', { id: 'op-000001', account: 'bank:LMS2:demo', amount_paise: '100' }],
      ['gameVehicleAdd', { reg: 'HP00AA0001', kind: 'bus' }], ['gameVehiclesImport', { vehicles: '[]' }], ['gameCollectionAdd', { head: 'trip', label: 'Trip' }]]) {
      assert.strictEqual(h.game(a, p, { campus: 'LMS2' }).data.code, 'read_only', a);
    }
    // the Owner: an account at the proxy's school, then its opening balance once
    assert.strictEqual(h.game('gameAccountAdd', { id: 'bank:LMS2:demo', kind: 'bank', label: 'Demo bank' }, O).data.id, 'bank:LMS2:demo');
    assert.strictEqual(h.game('gameAccountAdd', { id: 'bank:LMS2', kind: 'bank', label: 'x' }, O).data.code, 'BAD_ID', 'a default id stays reserved');
    assert.strictEqual(h.game('gameAccountOpening', { id: 'op-000001', account: 'bank:LMS2:demo', amount_paise: '250000' }, O).data.duplicate, false);
    assert.strictEqual(h.game('gameAccountOpening', { id: 'op-000002', account: 'bank:LMS2:demo', amount_paise: '1' }, O).data.code, 'ACCOUNT_OPENING_EXISTS');
    assert.strictEqual(h.game('gameAccountOpening', { id: 'op-000003', account: 'bank:LMS2:demo', amount_paise: 'x' }, O).data.code, 'BAD_INPUT');
    // vehicles: one, then an import whose rows can't name another school
    assert.strictEqual(h.game('gameVehicleAdd', { reg: 'hp 00 aa 0001', kind: 'bus', label: 'Bus 1' }, O).data.reg, 'HP00AA0001');
    const imp = h.game('gameVehiclesImport', { vehicles: JSON.stringify([{ reg: 'HP00AA0002', kind: 'van', campus: 'LMS1' }, { reg: 'HP00AA0001', kind: 'bus' }]) }, O);
    assert.strictEqual(imp.data.added, 1, 'the repeat is a duplicate');
    assert.strictEqual(h.game('gameVehiclesImport', { vehicles: '{"a":1}' }, O).data.code, 'BAD_INPUT');
    // a collection head (group-wide)
    assert.strictEqual(h.game('gameCollectionAdd', { head: 'trip_fee', label: 'Trip fee' }, O).data.id, 'trip_fee');
    const cfg = h.game('gameConfig', {}, { role: 'owner', email: null, campus: 'LMS2' }).data;
    assert.ok(cfg.accounts.some((x) => x.id === 'bank:LMS2:demo' && x.campus === 'LMS2'));
    assert.deepStrictEqual(cfg.vehicles.filter((v) => /^HP00AA/.test(v.reg)).map((v) => [v.reg, v.campus]).sort(), [['HP00AA0001', 'LMS2'], ['HP00AA0002', 'LMS2']]);
    assert.ok(cfg.collections.some((c) => c.id === 'trip_fee'));
    // still read-only for the Owner everywhere else
    assert.strictEqual(h.game('gameHandover', handover, { role: 'owner' }).data.code, 'read_only');
    // a write needs who (the verified email)
    assert.strictEqual(h.game('gameCollectionAdd', { head: 'x_fee', label: 'X' }, { role: 'owner', email: null, campus: 'LMS2' }).data.code, 'who');
  });

  t.test('game bridge: doPost routes game* bodies to it and never logs the key or email', () => {
    const h = fresh();
    const out = JSON.parse(h.ctx.doPost({ postData: { contents: JSON.stringify({ action: 'gameHandovers', key: KEY, role: 'fee_clerk', campus: 'LMS1', email: null, params: {} }) } }));
    assert.strictEqual(out.success, true);
    h.game('gameHandover', handover);
    const logs = (h.drive.logs || []).join('\n');
    assert.ok(!logs.includes(KEY) && !logs.includes('c1@example.org'));
  });

  t.test('lane-d go-live: the Owner\'s seal sets the Day Book\'s opening (cash per box + bank) through the bridge; a Fee Clerk can\'t; locked after the first entry', () => {
    const h = fresh();
    const O = { role: 'owner', email: 'owner@example.org', campus: 'LMS2' };
    const bal = [{ mode: 'cash', bucket: 'petty', amount_paise: 120000 }, { mode: 'cash', bucket: 'fee', amount_paise: 845000 }, { mode: 'cash', bucket: 'other', amount_paise: 0 }, { mode: 'bank', amount_paise: 2500000 }];
    assert.strictEqual(h.game('gameOpeningSet', { id: 'seal-LMS2', seal: SEAL, balances: JSON.stringify(bal) }, { campus: 'LMS2' }).data.code, 'read_only', 'a Fee Clerk');
    const r = h.game('gameOpeningSet', { id: 'seal-LMS2', seal: SEAL, balances: JSON.stringify(bal) }, O);
    assert.deepStrictEqual(J(r.data.opening.cash), { petty: 120000, fee: 845000, other: 0 });
    const b = h.call('daybook.balances', { campus: 'LMS2', date: '2026-10-21' }, 'owner-token');
    assert.deepStrictEqual([b.opening.cash.petty, b.opening.cash.fee, b.opening.bank], [120000, 845000, 2500000], 'the Day Book starts from the sealed count');
    assert.strictEqual(h.game('gameOpeningSet', { id: 'seal-LMS2', seal: SEAL, balances: JSON.stringify(bal) }, O).data.duplicate, true, 'a resend');
    assert.strictEqual(h.game('gameDaybookAdd', { id: 'f1', entry_date: '2026-10-21', account: 'cash:LMS2', direction: 'IN', bucket: 'fee', category: 'fee_collection', amount_paise: '1000' }, { campus: 'LMS2' }).data.duplicate, false);
    const re = h.game('gameOpeningSet', { id: 'seal-LMS2-b', seal: SEAL, balances: JSON.stringify(bal.map((x) => x.bucket === 'fee' ? Object.assign({}, x, { amount_paise: 900000 }) : x)) }, O);
    assert.deepStrictEqual(J(re.data.opening.cash), { petty: 120000, fee: 900000, other: 0 }, '1587: after the first entry the (re)Seal replaces the opening; the latest row wins');
    assert.strictEqual(h.call('daybook.balances', { campus: 'LMS2', date: '2026-10-21' }, 'owner-token').closing.cash.fee, 901000, 'the balance recomputes');
    assert.strictEqual(h.game('gameOpeningSet', { id: 'x', seal: SEAL, balances: '{bad' }, O).data.code, 'BAD_INPUT');
  });

  t.test('1450: a cash-only seal leaves the bank opening UNSET; the verifier sets it ONCE after entries exist; a second set and the clerk are refused', () => {
    const h = fresh();
    const O = { role: 'owner', email: 'owner@example.org', campus: 'LMS2' }, V = { role: 'accounts_verifier', email: 'verifier@example.org', campus: 'LMS2' };
    const cashOnly = [{ mode: 'cash', bucket: 'petty', amount_paise: 120000 }, { mode: 'cash', bucket: 'fee', amount_paise: 845000 }, { mode: 'cash', bucket: 'other', amount_paise: 0 }];
    h.game('gameOpeningSet', { id: 'seal-LMS2', seal: SEAL, balances: JSON.stringify(cashOnly) }, O);
    let b = h.call('daybook.balances', { campus: 'LMS2', date: '2026-10-21' }, 'owner-token');
    assert.deepStrictEqual([b.bank_set, b.opening.cash.fee], [false, 845000], 'the seal leaves the bank unset (no bank row), cash is set');
    assert.strictEqual(h.call('ledger.summary', { campus: 'LMS2', from: '2026-04-01', to: '2026-10-21' }, 'owner-token').accounts.find((a) => a.id === 'bank:LMS2').opening_unset, true, 'Accounts says the bank opening is not set');
    h.game('gameDaybookAdd', { id: 'f1', entry_date: '2026-10-21', account: 'cash:LMS2', direction: 'IN', bucket: 'fee', category: 'fee_collection', amount_paise: '1000' }, { campus: 'LMS2' });
    assert.strictEqual(h.game('gameOpeningBankSet', { id: 'bk-1', amount_paise: '2500000' }, { campus: 'LMS2' }).data.code, 'read_only', 'a Fee Clerk can\'t set it');
    const r = h.game('gameOpeningBankSet', { id: 'bk-1', amount_paise: '2500000' }, V);
    assert.deepStrictEqual([r.data.bank_set, r.data.opening.bank, r.data.opening.cash.fee], [true, 2500000, 845000], 'set once, after an entry; the cash opening is untouched');
    b = h.call('daybook.balances', { campus: 'LMS2', date: '2026-10-21' }, 'owner-token');
    assert.deepStrictEqual([b.bank_set, b.opening.bank, b.closing.cash.fee], [true, 2500000, 846000]);
    assert.strictEqual(h.call('ledger.summary', { campus: 'LMS2', from: '2026-04-01', to: '2026-10-21' }, 'owner-token').accounts.find((a) => a.id === 'bank:LMS2').opening_unset, undefined, 'set: a real balance');
    assert.strictEqual(h.game('gameOpeningBankSet', { id: 'bk-1', amount_paise: '2500000' }, V).data.duplicate, true, 'a resend of the same id');
    assert.strictEqual(h.game('gameOpeningBankSet', { id: 'bk-2', amount_paise: '9' }, O).data.code, 'BANK_OPENING_SET', 'a second set, even by the Owner');
    assert.strictEqual(h.game('gameOpeningBankSet', { id: 'bk-3', amount_paise: '-5' }, O).data.code !== undefined, true);
    const rs = h.game('gameOpeningSet', { id: 'seal-LMS2-b', seal: SEAL, balances: JSON.stringify(cashOnly) }, O).data;
    assert.deepStrictEqual([rs.opening.cash.fee, rs.opening.bank], [845000, 2500000], '1587: a cash-only re-Seal replaces the cash opening and leaves the bank set once');
  });

  t.test('lane-d go-live (G2): seal A → unseal → re-seal B (a new id) while the book is empty: the Day Book opens at B; the same id again is a duplicate', () => {
    const h = fresh();
    const O = { role: 'owner', email: 'owner@example.org', campus: 'LMS2' };
    const A = [{ mode: 'cash', bucket: 'petty', amount_paise: 120000 }, { mode: 'cash', bucket: 'fee', amount_paise: 845000 }, { mode: 'cash', bucket: 'other', amount_paise: 0 }, { mode: 'bank', amount_paise: 2500000 }];
    const B = [{ mode: 'cash', bucket: 'petty', amount_paise: 100000 }, { mode: 'cash', bucket: 'fee', amount_paise: 865000 }, { mode: 'cash', bucket: 'other', amount_paise: 0 }, { mode: 'bank', amount_paise: 2500000 }];
    assert.strictEqual(h.game('gameOpeningSet', { id: 'open-LMS2-2026-11-25-aaaaaaaa', seal: SEAL, balances: JSON.stringify(A) }, O).data.duplicate, undefined);
    assert.strictEqual(h.game('gameOpeningSet', { id: 'open-LMS2-2026-11-25-bbbbbbbb', seal: SEAL, balances: JSON.stringify(B) }, O).data.duplicate, undefined);
    assert.strictEqual(h.game('gameOpeningSet', { id: 'open-LMS2-2026-11-25-bbbbbbbb', seal: SEAL, balances: JSON.stringify(B) }, O).data.duplicate, true);
    const b = h.call('daybook.balances', { campus: 'LMS2', date: '2026-10-21' }, 'owner-token');
    assert.deepStrictEqual([b.opening.cash.petty, b.opening.cash.fee, b.opening.bank], [100000, 865000, 2500000], 'the latest split');
  });

  t.test('669 accounts verifier: the bridge lets it set the opening and read the Day Book, and nothing else (no entry, reversal, close or other set-up)', () => {
    const h = fresh();
    const V = { role: 'accounts_verifier', email: 'verifier@example.org', campus: 'LMS2' };
    const bal = [{ mode: 'cash', bucket: 'petty', amount_paise: 120000 }, { mode: 'cash', bucket: 'fee', amount_paise: 0 }, { mode: 'cash', bucket: 'other', amount_paise: 0 }, { mode: 'bank', amount_paise: 0 }];
    assert.deepStrictEqual(J(h.game('gameOpeningSet', { id: 'open-v-1', seal: SEAL, balances: JSON.stringify(bal) }, V).data.opening.cash), { petty: 120000, fee: 0, other: 0 });
    assert.ok(Array.isArray(h.game('gameDaybookList', { from: '2026-10-21', to: '2026-10-21' }, { ...V, email: null }).data.entries));
    assert.strictEqual(h.game('gameDaybookAdd', { id: 'x1', entry_date: '2026-10-21', account: 'cash:LMS2', direction: 'IN', bucket: 'fee', category: 'fee_collection', amount_paise: '100' }, V).data.code, 'unknown_action', 'no entry');
    assert.strictEqual(h.game('gameDaybookReverse', { id: 'r1', reverses: 'x', narration: 'nope' }, V).data.code, 'unknown_action', 'no reversal');
    assert.strictEqual(h.game('gameAccountAdd', { id: 'bank:LMS2:x', kind: 'bank', label: 'x' }, V).data.code, 'unknown_action', 'no other set-up');
    assert.strictEqual(h.game('gameDecide', { id: 'd1', entry_id: 'p1', approve: 'true' }, V).data.code, 'unknown_action', 'no approvals');
  });

  t.test('Tally set-up: the verifier and the Owner save answers the export reads (latest wins); unknown keys or choices refused; a Fee Clerk can\'t', () => {
    const h = fresh();
    const V = { role: 'accounts_verifier', email: 'verifier@example.org', campus: 'LMS2' }, O = { role: 'owner', email: 'owner@example.org', campus: 'LMS2' };
    assert.strictEqual(h.game('gameTallySet', { key: 'import_format', value: 'xml' }, V).data.saved, true);
    assert.strictEqual(h.game('gameTallySet', { key: 'import_format', value: 'excel' }, O).data.saved, true, 'the Owner too; latest wins');
    assert.strictEqual(h.game('gameTallySet', { key: 'head:stationery', value: 'Printing & Stationery' }, V).data.saved, true);
    assert.strictEqual(h.game('gameTallySet', { key: 'ledger:LMS2:petty', value: 'Petty Cash - Kelheli' }, V).data.saved, true);
    assert.strictEqual(h.game('gameTallySet', { key: 'head:not_a_head', value: 'x' }, V).data.code, 'BAD_FIELD', 'only real Day Book heads');
    assert.strictEqual(h.game('gameTallySet', { key: 'ledger:LMS9:petty', value: 'x' }, V).data.code, 'BAD_FIELD');
    assert.strictEqual(h.game('gameTallySet', { key: 'import_format', value: 'pdf' }, V).data.code, 'BAD_INPUT', 'not one of the choices');
    assert.strictEqual(h.game('gameTallySet', { key: 'head:stationery', value: ' ' }, V).data.code, 'BAD_INPUT', 'a ledger name is needed');
    assert.strictEqual(h.game('gameTallySet', { key: 'password', value: 'x' }, V).data.code, 'BAD_FIELD', 'only known keys');
    assert.strictEqual(h.game('gameTallySet', { key: 'import_format', value: 'xml' }, { campus: 'LMS2' }).data.code, 'read_only', 'a Fee Clerk');
    const a = h.game('gameTallyGet', {}, { ...V, email: null }).data.answers;
    assert.strictEqual(a.import_format.value, 'excel');
    assert.strictEqual(a['head:stationery'].value, 'Printing & Stationery'); assert.strictEqual(a['ledger:LMS2:petty'].value, 'Petty Cash - Kelheli');
    assert.ok(h.game('gameTallyGet', {}, { role: 'owner', email: null, campus: 'LMS2' }).data.answers.import_format, 'the Owner reads every answer');
    assert.strictEqual(h.game('gameTallyGet', {}, { campus: 'LMS2', email: null }).data.code, 'FORBIDDEN_ROLE', 'a Fee Clerk reads nothing');
    const tk = h.game('gameFileTicket', { id: 'tally-ledgers-01', category: 'document', mime: 'application/pdf', name: 'ledgers.pdf' }, V).data;
    assert.match(tk.url, /ticket=.+&action=gameUploadPart$/, 'the verifier gets an upload ticket for a Tally document');
    assert.strictEqual(h.game('gameFileTicket', { id: 'tally-bill-01', category: 'bill', mime: 'image/jpeg' }, V).data.code, 'BAD_CATEGORY', 'only document for the verifier');
  });

  t.test('sync export: Owner role only, read-only, paged, one tab; refuses bad tabs and a missing key', () => {
    const h = fresh();
    h.game('gameDaybookAdd', { id: 'e1', entry_date: '2026-10-21', direction: 'IN', account: 'cash:LMS1', bucket: 'fee', category: 'fee_collection', amount_paise: '50000', charged_to: 'LMS1' });
    const ex = (p, o) => h.game('gameSyncExport', Object.assign({ fy: '2026-27', tab: 'DayBook' }, p), Object.assign({ role: 'owner' }, o));
    const r = ex({});
    assert.strictEqual(r.data.total, 1); assert.strictEqual(r.data.rows[0].id, 'e1'); assert.strictEqual(r.data.rows.length, 1);
    assert.strictEqual(ex({ offset: '1' }).data.rows.length, 0);
    assert.strictEqual(ex({ tab: 'Config' }).data.code, 'BAD_INPUT');
    assert.strictEqual(ex({ fy: 'x' }).data.code, 'BAD_INPUT');
    assert.strictEqual(ex({ fy: '2020-21' }).data.no_book, true);
    assert.strictEqual(h.game('gameSyncExport', { fy: '2026-27', tab: 'DayBook' }, { role: 'fee_clerk' }).data.code, 'FORBIDDEN_ROLE');
    assert.deepStrictEqual(ex({}, { key: 'x' }), { success: false, error: 'not_authorized' });
  });

  t.test('sync export: a header mismatch says where (tab, column number, expected column) and never the sheet\'s own header text', () => {
    const h = fresh();
    h.game('gameSyncExport', { fy: '2026-27', tab: 'DayBook' }, { role: 'owner' }); // the book and its tabs exist
    h.books['BOOK-LMS1-2026-27'].getSheetByName('DayBook').getRange(1, 3, 1, 1).setValues([['Some Person 98765']]);
    const r = h.game('gameSyncExport', { fy: '2026-27', tab: 'DayBook' }, { role: 'owner' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { success: true, data: { ok: false, code: 'HEADER_MISMATCH', where: 'DayBook!3:entry_date' } }, 'the bad tab is refused, and named');
    assert.doesNotMatch(JSON.stringify(r), /Person|98765/);
    assert.strictEqual(h.game('gameSyncExport', { fy: '2026-27', tab: 'Opening' }, { role: 'owner' }).data.ok, undefined, 'Day Book #3: the export reads one tab only, so a good tab still reads (the recon reports the bad one)');
  });

  t.test('Day Book #3: the sync export never writes to a sheet: a missing tab reads as no rows (no tab created), a short header is not extended', () => {
    const h = fresh();
    const b = h.addBook('LMS2', '2026-27', { opening: false });   // an empty book: no tabs at all
    const r = h.game('gameSyncExport', { fy: '2026-27', tab: 'DayBook' }, { role: 'owner', campus: 'LMS2' });
    assert.deepStrictEqual([r.data.total, r.data.rows.length, r.data.no_book], [0, 0, false]);
    assert.strictEqual(b.getSheetByName('DayBook'), null, 'no tab was created');
    const sh = b.insertSheet('Opening'); sh.getRange(1, 1, 1, 3).setValues([['id', 'campus', 'mode']]);   // a header short of the newest columns
    h.game('gameSyncExport', { fy: '2026-27', tab: 'Opening' }, { role: 'owner', campus: 'LMS2' });
    assert.strictEqual(sh.getRange(1, 1, 1, 12).getValues()[0].filter(String).length, 3, 'the header was not extended');
  });

  t.test('Day Book Phase A: sync import appends the game\'s rows once per id, Owner role only, and never changes an existing row', () => {
    const h = fresh();
    const O = { role: 'owner', email: 'daybook-export@game.invalid' };
    const imp = (p, o) => h.game('gameSyncImport', Object.assign({ fy: '2026-27', tab: 'DayBook' }, p), Object.assign({}, O, o));
    const row = { id: 'n1', campus: 'LMS9', entry_date: '2026-10-21', direction: 'OUT', mode: 'cash', bucket: 'petty', category: 'stationery', amount_paise: 1200, account: 'cash:LMS1', source: 'game', created_by: 'Fee Clerk', created_at: '1999-01-01', extra: 'x' };
    const r = imp({ rows: JSON.stringify([row]) });
    assert.deepStrictEqual(r.data, { added: 1, duplicate: 0, refused: 0 });
    const book = h.ctx.officeRows_(h.ctx.officeOpen_('LMS1', '2026-27'), 'DayBook');
    const got = book.filter((x) => x.id === 'n1')[0];
    assert.strictEqual(got.campus, 'LMS1', 'the campus is the proxy\'s school, never the row\'s');
    assert.strictEqual(got.created_by, 'Fee Clerk'); assert.strictEqual(got.amount_paise, 1200); assert.strictEqual(got.extra, undefined);
    assert.deepStrictEqual(imp({ rows: JSON.stringify([Object.assign({}, row, { amount_paise: 9999 })]) }).data, { added: 0, duplicate: 1, refused: 0 }, 'a changed resend is a duplicate');
    assert.strictEqual(h.ctx.officeRows_(h.ctx.officeOpen_('LMS1', '2026-27'), 'DayBook').filter((x) => x.id === 'n1')[0].amount_paise, 1200, 'the existing row is never changed');
    assert.ok(h.ctx.officeRows_(h.ctx.officeOpen_('LMS1', '2026-27'), 'Audit').some((a) => a.action === 'sync.import' && a.row_id === 'n1' && a.who === 'daybook-export@game.invalid'));
    assert.strictEqual(imp({ tab: 'Pending', rows: '[]' }).data.code, 'BAD_INPUT');
    assert.strictEqual(imp({ rows: '[]' }).data.code, 'BAD_INPUT');
    assert.strictEqual(imp({ rows: JSON.stringify(Array(201).fill(row)) }).data.code, 'BAD_INPUT');
    assert.strictEqual(imp({ rows: JSON.stringify([{ amount_paise: 1 }]) }).data.code, 'MISSING_ID');
    assert.strictEqual(imp({ fy: '2020-21', rows: JSON.stringify([row]) }).data.code, 'NO_BOOK');
    assert.strictEqual(imp({ rows: JSON.stringify([row]) }, { role: 'fee_clerk' }).data.code, 'read_only');
    assert.strictEqual(imp({ rows: JSON.stringify([row]) }, { role: 'accounts_verifier' }).data.code, 'unknown_action');
    assert.deepStrictEqual(imp({ rows: JSON.stringify([row]) }, { key: 'x' }), { success: false, error: 'not_authorized' });
  });

  t.test('Day Book Phase A: sync import never makes a tab or a header cell: a missing tab is NO_TAB, a short or wrong header HEADER_MISMATCH', () => {
    const h = fresh();
    const b = h.addBook('LMS2', '2026-27', { opening: false });
    const imp = (tab, rows) => h.game('gameSyncImport', { fy: '2026-27', tab, rows: JSON.stringify(rows) }, { role: 'owner', campus: 'LMS2', email: 'daybook-export@game.invalid' });
    const r = imp('DayBook', [{ id: 'n1', entry_date: '2026-10-21', amount_paise: 100 }]);
    assert.strictEqual(r.data.code, 'NO_TAB');
    assert.strictEqual(b.getSheetByName('DayBook'), null, 'no tab was created');
    const sh = b.insertSheet('Closes'); sh.getRange(1, 1, 1, 3).setValues([['id', 'campus', 'close_date']]);
    const au = b.insertSheet('Audit'); au.getRange(1, 1, 1, 8).setValues([['id', 'ts', 'who', 'action', 'tab', 'row_id', 'campus', 'after']]);
    const s = imp('Closes', [{ id: 'c1', close_date: '2026-10-20', closing_json: '{}' }]);
    assert.deepStrictEqual([s.data.code, s.data.where], ['HEADER_MISMATCH', 'Closes!4:closing_json'], 'a short header is refused, not extended');
    assert.strictEqual(sh.getRange(1, 1, 1, 12).getValues()[0].filter(String).length, 3);
    assert.strictEqual(sh.getLastRow(), 1, 'nothing was written');
  });

  t.test('Day Book Phase A: a bank-later opening replaces the old Seal\'s ₹0 bank row (as opening.bankSet), a resend is a duplicate, a set bank opening is refused', () => {
    const h = fresh();
    const ss = h.ctx.officeOpen_('LMS1', '2026-27');
    h.ctx.officeWriteRow_(ss, 'Opening', { id: 'ob1:bank', campus: 'LMS1', mode: 'bank', bucket: '', amount_paise: 0, seal: SEAL });
    const imp = (rows) => h.game('gameSyncImport', { fy: '2026-27', tab: 'Opening', rows: JSON.stringify(rows) }, { role: 'owner', email: 'daybook-export@game.invalid' }).data;
    const bank = { id: 'b1:0', mode: 'bank', bucket: '', amount_paise: 777700, seal: 'bank-later:b1' };
    assert.deepStrictEqual(imp([bank]), { added: 1, duplicate: 0, refused: 0 });
    const banks = () => h.ctx.officeRows_(h.ctx.officeOpen_('LMS1', '2026-27'), 'Opening').filter((r) => r.mode === 'bank' && !r.account);
    assert.deepStrictEqual(banks().map((r) => [r.amount_paise, r.seal]), [[777700, 'bank-later:b1']], 'replaced in place, no second row');
    assert.deepStrictEqual(imp([bank]), { added: 0, duplicate: 1, refused: 0 });
    assert.deepStrictEqual(imp([{ id: 'b2:0', mode: 'bank', bucket: '', amount_paise: 5, seal: 'bank-later:b2' }]), { added: 0, duplicate: 0, refused: 1 });
    assert.strictEqual(banks().length, 1);
  });

  t.test('Day Book Phase A: sync config reads accounts, the latest limit per school, collections, vehicles and hidden heads, and writes nothing', () => {
    const h = fresh();
    const cfg = h.ctx.officeConfigBook_();
    h.ctx.officeWriteRow_(cfg, 'Settings', { key: 'approval_limit:LMS1', value: '100000' });
    h.ctx.officeWriteRow_(cfg, 'Settings', { key: 'approval_limit:LMS1', value: '300000' });
    h.ctx.officeWriteRow_(cfg, 'Settings', { key: 'fund_transfer_emails', value: 'a@example.org' });
    h.ctx.officeWriteRow_(cfg, 'HiddenHeads', { campus: 'LMS1', category: 'stationery', hidden: 'true' });
    h.ctx.officeWriteRow_(cfg, 'HiddenHeads', { campus: 'LMS1', category: 'fuel', hidden: 'true' });
    h.ctx.officeWriteRow_(cfg, 'HiddenHeads', { campus: 'LMS1', category: 'fuel', hidden: 'false' });
    const r = h.game('gameSyncConfig', {}, { role: 'owner' });
    assert.deepStrictEqual(r.data.settings, [{ key: 'approval_limit:LMS1', value: '300000' }], 'only the latest limit; other settings stay home');
    assert.deepStrictEqual(r.data.hidden_heads, { LMS1: ['stationery'] });
    assert.ok(Array.isArray(r.data.accounts) && Array.isArray(r.data.collections) && Array.isArray(r.data.vehicles));
    assert.strictEqual(h.game('gameSyncConfig', {}, { role: 'fee_clerk' }).data.code, 'FORBIDDEN_ROLE');
  });

  t.test('g2b-2 C: a Day Book write that waited for the lock while the school was switched on is refused (NATIVE_BOOK checked inside the lock)', () => {
    const h = fresh();
    const real = h.ctx.LockService;
    // sync.native runs while this write waits: the switch lands between the arrival and the lock
    h.ctx.LockService = { getScriptLock: () => ({ waitLock() { h.ctx.PropertiesService.getScriptProperties().setProperty('OFFICE_NATIVE_LMS1', 'on'); }, releaseLock() {} }) };
    const r = h.game('gameDaybookAdd', { id: 'w1', entry_date: '2026-10-21', direction: 'IN', account: 'cash:LMS1', bucket: 'fee', category: 'fee_collection', amount_paise: '500', charged_to: 'LMS1' }, { campus: 'LMS1' });
    h.ctx.LockService = real;
    assert.strictEqual(r.data.code, 'NATIVE_BOOK');
    assert.strictEqual(h.ctx.officeRows_(h.ctx.officeOpen_('LMS1', '2026-27'), 'DayBook').filter((x) => x.id === 'w1').length, 0, 'nothing written');
  });

  t.test('Day Book Phase A: a switched school refuses the office\'s own Day Book writes (NATIVE_BOOK); sync.import and other schools still write', () => {
    const h = fresh();
    const O = { role: 'owner', email: 'daybook-export@game.invalid' };
    assert.deepStrictEqual(h.game('gameSyncNative', { on: 'true' }, O).data, { campus: 'LMS1', on: true });
    const add = (campus) => h.game('gameDaybookAdd', { id: 'x-' + campus, entry_date: '2026-10-21', direction: 'IN', account: 'cash:' + campus, bucket: 'fee', category: 'fee_collection', amount_paise: '500', charged_to: campus }, { campus });
    assert.strictEqual(add('LMS1').data.code, 'NATIVE_BOOK');
    assert.strictEqual(add('LMS2').data.duplicate, false, 'another school is untouched');
    assert.strictEqual(h.game('gameSyncImport', { fy: '2026-27', tab: 'DayBook', rows: JSON.stringify([{ id: 'n1', entry_date: '2026-10-21', direction: 'IN', mode: 'cash', bucket: 'fee', category: 'fee_collection', amount_paise: 500 }]) }, O).data.added, 1);
    assert.strictEqual(h.game('gameSyncNative', { on: 'true' }, { role: 'fee_clerk' }).data.code, 'read_only');
    // a deposit the game wrote is signed in the game; one made here before the switch is still signed here
    h.game('gameSyncImport', { fy: '2026-27', tab: 'Deposits', rows: JSON.stringify([{ id: 'gd1', covers_date: '2026-10-20', amount_paise: 500, bank_ref: 'R', file_id: 'f' }]) }, O);
    h.ctx.officeWriteRow_(h.ctx.officeOpen_('LMS1', '2026-27'), 'Deposits', { id: 'od1', campus: 'LMS1', covers_date: '2026-10-19', amount_paise: 500, bank_ref: 'R', file_id: 'f', created_by: 'c1@example.org' });
    const sign = (id, dep) => h.game('gameDepositSign', { id, deposit_id: dep }, { role: 'accounts_verifier', email: 'v@example.org' }).data;
    assert.strictEqual(sign('s1', 'gd1').code, 'NATIVE_BOOK');
    assert.strictEqual(sign('s2', 'od1').duplicate, false);
    h.game('gameSyncNative', { on: 'false' }, O);
    assert.strictEqual(add('LMS1').data.duplicate, false, 'switched back: the office writes again');
  });

  t.test('Day Book Phase A: every guarded write is refused for a switched school before it runs (NATIVE_BOOK), and only for that school', () => {
    const h = fresh();
    // one row per action the game owns once a school is native: a new guarded action needs a row here (the table must equal OFFICE_NATIVE_GUARDED)
    const TABLE = ['daybook.add', 'daybook.reverse', 'daybook.count', 'daybook.decide', 'deposit.add', 'day.close', 'day.reopen', 'opening.set', 'opening.bankSet'];
    assert.deepStrictEqual([...TABLE].sort(), [...h.ctx.OFFICE_NATIVE_GUARDED].sort());
    const owner = { email: 'owner@example.org', roles: ['Owner'], campuses: ['ALL'] };
    const book = h.ctx.officeOpen_('LMS1', '2026-27'), before = J(book);
    h.ctx.PropertiesService.getScriptProperties().setProperty('OFFICE_NATIVE_LMS1', 'on');
    TABLE.forEach((action) => {
      const def = h.ctx.officeAllActions_()[action];
      assert.ok(def && def.write, action + ' is a write');
      let code = null;
      try { h.ctx.officeDispatch_(owner, action, { id: 'nb-' + action, campus: 'lms1' }); } catch (e) { code = e.code || e.message; }
      assert.strictEqual(code, 'NATIVE_BOOK', action + ' refused');
      let other = null;
      try { h.ctx.officeDispatch_(owner, action, { id: 'nb-' + action, campus: 'LMS2' }); } catch (e) { other = e.code || e.message; }
      assert.notStrictEqual(other, 'NATIVE_BOOK', action + ': another school is not refused for being native');
    });
    assert.deepStrictEqual(J(h.ctx.officeOpen_('LMS1', '2026-27')), before, 'nothing written to the switched school');
  });

  t.test('batch 5: the Owner or the verifier closes a day and signs a deposit; only the Owner reopens; a Fee Clerk or Principal does none', () => {
    const h = fresh();
    h.ctx.officeWriteRow_(h.ctx.officeOpen_('LMS1', '2026-27'), 'Deposits', { id: 'dp1', campus: 'LMS1', covers_date: '2026-10-20', amount_paise: 5000, bank_ref: 'CH-1', file_id: 'slip' });
    const sign = (id, role) => h.game('gameDepositSign', { id, deposit_id: 'dp1' }, { role, email: 'x@example.org' });
    assert.strictEqual(h.game('gameDepositList', { covers_date: '2026-10-20' }, { role: 'accounts_verifier' }).data.deposits.length, 1);
    assert.strictEqual(sign('s0', 'fee_clerk').data.code, 'read_only');
    assert.strictEqual(sign('s0', 'principal').data.code, 'unknown_action');
    { const r = sign('s1', 'accounts_verifier'); assert.ok(r.data.ok !== false, JSON.stringify(r)); };
    assert.strictEqual(sign('s2', 'owner').data.code, 'ALREADY_SIGNED');
    const close = (id, role, d) => h.game('gameDayClose', { id, close_date: d || '2026-10-20' }, { role, email: 'x@example.org' });
    assert.strictEqual(close('c0', 'fee_clerk').data.code, 'read_only');
    { const r = close('c1', 'accounts_verifier'); assert.ok(r.data.ok !== false, JSON.stringify(r)); };
    assert.strictEqual(close('c2', 'owner', '2026-10-20').data.code, 'ALREADY_CLOSED');
    const reopen = (id, role) => h.game('gameDayReopen', { id, close_date: '2026-10-20', reason: 'wrong count' }, { role, email: 'x@example.org' });
    assert.strictEqual(reopen('r0', 'accounts_verifier').data.code, 'unknown_action');
    assert.strictEqual(reopen('r1', 'fee_clerk').data.code, 'read_only');
    assert.strictEqual(h.game('gameDayReopen', { id: 'r2', close_date: '2026-10-20' }, { role: 'owner', email: 'x@example.org' }).data.code, 'REASON_REQUIRED');
    { const r = reopen('r3', 'owner'); assert.ok(r.data.ok !== false, JSON.stringify(r)); };
  });

  t.test('lane-d payreq (game bridge): the clerk raises, the verifier or the Owner decides and pays; the clerk can\'t; a Principal reaches nothing here', () => {
    const h = fresh();
    ['slip', 'proof'].forEach((id) => h.ctx.officeWriteRow_(h.ctx.officeOpen_('LMS1', '2026-27'), 'Files', { id, campus: 'LMS1', drive_id: 'D-' + id, name: id + '.jpg' }));
    const g = (act, p, role) => h.game(act, p, { role, email: role + '@example.org' });
    const add = g('gamePayReqAdd', { id: 'g1', payee: 'Demo Builders', amount_paise: 900000, category: 'stationery', file_id: 'slip' }, 'fee_clerk');
    assert.ok(add.data.ok !== false && add.success !== false, JSON.stringify(add));
    assert.equal(g('gamePayReqDecide', { id: 'gd0', request_id: 'g1', approve: 'true' }, 'fee_clerk').data.code, 'read_only');
    assert.equal(g('gamePayReqDecide', { id: 'gd0', request_id: 'g1', approve: 'true' }, 'principal').data.code, 'unknown_action');
    const d = g('gamePayReqDecide', { id: 'gd1', request_id: 'g1', approve: 'true' }, 'accounts_verifier'); assert.ok(d.data.ok !== false, JSON.stringify(d));
    const p = g('gamePayReqPaid', { id: 'gp1', request_id: 'g1', bank_ref: 'UTR999', account: 'bank:LMS1', proof_file_id: 'proof' }, 'accounts_verifier'); assert.ok(p.data.ok !== false, JSON.stringify(p));
    const l = g('gamePayReqList', {}, 'accounts_verifier'); assert.equal(l.data.requests[0].state, 'paid');
  });
};
