// LMCS Office Backend -- the game's native Fee Clerk screens (lms-game W2, lane-g; Uday, 12 Nov: money screens "Read and write now").
// Two ways in, both from doPost (office.gs), both for game* actions only:
//  1. The classic proxy (lms-game supabase/functions/classic), server to server:
//     {action:'gameX', key, role, campus, email, params} -> {success:true, data} | {success:true, data:{ok:false, code}} | {success:false, error}
//     The game has already checked the caller's role and school (role_grants under RLS); the key proves the call came from it.
//     The bridge then runs the SAME office action through officeDispatch_: the office's own role check, campus check, script
//     lock and Audit rows (who, when, action, row id) are unchanged. No money rule lives here.
//  2. The browser's upload parts for a photo (a bill, a deposit slip), against a ticket the proxy handed out (gameFileTicket):
//     {action:'gameUploadPart', ticket, part, of, base64}: ~1.9 MB base64 parts, in order; the last one runs file.upload and
//     answers {success, fileId}. Fleet's contract (V2, 12 Nov), so lane-t's shared uploader (app/src/classic/upload.ts) serves both.
// Who: a Fee Clerk at their own school reads and writes; the Owner reads only (V2, 12 Nov). Script Property OFFICE_GAME_KEY (set by
// Uday; the same value as the game's CLASSIC_OFFICE_KEY secret). Never logs the key, email, params or amounts.

// accounts_verifier (lms-game 669): the office's own opening.set / account.opening allow FinanceHead; the bridge lets this role reach ONLY the
// specs marked verifier (the two seal writes + the Day Book review reads), so none of FinanceHead's other powers (close, sign…) is reachable
var OFFICE_GAME_ROLE = { fee_clerk: 'FeeClerk', owner: 'Owner', principal: 'Principal', accounts_verifier: 'FinanceHead' }; // principal: the cash approvals (lane-d slice 2)
var OFFICE_GAME_TICKET_MS = 10 * 60 * 1000;
var OFFICE_GAME_PART_MAX = 2000000; // base64 characters per part (~1.5 MB of bytes)
var OFFICE_GAME_PARTS_MAX = 20;     // a 25 MB fuel video is 18 parts

// game action -> the office action it runs. num: params turned into integers; json: params parsed as JSON; bool: 'true' / 'false'
// only; list: a comma list into an array (blank = []). Every other param stays a
// string. `write` must match the office action's own `write` (a test checks it). The campus always comes from the proxy, never params.
var OFFICE_GAME_ACTIONS = {
  gameToday: { act: 'today.get' },
  gameConfig: { act: 'config.get', verifier: true },
  gameDaybookList: { act: 'daybook.list', verifier: true },
  gameDaybookBalances: { act: 'daybook.balances', verifier: true },
  gameDaybookAdd: { act: 'daybook.add', write: true, num: ['amount_paise', 'litres_ml', 'odometer_km'], list: ['components'] },
  gameDaybookReverse: { act: 'daybook.reverse', write: true },
  gameDaybookAttachVideo: { act: 'daybook.attach_video', write: true, bool: ['replace'] }, // a pump video for a saved fuel entry (W2 slice 2)
  gameDepositList: { act: 'deposit.list', verifier: true }, // the verifier signs deposits, so reads them
  gameRecon: { act: 'recon.get', verifier: true },
  gameDepositAdd: { act: 'deposit.add', write: true, num: ['amount_paise'] },
  gameErpSet: { act: 'erp.set', write: true, num: ['amount_paise'] },
  gameLedger: { act: 'ledger.summary' },
  gameFundTransfer: { act: 'fund.transfer', write: true, num: ['amount_paise'] },
  gameHandovers: { act: 'cash.handovers' },
  gameHandover: { act: 'cash.handover', write: true, num: ['amount_paise'] },
  gameHandoverAccept: { act: 'cash.accept', write: true },
  gameHandoverDispute: { act: 'cash.dispute', write: true },
  gameReportGet: { act: 'report.get' },
  gameReportSubmit: { act: 'report.submit', write: true, num: ['footfall'], json: ['hourly', 'cash'] },
  gameDriverFillDaybook: { act: 'driverfill.daybook', write: true }, // Fleet's office-driver-fills.gs action, unchanged: a confirmed fill into the day book
  gameStartGet: { act: 'start.get' },                                          // W2 slice 4: the Day Book starting-data quests
  gameStartSave: { act: 'start.save', write: true, json: ['fields'], bool: ['skip'] },
  gameStartSubmit: { act: 'start.submit', write: true },
  gameDaybookCount: { act: 'daybook.count', write: true, num: ['counted_paise'] },   // lane-d: the end-of-day cash count
  gameDaybookCounts: { act: 'daybook.counts', verifier: true },
  gameFileView: { act: 'file.view', principal: true, verifier: true }, // the office marks it write only to take the lock for its Audit row; it changes no data
  gameFileTicket: { ticket: true, write: true, verifier: true }, // lane-d: the accounts verifier uploads the Tally documents too (category document)
  // lane-d (16 Nov; Jarvis/Uday: "OWNER ONLY", as the office's own rule FinanceHead/Owner): the accounts set-up. owner: true is the one
  // exception to "the Owner reads only here", for these five only; a Fee Clerk is refused here (read_only) and by the office rule.
  // campusRows: each row's campus is forced to the proxy's school (a row can't name another).
  gameAccountAdd: { act: 'account.add', write: true, owner: true },
  gameAccountOpening: { act: 'account.opening', write: true, owner: true, verifier: true, num: ['amount_paise'] },
  // lane-d go-live: the Owner's seal of the opening books sets the Day Book's own opening (cash per box, bank, UPI); refused once the book has an entry
  gameOpeningSet: { act: 'opening.set', write: true, owner: true, verifier: true, json: ['balances'] },
  // 1450: the bank opening, once, after a cash-only Seal (the Finance Head or the Owner); allowed after entries, refused a second time
  gameOpeningBankSet: { act: 'opening.bankSet', write: true, owner: true, verifier: true, num: ['amount_paise'] },
  gameOpeningBankStatus: { act: 'opening.bankStatus', owner: true, verifier: true },   // 1450: counts only (sealed, bank unset / zero_seal / set)
  // lane-d: the Tally set-up answers (the accounts verifier's quests; the Owner sees and may answer too)
  gameTallyGet: { act: 'tally.get', verifier: true },
  gameTallySet: { act: 'tally.set', write: true, owner: true, verifier: true },
  // ponytail: account.opening's "once per account" looks only at this FY's and last FY's books (officeRecentBooks_), so a second opening
  // two or more years later isn't caught. An all-years check opens one book per past FY on every save; add it if that ever happens.
  gameVehicleAdd: { act: 'vehicle.add', write: true, owner: true },
  gameVehiclesImport: { act: 'vehicles.import', write: true, owner: true, json: ['vehicles'], campusRows: 'vehicles' },
  gameCollectionAdd: { act: 'collection.add', write: true, owner: true },
  gameHeadsHide: { act: 'heads.hide', write: true, owner: true, bool: ['hidden'] },   // lane-d: per-school hidden expense heads
  // lane-d slice 2: cash payments above the school's limit wait for the Principal (or the Owner)
  // lane-d (Uday, 26 Nov): payments above the cash limit are requests; the clerk raises, the Finance Head (verifier) or the Owner decides, pays by bank outside the portal, marks paid, attaches the proof
  gamePayReqAdd: { act: 'payreq.add', write: true, num: ['amount_paise'] },
  gamePayReqList: { act: 'payreq.list', verifier: true },
  gameBillsOpen: { act: 'bills.open', verifier: true }, // bills to pay (fuel on credit): the register; a settlement is gamePayReqAdd with settles_account + bills
  gamePayReqDecide: { act: 'payreq.decide', write: true, owner: true, verifier: true, bool: ['approve'] },
  gamePayReqPaid: { act: 'payreq.paid', write: true, owner: true, verifier: true },
  gamePayReqProof: { act: 'payreq.proof', write: true, owner: true, verifier: true },
  gameSyncExport: { act: 'sync.export', owner: true, num: ['offset', 'limit'] }, // lane-d: read-only paged tab copy for the Mac sync (Owner role)
  gameSyncImport: { act: 'sync.import', write: true, owner: true, json: ['rows'] },   // Day Book Phase A: the game's rows into the sheet, append only (Owner role, the Mac's export)
  gameSyncNative: { act: 'sync.native', write: true, owner: true, bool: ['on'] },          // Day Book Phase A: the switch, so the office refuses the game's writes for that school
  gameSyncConfig: { act: 'sync.config', owner: true },                                 // Day Book Phase A: accounts, limits, collections, vehicles, hidden heads, read only
  // lane-d batch 5 (parity audit): the day's close, its reopen, and the Finance Head's deposit signature, as the office's own actions
  gameDayClose: { act: 'day.close', write: true, owner: true, verifier: true },   // the Finance Head (verifier) or the Owner
  gameDayReopen: { act: 'day.reopen', write: true, owner: true },                  // the Owner only
  gameDepositSign: { act: 'deposit.sign', write: true, owner: true, verifier: true },
  gamePending: { act: 'daybook.pending', principal: true },
  gameDecide: { act: 'daybook.decide', write: true, approver: true, bool: ['approve'] },
  gameLimitSet: { act: 'limit.set', write: true, owner: true, num: ['limit_paise'] },
};
// who may write through the game: the Fee Clerk, or for an owner: true action the set-up roles (a Finance Head joins this list when
// the game has one)
var OFFICE_GAME_SETUP_ROLES = ['owner'];

function officeGameRefuse_(code) { return { success: true, data: { ok: false, code: code } }; }

// Constant-time string compare (equal lengths only; a length difference is not secret here: keys and signatures have fixed lengths).
function officeConstEq_(want, given) {
  if (typeof want !== 'string' || typeof given !== 'string' || given.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

function officeGameKeyOk_(given) {
  const want = PropertiesService.getScriptProperties().getProperty('OFFICE_GAME_KEY');
  return !!want && officeConstEq_(want, given);
}

function officeGame_(b) {
  if (b.action === 'gameUploadPart') return officeGameUploadPart_(b);
  if (!officeGameKeyOk_(b.key)) return { success: false, error: 'not_authorized' };
  if (b.action === 'gameStaffScanView') return officeGameStaffScan_(b); // D5: a driver's own Staff Master scan, served in the app (the proxy resolved the file id; see below)
  const spec = Object.prototype.hasOwnProperty.call(OFFICE_GAME_ACTIONS, b.action) ? OFFICE_GAME_ACTIONS[b.action] : null;
  const role = Object.prototype.hasOwnProperty.call(OFFICE_GAME_ROLE, b.role) ? OFFICE_GAME_ROLE[b.role] : null;
  if (!spec || !role) return officeGameRefuse_('unknown_action');
  if (b.role === 'principal' && !spec.principal && !spec.approver) return officeGameRefuse_('unknown_action');
  if (b.role === 'accounts_verifier' && !spec.verifier) return officeGameRefuse_('unknown_action'); // only the seal writes and the review reads // a Principal reaches only the cash approvals
  if (spec.write && !(b.role === 'accounts_verifier' ? !!spec.verifier : spec.approver ? ['principal', 'owner'].indexOf(b.role) !== -1 : spec.owner ? OFFICE_GAME_SETUP_ROLES.indexOf(b.role) !== -1 : b.role === 'fee_clerk')) return officeGameRefuse_('read_only'); // the Owner reads only here, but for the set-up
  const campus = String(b.campus || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,8}$/.test(campus)) return officeGameRefuse_('campus_needed');
  if (spec.write && !(typeof b.email === 'string' && /^[^\s@]+@[^\s@]+$/.test(b.email))) return officeGameRefuse_('who');
  const caller = { email: spec.write ? String(b.email).toLowerCase() : 'game:' + b.role, name: '', roles: [role], campuses: [campus], functions: [], viaGame: true }; // viaGame: only the game key gets here (opening.set needs it)
  const data = {};
  const p = b.params && typeof b.params === 'object' ? b.params : {};
  try {
    Object.keys(p).forEach(function (k) {
      if (k === 'campus') return;
      const v = String(p[k]);
      if ((spec.num || []).indexOf(k) !== -1) { if (!/^-?\d{1,12}$/.test(v)) throw officeCoded_('BAD_INPUT'); data[k] = Number(v); }
      else if ((spec.list || []).indexOf(k) !== -1) data[k] = v ? v.split(',').map(function (x) { return x.trim(); }).filter(Boolean) : [];
      else if ((spec.bool || []).indexOf(k) !== -1) { if (v !== 'true' && v !== 'false') throw officeCoded_('BAD_INPUT'); data[k] = v === 'true'; }
      else if ((spec.json || []).indexOf(k) !== -1) data[k] = JSON.parse(v);
      else data[k] = v;
    });
  } catch (err) { return officeGameRefuse_('BAD_INPUT'); }
  data.campus = campus;
  if (spec.campusRows) {
    if (!Array.isArray(data[spec.campusRows]) || data[spec.campusRows].length > 200) return officeGameRefuse_('BAD_INPUT');
    data[spec.campusRows] = data[spec.campusRows].map(function (x) { return Object.assign({}, x && typeof x === 'object' ? x : {}, { campus: campus }); });
  }
  officeMemoStart_();
  try {
    if (spec.ticket && b.role === 'accounts_verifier' && data.category !== 'document') return officeGameRefuse_('BAD_CATEGORY'); // the verifier uploads only the Tally documents
    if (spec.ticket) return { success: true, data: officeGameTicket_(caller, data) };
    const r = officeDispatch_(caller, spec.act, data);
    if (r.success === false) return officeGameRefuse_(officeGameCode_(r.code || r.error));
    const out = Object.assign({}, r); delete out.success;
    return { success: true, data: out };
  } catch (err) {
    // a header mismatch says where (tab!column:expected column, code constants only), so the Mac's counts can name it (V2, 27 Nov)
    if (err.code === 'HEADER_MISMATCH' && /^[A-Za-z]{2,30}!\d{1,3}:[a-z][a-z0-9_]{0,40}$/.test(String(err.where || ''))) return { success: true, data: { ok: false, code: 'HEADER_MISMATCH', where: err.where } };
    return officeGameRefuse_(officeGameCode_(err.code || err.message));
  } finally {
    OFFICE_MEMO = null;
  }
}

// ── D5 (Uday, 22 Dec: drivers SEE their scanned papers in Papers): gameStaffScanView ───────────────────────────────────────────────────
// {action:'gameStaffScanView', key, role: driver|owner, params:{file_id}} -> {success:true, data:{ok:true, mime, base64}} | data:{ok:false, code}.
// The game's classic proxy already checked WHO may see WHOSE paper and WHICH kind (lms-game 9203 driver_scan_ref: the caller's own licence, medical or police
// scan, nothing else) and sends the Drive file id it resolved; the phone never names a file. This function adds the Drive-side fences, so even a leaked
// game key cannot read arbitrary Drive files: the file must sit UNDER the Staff Master scans folder (Script Property STAFF_SCANS_ROOT, a folder id Uday
// sets once; unset = NOT_SET_UP, nothing is served), be an image or a PDF, and be small enough to pass through. No sharing is changed, nothing is
// written, and nothing is logged: not the id, not the name, not who asked.
var OFFICE_SCAN_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];
var OFFICE_SCAN_MAX = 4 * 1024 * 1024; // bytes; the base64 goes through the proxy as one JSON answer
var OFFICE_SCAN_DEPTH = 12;            // folder levels walked up from the file

// true when `file` sits somewhere under the folder `rootId` (its parents, their parents, up to OFFICE_SCAN_DEPTH levels)
function officeUnderFolder_(file, rootId) {
  let level = [file];
  const seen = {};
  for (let d = 0; d < OFFICE_SCAN_DEPTH && level.length; d++) {
    const next = [];
    for (let k = 0; k < level.length; k++) {
      const it = level[k].getParents();
      while (it.hasNext()) {
        const f = it.next(), id = f.getId();
        if (id === rootId) return true;
        if (!seen[id]) { seen[id] = true; next.push(f); }
      }
    }
    level = next;
  }
  return false;
}

function officeGameStaffScan_(b) {
  if (['driver', 'owner'].indexOf(b.role) === -1) return officeGameRefuse_('unknown_action');
  try { return officeGameStaffScanRun_(b); } catch (err) { return officeGameRefuse_('FAILED'); } // an uncaught Drive error would be auto-logged with the file's name (CDG L2)
}

function officeGameStaffScanRun_(b) {
  const p = b.params && typeof b.params === 'object' ? b.params : {};
  const id = String(p.file_id || '');
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(id)) return officeGameRefuse_('BAD_INPUT');
  const root = String(PropertiesService.getScriptProperties().getProperty('STAFF_SCANS_ROOT') || '').trim();
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(root)) return officeGameRefuse_('NOT_SET_UP');
  let file;
  try { file = DriveApp.getFileById(id); } catch (err) { return officeGameRefuse_('NOT_FOUND'); }
  if (!officeUnderFolder_(file, root)) return officeGameRefuse_('NOT_FOUND'); // outside the folder reads exactly like a missing file
  const mime = String(file.getMimeType() || '').toLowerCase();
  if (OFFICE_SCAN_MIMES.indexOf(mime) === -1) return officeGameRefuse_('BAD_TYPE');
  if (file.getSize() > OFFICE_SCAN_MAX) return officeGameRefuse_('TOO_BIG');
  return { success: true, data: { ok: true, mime: mime, base64: Utilities.base64Encode(file.getBlob().getBytes()) } };
}

// A code word only: the office's own codes (DAY_CLOSED, FILE_REQUIRED, BAD_AMOUNT, FORBIDDEN_CAMPUS…); a sentence becomes FAILED.
function officeGameCode_(s) { const c = String(s || ''); return /^[A-Z][A-Z0-9_]{1,40}$/.test(c) ? c : 'FAILED'; }

// ── Photo tickets ────────────────────────────────────────────────────
// gameFileTicket {id, category, mime, name?, belongs_to?} -> {url, expiresAt}. The ticket binds who (email), where (campus) and
// which file (id, category, mime), expires in 10 minutes and is burned by the last part. Signed with the game key, so only this
// backend can mint or check one. The browser holds it for minutes; it is never the key.
function officeGameB64_(s) { return Utilities.base64EncodeWebSafe(s).replace(/=+$/, ''); }
function officeGameSign_(body) {
  const key = PropertiesService.getScriptProperties().getProperty('OFFICE_GAME_KEY');
  return officeGameB64_(Utilities.computeHmacSha256Signature(body, key));
}

function officeGameTicket_(caller, data) {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(String(data.id || ''))) throw officeCoded_('MISSING_ID');
  if (OFFICE_FILE_CATEGORIES.indexOf(data.category) === -1) throw officeCoded_('BAD_CATEGORY');
  if (OFFICE_FILE_MIMES.indexOf(data.mime) === -1) throw officeCoded_('BAD_MIME');
  const exp = officeNow_().getTime() + OFFICE_GAME_TICKET_MS;
  const t = { c: data.campus, e: caller.email, i: String(data.id), k: data.category, m: data.mime, n: String(data.name || '').slice(0, 100),
    b: String(data.belongs_to || '').slice(0, 80), x: exp, r: Utilities.getUuid() };
  const body = officeGameB64_(JSON.stringify(t));
  const url = (PropertiesService.getScriptProperties().getProperty('OFFICE_WEBAPP_URL') || ScriptApp.getService().getUrl());
  return { url: url + '?ticket=' + body + '.' + officeGameSign_(body) + '&action=gameUploadPart', expiresAt: new Date(exp).toISOString() };
}

// The ticket's fields if its signature holds and it hasn't expired or been burned; else null.
function officeGameTicketOk_(s) {
  const at = String(s || '').indexOf('.');
  if (at < 1) return null;
  const body = s.slice(0, at), sig = s.slice(at + 1);
  if (!PropertiesService.getScriptProperties().getProperty('OFFICE_GAME_KEY') || !officeConstEq_(officeGameSign_(body), sig)) return null; // constant time, like the key compare
  let t;
  try { t = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(body + '==='.slice((body.length + 3) % 4))).getDataAsString()); } catch (err) { return null; }
  if (!t || typeof t.x !== 'number' || t.x < officeNow_().getTime()) return null;
  if (CacheService.getScriptCache().get('office_game_burnt_' + t.r)) return null;
  return t;
}

// One part. Parts wait in a Drive folder (OFFICE_DRIVE_ROOT/_game_parts) under the ticket's nonce: a resent part replaces its file,
// so a retry stores nothing twice. The last part reassembles the bytes, runs file.upload as the ticket's Fee Clerk, burns the
// ticket and removes the parts.
function officeGameUploadPart_(b) {
  const t = officeGameTicketOk_(b.ticket);
  if (!t) return { success: false, error: 'not_authorized' };
  const part = Number(b.part), of = Number(b.of), base64 = String(b.base64 || '');
  if (!Number.isInteger(part) || !Number.isInteger(of) || of < 1 || of > OFFICE_GAME_PARTS_MAX || part < 1 || part > of) return { success: false, error: 'BAD_PART' };
  if (!base64 || base64.length > OFFICE_GAME_PART_MAX || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) return { success: false, error: 'BAD_PART' };
  const root = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('OFFICE_DRIVE_ROOT'));
  const lock = LockService.getScriptLock();
  let dir;
  lock.waitLock(20000);
  try { // only the part's own file under the lock; file.upload below takes the lock itself
    dir = officeFolder_(officeFolder_(root, '_game_parts'), t.r);
    const name = 'part-' + part + '-of-' + of;
    const old = dir.getFilesByName(name);
    while (old.hasNext()) old.next().setTrashed(true);
    dir.createFile(name, base64, 'text/plain');
  } finally { lock.releaseLock(); }
  if (part < of) return { success: true };
  const bytes = [];
  for (let i = 1; i <= of; i++) {
    const it = dir.getFilesByName('part-' + i + '-of-' + of);
    if (!it.hasNext()) return { success: false, error: 'PARTS_MISSING' };
    Array.prototype.push.apply(bytes, Utilities.base64Decode(it.next().getBlob().getDataAsString()));
  }
  const caller = { email: t.e, name: '', roles: ['FeeClerk'], campuses: [t.c], functions: [] };
  officeMemoStart_();
  let r;
  try {
    r = officeDispatch_(caller, 'file.upload', { id: t.i, campus: t.c, category: t.k, mime: t.m, name: t.n || 'photo', belongs_to: t.b,
      base64: Utilities.base64Encode(bytes) });
  } catch (err) { return { success: false, error: officeGameCode_(err.code || err.message) }; }
  finally { OFFICE_MEMO = null; }
  if (r.success === false) return { success: false, error: officeGameCode_(r.code || r.error) };
  CacheService.getScriptCache().put('office_game_burnt_' + t.r, '1', 21600);
  dir.setTrashed(true);
  return { success: true, fileId: r.id };
}
