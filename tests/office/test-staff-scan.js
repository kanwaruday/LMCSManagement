// gameStaffScanView (apps-script/office-game.gs, lms-game D5): a driver's own Staff Master scan, served only from under the Staff Master folder. Synthetic data only.
'use strict';
const assert = require('assert');
const { boot } = require('./harness');

const KEY = 'k'.repeat(40), ROOT = 'ROOTstaffScans0001', SUB = 'SUBfolderLicence01', OUTSIDE = 'OTHERfolder0000001';
const fixture = { tokens: {}, allowlist: [['Email', 'Name', 'Campuses', 'Roles'], ['owner@example.org', 'Owner', 'ALL', 'Owner']] };

module.exports = function run(t) {
  // fake folders and files with parents; one file under ROOT/SUB, one directly under ROOT, one under OUTSIDE, one a spreadsheet, one huge
  const mk = () => {
    const h = boot(fixture);
    h.props.OFFICE_GAME_KEY = KEY; h.props.STAFF_SCANS_ROOT = ROOT;
    const folder = (id, parents) => ({ getId: () => id, getParents: () => iter(parents.map((p) => folders[p])) });
    const iter = (m) => { let i = 0; return { hasNext: () => i < m.length, next: () => m[i++] }; };
    const folders = {}; folders[ROOT] = folder(ROOT, []); folders[SUB] = folder(SUB, [ROOT]); folders[OUTSIDE] = folder(OUTSIDE, []);
    const reads = [];
    const file = (id, parents, mime, size) => ({ getId: () => id, getParents: () => iter(parents.map((p) => folders[p])), getMimeType: () => mime, getSize: () => size,
      getBlob: () => { reads.push(id); return { getBytes: () => Array.from(Buffer.from('synthetic scan bytes')) }; } });
    const files = { FILEunderSub0001: file('FILEunderSub0001', [SUB], 'image/jpeg', 2000), FILEunderRoot001: file('FILEunderRoot001', [ROOT], 'application/pdf', 3000),
      FILEoutside00001: file('FILEoutside00001', [OUTSIDE], 'image/jpeg', 2000), FILEsheet000001: file('FILEsheet000001', [SUB], 'application/vnd.google-apps.spreadsheet', 100),
      FILEhuge00000001: file('FILEhuge00000001', [SUB], 'image/jpeg', 9 * 1024 * 1024) };
    h.ctx.DriveApp = { getFileById: (id) => { if (!files[id]) throw new Error('No file'); return files[id]; } };
    h.ctx.Utilities = Object.assign({}, h.ctx.Utilities, { base64Encode: (b) => Buffer.from(b).toString('base64') });
    h.scan = (fileId, o) => JSON.parse(JSON.stringify(h.ctx.officeGame_(Object.assign({ action: 'gameStaffScanView', key: KEY, role: 'driver', campus: 'LMS1', params: { file_id: fileId } }, o))));
    h.reads = reads;
    return h;
  };

  t.test('staff scan: a file under the Staff Master folder (any depth) comes back as mime + base64', () => {
    const h = mk();
    const a = h.scan('FILEunderSub0001'), b = h.scan('FILEunderRoot001');
    assert.strictEqual(a.success, true); assert.strictEqual(a.data.ok, true); assert.strictEqual(a.data.mime, 'image/jpeg'); assert.strictEqual(Buffer.from(a.data.base64, 'base64').toString(), 'synthetic scan bytes');
    assert.strictEqual(b.data.mime, 'application/pdf');
  });
  t.test('staff scan: a file outside the folder, a missing file and a non-scan type are refused, and nothing is read', () => {
    const h = mk();
    assert.strictEqual(h.scan('FILEoutside00001').data.code, 'NOT_FOUND');
    assert.strictEqual(h.scan('FILEnotAFile00001').data.code, 'NOT_FOUND');
    assert.strictEqual(h.scan('FILEsheet000001').data.code, 'BAD_TYPE');
    assert.strictEqual(h.scan('FILEhuge00000001').data.code, 'TOO_BIG');
    assert.deepStrictEqual(h.reads, []);
  });
  t.test('staff scan: the game key and the role are checked; an unset folder serves nothing; a malformed id is refused', () => {
    const h = mk();
    assert.deepStrictEqual(h.scan('FILEunderSub0001', { key: 'x' }), { success: false, error: 'not_authorized' });
    assert.strictEqual(h.scan('FILEunderSub0001', { role: 'teacher' }).data.code, 'unknown_action');
    assert.strictEqual(h.scan('FILEunderSub0001', { role: 'principal' }).data.code, 'unknown_action');
    assert.strictEqual(h.scan('../etc/passwd').data.code, 'BAD_INPUT');
    assert.strictEqual(h.scan('').data.code, 'BAD_INPUT');
    delete h.props.STAFF_SCANS_ROOT;
    assert.strictEqual(h.scan('FILEunderSub0001').data.code, 'NOT_SET_UP');
    assert.deepStrictEqual(h.reads, []);
  });
  t.test('staff scan: a Drive error answers FAILED (caught), never throws, and says nothing about the file', () => {
    const h = mk();
    h.ctx.DriveApp = { getFileById: () => ({ getParents: () => { throw new Error('Drive broke on secret-name.pdf'); }, getMimeType: () => 'image/jpeg', getSize: () => 1, getBlob: () => ({}) }) };
    const r = h.scan('FILEunderSub0001'); assert.strictEqual(r.data.code, 'FAILED'); assert.ok(!JSON.stringify(r).includes('secret-name'));
  });
  t.test('staff scan: it changes nothing (no sheet write, no audit row) and never calls a sharing method', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../../apps-script/office-game.gs'), 'utf8');
    const body = src.slice(src.indexOf('function officeGameStaffScan_'), src.indexOf('// A code word only'));
    assert.ok(!/setSharing|addViewer|addEditor|setOwner|setTrashed|createFile|officeAuditWrite_|Logger\.log|console\./.test(body));
  });
};
