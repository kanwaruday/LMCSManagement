// V2, 27 Nov: a school's Day Book took its first entry only after its opening was set. 1559 (Uday, 13 Dec): no gate any more; clerks enter daily
// and the books are sealed at the vacation. While unsealed, cash short of zero saves with warning cash_below_zero; once sealed it refuses.
'use strict';
const assert = require('assert');
const { boot } = require('./harness');

const fixture = {
  tokens: { 'clerk-token': 'clerk@example.org', 'fh-token': 'fh@example.org', 'owner-token': 'owner@example.org', 'hes-token': 'hes@example.org' },
  allowlist: [
    ['Email', 'Name', 'Campuses', 'Roles'],
    ['clerk@example.org', 'Clerk', 'LMS1', 'FeeClerk'],
    ['fh@example.org', 'Finance Head', 'ALL', 'FinanceHead'],
    ['owner@example.org', 'Owner', 'ALL', 'Owner'],
    ['hes@example.org', 'HES Office', 'HES', 'AdminManager'],
  ],
};

module.exports = function run(t) {
  const fresh = () => {
    const h = boot(fixture); h.addConfig(); h.addBook('LMS1', '2026-27', { opening: false });
    h.setNow(new Date('2026-10-21T10:00:00Z'));
    return h;
  };
  const fee = (id, o) => Object.assign({ id, campus: 'LMS1', entry_date: '2026-10-21', account: 'cash:LMS1', direction: 'IN', mode: 'cash', bucket: 'fee', category: 'fee_collection', amount_paise: 1000 }, o || {});
  const PDF0 = Buffer.from('%PDF-1.4 synthetic').toString('base64');
  const bill = (h, id) => h.call('file.upload', { id, campus: 'LMS1', category: 'bill', mime: 'application/pdf', base64: PDF0, name: id + '.pdf' }, 'clerk-token');
  const book = (h, tab) => h.ctx.officeRows_(h.ctx.officeOpen_('LMS1', '2026-27'), tab);

  t.test('1559: no opening -> the first entry saves (cash and bank, clerk and Owner); a cash OUT short of zero saves with cash_below_zero', () => {
    const h = fresh();
    assert.equal(h.call('daybook.add', fee('s1'), 'clerk-token').success, true);
    assert.equal(h.call('daybook.add', fee('s2', { account: 'bank:LMS1', mode: 'bank', bucket: '', category: 'fee_online' }), 'owner-token').success, true, 'bank and the Owner too');
    bill(h, 'b3');
    const out = h.call('daybook.add', fee('s3', { direction: 'OUT', bucket: 'fee', category: 'fee_refund', payee: 'A parent', amount_paise: 1500, file_id: 'b3' }), 'clerk-token');
    assert.deepEqual([out.success, out.warnings], [true, ['cash_below_zero']]);
    assert.equal(book(h, 'DayBook').length, 3);
  });

  t.test('1559: once the opening is sealed, a cash OUT short of zero is INSUFFICIENT_CASH again (a bank opening alone is not the seal)', () => {
    const h = fresh();
    h.ctx.officeWriteRow_(h.ctx.officeOpen_('LMS1', '2026-27'), 'Opening', { id: 'ao', campus: 'LMS1', account: 'bank:LMS1', mode: 'bank', bucket: '', amount_paise: 500 });
    bill(h, 'b1');
    const refund = (id) => fee(id, { direction: 'OUT', category: 'fee_refund', payee: 'A parent', amount_paise: 1, file_id: 'b1' });
    assert.deepEqual(h.call('daybook.add', refund('r1'), 'clerk-token').warnings, ['cash_below_zero'], 'bank opening only: still unsealed');
    assert.equal(h.seal({ id: 'op', campus: 'LMS1', balances: [{ mode: 'cash', bucket: 'fee', amount_paise: 0 }] }, 'fh-token').success, true, '1587: the vacation Seal sets the opening of a book with entries');
    assert.equal(h.call('daybook.add', refund('r2'), 'clerk-token').code, 'INSUFFICIENT_CASH');
  });

  t.test('seal gate: a book from before the gate (entries or a closed day, no opening) keeps working: opening.set is locked for it', () => {
    const h = fresh();
    h.ctx.officeAppend_(h.ctx.officeOpen_('LMS1', '2026-27'), 'DayBook', { id: 'old', campus: 'LMS1', entry_date: '2026-10-20', direction: 'IN', mode: 'bank', account: 'bank:LMS1', category: 'fee_online', amount_paise: 100 }, { email: 'clerk@example.org' }, {});
    assert.equal(h.call('daybook.add', fee('s3'), 'clerk-token').success, true);
    assert.equal(h.seal({ id: 'op', campus: 'LMS1', balances: [{ mode: 'bank', amount_paise: 1 }] }, 'fh-token').success, true, '1587: entries no longer lock the Seal');
  });

  t.test('seal gate: a retry of an entry already saved is still a duplicate (P9)', () => {
    const h = fresh();
    h.ctx.officeWriteRow_(h.ctx.officeOpen_('LMS1', '2026-27'), 'Opening', { id: 'op:0', campus: 'LMS1', mode: 'cash', bucket: 'fee', amount_paise: 0 });
    assert.equal(h.call('daybook.add', fee('s4'), 'clerk-token').success, true);
    const again = h.call('daybook.add', fee('s4'), 'clerk-token');
    assert.deepEqual([again.success, again.duplicate], [true, true]);
  });

  // G2 (27 Nov): deposits, handover legs and fund transfers write the Day Book without daybook.add: the gate is in officeDaybookWrite_
  const PDF = Buffer.from('%PDF-1.4 synthetic').toString('base64');
  t.test('1559: a deposit over the fee box into an unsealed book saves with cash_below_zero (both legs); guards still refuse (BAD_ACCOUNT, a closed day)', () => {
    const h = fresh();
    h.call('file.upload', { id: 'slip', campus: 'LMS1', category: 'deposit_proof', mime: 'application/pdf', base64: PDF, name: 's.pdf' }, 'clerk-token');
    const dep = (o) => h.call('deposit.add', Object.assign({ id: 'd1', campus: 'LMS1', covers_date: '2026-10-21', amount_paise: 500, bank_ref: 'UTR1', file_id: 'slip' }, o || {}), 'clerk-token');
    assert.equal(dep({ bank_account: 'bank:HES' }).error, 'BAD_ACCOUNT');
    const r = dep();
    assert.deepEqual([r.success, r.duplicate, r.warnings], [true, false, ['cash_below_zero']]);
    assert.equal(book(h, 'Deposits').length, 1); assert.equal(book(h, 'DayBook').length, 2);
    h.ctx.officeWriteRow_(h.ctx.officeOpen_('LMS1', '2026-27'), 'Closes', { id: 'cl', campus: 'LMS1', close_date: '2026-10-21', kind: 'close' });
    assert.equal(dep({ id: 'd2' }).success, false, 'a closed day still refuses');
  });

  t.test('1559 (G2b-2 low): a handover from an empty unsealed school saves and tells the clerk cash_below_zero', () => {
    const h = boot(fixture); h.addConfig(); h.addBook('LMS1', '2026-27', { opening: false }); h.addBook('HES', '2026-27');
    h.setNow(new Date('2026-10-21T10:00:00Z'));
    const r = h.call('cash.handover', { id: 'h0', date: '2026-10-21', from_account: 'cash:LMS1', to_account: 'cash:HES', amount_paise: 500, bucket: 'fee', note: 'x' }, 'clerk-token');
    assert.deepEqual([r.success, r.duplicate, r.warnings], [true, false, ['cash_below_zero']]);
  });
  t.test('1559: a handover into an unsealed receiving book is accepted (no gate)', () => {
    const h = boot(fixture); h.addConfig(); h.addBook('LMS1', '2026-27'); h.addBook('HES', '2026-27', { opening: false });
    h.setNow(new Date('2026-10-21T10:00:00Z'));
    ['petty', 'fee', 'other'].forEach((b) => h.ctx.officeWriteRow_(h.ctx.officeOpen_('LMS1', '2026-27'), 'Opening', { id: 'seed-' + b, campus: 'LMS1', mode: 'cash', bucket: b, amount_paise: 1000000 }));
    assert.equal(h.call('cash.handover', { id: 'h1', date: '2026-10-21', from_account: 'cash:LMS1', to_account: 'cash:HES', amount_paise: 20000, bucket: 'fee', note: 'x' }, 'clerk-token').success, true);
    assert.equal(h.call('cash.accept', { id: 'req-h1', handover: 'h1' }, 'hes-token').success, true);
    assert.equal(h.ctx.officeRows_(h.ctx.officeOpen_('HES', '2026-27'), 'DayBook').length, 1);
  });


  // audit #7 (V2, 28 Nov): the opening is set only by the game's Seal
  t.test('seal only: opening.set from a portal page or without a seal id is SEAL_REQUIRED and writes nothing; the game path records the seal', () => {
    const h = fresh();
    const bal = [{ mode: 'cash', bucket: 'fee', amount_paise: 0 }];
    const portal = h.call('opening.set', { id: 'p1', campus: 'LMS1', balances: bal, seal: 'ob:00000000-0000-4000-8000-000000000001:2026-10-21T10:00:00Z' }, 'owner-token');
    assert.deepEqual([portal.success, portal.code], [false, 'SEAL_REQUIRED'], 'the portal Opening page, even with a seal-shaped id');
    assert.equal(h.seal({ id: 'p2', campus: 'LMS1', balances: bal, seal: '' }, 'fh-token').code, 'SEAL_REQUIRED', 'the game path with no seal');
    assert.equal(h.seal({ id: 'p3', campus: 'LMS1', balances: bal, seal: 'ob:not-a-uuid:x' }, 'fh-token').code, 'SEAL_REQUIRED', 'a malformed seal');
    assert.equal(book(h, 'Opening').length, 0);
    assert.equal(h.seal({ id: 'p4', campus: 'LMS1', balances: bal }, 'fh-token').success, true);
    assert.deepEqual(book(h, 'Opening').map((r) => r.seal), ['ob:00000000-0000-4000-8000-000000000001:2026-10-21T10:00:00Z']);
    assert.equal(h.call('daybook.add', fee('s9'), 'clerk-token').success, true, 'the book opens');
  });
};
