// LMCS Office Backend -- store layer: tables, idempotent append, audit.
// Script Properties (read at call time; no IDs in source):
//   OFFICE_SS_<CAMPUS>_<FY>  the campus's yearly book, e.g. OFFICE_SS_LMS1_2026-27
//   OFFICE_CONFIG_SS         the Office Config book
// One tab per table, header in row 1. Records are append-only: nothing here updates or deletes a row.

var OFFICE_TABLES = {
  DayBook: ['id', 'campus', 'entry_date', 'direction', 'mode', 'bucket', 'category', 'amount_paise', 'payee', 'narration', 'file_id', 'reverses', 'created_at', 'created_by',
    'account', 'charged_to', 'vehicle', 'litres_ml', 'odometer_km', 'odometer_note', 'supplier_bill_no', 'settles_account', 'settles', 'source', 'legacy_category', 'mapped_by', 'collection', 'components', 'video_file_id'],
  Opening: ['id', 'campus', 'mode', 'bucket', 'amount_paise', 'created_at', 'created_by', 'account', 'seal'],
  Closes: ['id', 'campus', 'close_date', 'closing_json', 'created_at', 'created_by'],
  Reopens: ['id', 'campus', 'close_date', 'reason', 'created_at', 'created_by'],
  Reports: ['id', 'campus', 'report_date', 'json', 'late', 'submitted_for', 'created_at', 'created_by'],
  Deposits: ['id', 'campus', 'covers_date', 'amount_paise', 'bank_ref', 'file_id', 'created_at', 'created_by', 'bank_account'],
  DepositSigns: ['id', 'campus', 'deposit_id', 'created_at', 'created_by'],
  ErpTotals: ['id', 'campus', 'total_date', 'amount_paise', 'created_at', 'created_by'],
  Files: ['id', 'campus', 'drive_id', 'name', 'size', 'fingerprint', 'category', 'belongs_to', 'created_at', 'created_by'],
  Substitutes: ['id', 'campus', 'email', 'from_date', 'to_date', 'created_at', 'created_by'],
  CashCounts: ['id', 'campus', 'count_date', 'bucket', 'counted_paise', 'closing_paise', 'difference_paise', 'reason', 'created_at', 'created_by'], // lane-d: end-of-day cash count
  // lane-d slice 2 (Uday, 19 Nov: "a cash entry above 2000 should be sent for approvals"): a cash payment above the school's limit waits
  // here, outside the DayBook, so no balance, floor or summary counts it until the Principal (or the Owner) approves it; `row` is the
  // exact DayBook row to write then. Decisions: one per pending entry (approved | rejected, a rejection says why).
  Pending: ['id', 'campus', 'entry_date', 'direction', 'mode', 'bucket', 'category', 'amount_paise', 'payee', 'narration', 'file_id', 'account', 'row', 'created_at', 'created_by'],
  Decisions: ['id', 'campus', 'entry_id', 'state', 'reason', 'created_at', 'created_by'],
  // lane-d (Uday, 26 Nov): a payment above the cash limit is a request to the Finance Head (Pawan), who pays it by bank outside the portal; see office-payreq.gs
  PayRequests: ['id', 'campus', 'entry_date', 'payee', 'amount_paise', 'category', 'narration', 'file_id', 'charged_to', 'created_at', 'created_by', 'settles_account', 'bills'],
  PayEvents: ['id', 'campus', 'request_id', 'state', 'reason', 'bank_ref', 'proof_file_id', 'paid_date', 'entry_id', 'created_at', 'created_by'],
  Audit: ['id', 'ts', 'who', 'action', 'tab', 'row_id', 'campus', 'after'],
};

// Per-request memo (payroll.gs PAY_MEMO pattern): officeHandle_ starts it for each call and drops it at the end;
// books opened and tab values read are reused within the call, and every row write forgets the values read.
// null (outside a request: editor runs, nightly backup) means no memo.
var OFFICE_MEMO = null;
function officeMemoStart_() { OFFICE_MEMO = { books: {}, values: new Map() }; }

// Script Property naming a campus's book for a financial year, and whether it is configured.
function officeBookKey_(campus, fy) { return 'OFFICE_SS_' + String(campus).toUpperCase() + '_' + fy; }
function officeHasBook_(campus, fy) { return !!PropertiesService.getScriptProperties().getProperty(officeBookKey_(campus, fy)); }

// The financial year before `fy`: '2026-27' -> '2025-26'.
function officePrevFy_(fy) {
  const start = Number(fy.slice(0, 4)) - 1;
  return start + '-' + String((start + 1) % 100).padStart(2, '0');
}

// Books holding records for a campus: this financial year's, then the previous one's if it exists (R15 pattern).
function officeRecentBooks_(campus) {
  const prevFy = officePrevFy_(officeFy_(officeToday_()));
  const books = [officeOpen_(campus, officeFy_(officeToday_()))];
  if (officeHasBook_(campus, prevFy)) books.push(officeOpen_(campus, prevFy));
  return books;
}

// The campus's book for a financial year, with any missing tab created (existing headers are never rewritten).
function officeOpen_(campus, fy) {
  const key = officeBookKey_(campus, fy);
  if (OFFICE_MEMO && OFFICE_MEMO.books[key]) return OFFICE_MEMO.books[key];
  const id = PropertiesService.getScriptProperties().getProperty(key);
  if (!id) throw new Error('NO_BOOK');
  const ss = SpreadsheetApp.openById(id);
  Object.keys(OFFICE_TABLES).forEach(function (tab) {
    const have = ss.getSheetByName(tab);
    if (have) { officeEnsureHeader_(have, OFFICE_TABLES[tab]); return; }
    const sh = ss.insertSheet(tab);
    officeWidenGrid_(sh, OFFICE_TABLES[tab].length); // a new sheet has 26 columns (P7)
    sh.getRange(1, 1, 1, OFFICE_TABLES[tab].length).setNumberFormat('@').setValues([OFFICE_TABLES[tab]]);
    sh.setFrozenRows(1);
    if (OFFICE_MONEY_TABS.indexOf(tab) !== -1) officeProtectMoneyTabs_(ss); // a money tab added to a live book is locked the moment it exists
  });
  if (OFFICE_MEMO) OFFICE_MEMO.books[key] = ss; // memoised only once the headers check out
  return ss;
}

// Day Book #3 (V2, 7 Dec): one tab of a campus book, READ ONLY. Unlike officeOpen_ it never creates a missing tab or appends missing header
// cells (the Mac's sync and reconciliation must not write to a live sheet): a missing tab reads as no rows; a header that is not a prefix of the
// tab's columns is still HEADER_MISMATCH (same code and place as officeEnsureHeader_); a header short of the newest columns just reads them as blank.
function officeReadTab_(campus, fy, tab) {
  const id = PropertiesService.getScriptProperties().getProperty(officeBookKey_(campus, fy));
  if (!id) throw new Error('NO_BOOK');
  const ss = SpreadsheetApp.openById(id), sh = ss.getSheetByName(tab);
  if (!sh) return [];
  const columns = OFFICE_TABLES[tab], n = sh.getLastColumn();
  const head = n ? sh.getRange(1, 1, 1, n).getValues()[0].map(String) : [];
  while (head.length && head[head.length - 1] === '') head.pop();
  const at = officeHeaderMismatch_(head, columns);
  if (at !== -1) {
    const err = new Error('HEADER_MISMATCH: ' + tab + '!' + (at + 1));
    err.code = 'HEADER_MISMATCH'; err.where = tab + '!' + (at + 1) + ':' + (columns[at] || 'extra_column');
    throw err;
  }
  return officeRows_(ss, tab);
}

// Day Book Phase A (V2, 7 Dec): a campus book for the game's export to APPEND to, opened by id, never through officeOpen_: `tab` and Audit
// must already exist with their full headers. A missing tab is NO_TAB, a short or wrong header HEADER_MISMATCH (same where as officeReadTab_);
// nothing is created, widened or rewritten here. The rows themselves go in through officeAppend_ (once per id).
function officeSyncBook_(campus, fy, tab) {
  const id = PropertiesService.getScriptProperties().getProperty(officeBookKey_(campus, fy));
  if (!id) throw new Error('NO_BOOK');
  const ss = SpreadsheetApp.openById(id);
  [tab, 'Audit'].forEach(function (t) {
    const sh = ss.getSheetByName(t);
    if (!sh) throw officeCoded_('NO_TAB');
    const columns = OFFICE_TABLES[t], n = sh.getLastColumn();
    const head = n ? sh.getRange(1, 1, 1, n).getValues()[0].map(String) : [];
    while (head.length && head[head.length - 1] === '') head.pop();
    let at = officeHeaderMismatch_(head, columns);
    if (at === -1 && head.length < columns.length) at = head.length;   // short: a write would land under no header
    if (at !== -1) {
      const err = new Error('HEADER_MISMATCH: ' + t + '!' + (at + 1));
      err.code = 'HEADER_MISMATCH'; err.where = t + '!' + (at + 1) + ':' + (columns[at] || 'extra_column');
      throw err;
    }
  });
  return ss;
}

// One Config tab, READ ONLY (officeConfigBook_ creates and extends tabs): a missing tab reads as no rows.
function officeReadConfigTab_(tab) {
  const ss = officeConfig_(), sh = ss.getSheetByName(tab);
  return sh ? officeRows_(ss, tab) : [];
}

// Sheets throws past the grid, so widen it to `n` columns before writing there.
function officeWidenGrid_(sheet, n) {
  if (sheet.getMaxColumns() < n) sheet.insertColumnsAfter(sheet.getMaxColumns(), n - sheet.getMaxColumns());
}

// Brings an existing tab's header up to `columns` by appending the missing trailing ones (text-formatted).
// Existing header cells and rows are never rewritten; a header that is not a prefix of `columns` is a mismatch.
function officeEnsureHeader_(sheet, columns) {
  const n = sheet.getLastColumn();
  const head = n ? sheet.getRange(1, 1, 1, n).getValues()[0].map(String) : [];
  while (head.length && head[head.length - 1] === '') head.pop();
  const at = officeHeaderMismatch_(head, columns);
  if (at !== -1) { // names the tab and column so the fix is a header repair, not a hunt (code stays HEADER_MISMATCH)
    const err = new Error('HEADER_MISMATCH: ' + sheet.getName() + '!' + (at + 1));
    err.code = 'HEADER_MISMATCH';
    err.where = sheet.getName() + '!' + (at + 1) + ':' + (columns[at] || 'extra_column'); // the tab, the column number and the column the code expects: never the sheet's own cell
    throw err;
  }
  if (head.length >= columns.length) return;
  officeWidenGrid_(sheet, columns.length);
  sheet.getRange(1, head.length + 1, 1, columns.length - head.length).setNumberFormat('@').setValues([columns.slice(head.length)]);
}

// The first column (0-based) where `head` stops being a prefix of `columns`, or -1 when it is one.
function officeHeaderMismatch_(head, columns) {
  for (let i = 0; i < head.length; i++) if (head[i] !== columns[i]) return i;
  return -1;
}

// Run from the editor: logs every tab whose header would raise HEADER_MISMATCH, in the Config book and every campus
// book named in Script Properties, with the column, what the sheet has and what the code expects. Reads only.
function officeCheckHeaders() {
  const props = PropertiesService.getScriptProperties().getProperties(), out = [];
  const check = function (label, ss, tabs) {
    Object.keys(tabs).forEach(function (tab) {
      const sh = ss.getSheetByName(tab);
      if (!sh || !sh.getLastColumn()) return;
      const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
      while (head.length && head[head.length - 1] === '') head.pop();
      const at = officeHeaderMismatch_(head, tabs[tab]);
      if (at !== -1) out.push(label + ' / ' + tab + ' column ' + (at + 1) + ': sheet has "' + head[at] + '", code expects "' + (tabs[tab][at] || '(nothing: extra column)') + '". Sheet row 1: ' + head.join(' | '));
    });
  };
  if (props.OFFICE_CONFIG_SS) {
    const tabs = {};
    ['Accounts', 'Vehicles', 'Collections', 'StartData', 'SetupQuests', 'Settings', 'Handovers'].forEach(function (t) { tabs[t] = OFFICE_CONFIG_SEED[t][0]; });
    check('Config', SpreadsheetApp.openById(props.OFFICE_CONFIG_SS), tabs);
  }
  Object.keys(props).filter(function (k) { return /^OFFICE_SS_/.test(k); }).sort().forEach(function (k) {
    check(k.replace('OFFICE_SS_', ''), SpreadsheetApp.openById(props[k]), OFFICE_TABLES);
  });
  Logger.log(out.length ? out.join('\n') : 'Every Office header matches.');
  return out;
}

// lane-d go-live: run from the editor (reads only). Per school book: how many DayBook rows (and how many are money out), Closes and
// school-level Opening rows, and the first and last entry date: counts and dates only, no amounts, names or ids. Since 1587 a book with
// DayBook rows or Closes can still take an opening from the game's Seal (the latest row wins). Reads the sheets raw, so a bad header is counted too.
function officeGoLiveCheck() {
  const props = PropertiesService.getScriptProperties().getProperties(), out = [];
  const rows = function (ss, tab) {
    const sh = ss.getSheetByName(tab);
    if (!sh || sh.getLastRow() < 2) return { head: [], list: [] };
    const v = sh.getDataRange().getValues();
    return { head: v[0].map(String), list: v.slice(1).filter(function (r) { return String(r[0]).trim() !== ''; }) };
  };
  Object.keys(props).filter(function (k) { return /^OFFICE_SS_/.test(k); }).sort().forEach(function (k) {
    const ss = SpreadsheetApp.openById(props[k]);
    const db = rows(ss, 'DayBook'), di = db.head.indexOf('direction'), dd = db.head.indexOf('entry_date');
    const dates = db.list.map(function (r) { const x = r[dd]; return x instanceof Date ? Utilities.formatDate(x, 'Asia/Kolkata', 'yyyy-MM-dd') : String(x || ''); }).filter(Boolean).sort();
    const op = rows(ss, 'Opening'), ai = op.head.indexOf('account');
    const n = { daybook: db.list.length, out: db.list.filter(function (r) { return String(r[di]) === 'OUT'; }).length, closes: rows(ss, 'Closes').list.length,
      opening: op.list.filter(function (r) { return ai === -1 || String(r[ai] || '') === ''; }).length };
    out.push(k.replace('OFFICE_SS_', '') + ': DayBook rows ' + n.daybook + ' (money out ' + n.out + '), Closes ' + n.closes + ', school Opening rows ' + n.opening +
      (dates.length ? ', entries ' + dates[0] + ' to ' + dates[dates.length - 1] : '') + ' → ' + (n.daybook || n.closes ? 'OPENING LOCKED' : 'opening can be set'));
  });
  Logger.log(out.length ? out.join('\n') : 'No school books in Script Properties.');
  return out;
}

function officeConfig_() {
  const id = PropertiesService.getScriptProperties().getProperty('OFFICE_CONFIG_SS');
  if (!id) throw new Error('NO_BOOK');
  if (OFFICE_MEMO && OFFICE_MEMO.books.OFFICE_CONFIG_SS) return OFFICE_MEMO.books.OFFICE_CONFIG_SS;
  const ss = SpreadsheetApp.openById(id);
  if (OFFICE_MEMO) OFFICE_MEMO.books.OFFICE_CONFIG_SS = ss;
  return ss;
}

// All rows of a tab as objects keyed by the header row. Cells are text; *_paise, *_ml, *_km and size read as Number, late as boolean.
function officeCell_(col, v) {
  if (/_(paise|ml|km)$/.test(col) || col === 'size') return v === '' ? '' : Number(v);
  if (col === 'late') return v === true || String(v).toLowerCase() === 'true';
  return v === null || v === undefined ? '' : String(v);
}

function officeRows_(ss, tab) {
  const seen = OFFICE_MEMO && OFFICE_MEMO.values.get(ss);
  let v = seen && seen[tab];
  if (!v) {
    const sh = ss.getSheetByName(tab);
    if (!sh) throw new Error('NO_TAB: ' + tab);
    v = sh.getDataRange().getValues();
    if (OFFICE_MEMO) { if (!seen) OFFICE_MEMO.values.set(ss, {}); OFFICE_MEMO.values.get(ss)[tab] = v; }
  }
  const head = v[0] || [];
  return v.slice(1).map(function (r) {
    const o = {};
    head.forEach(function (h, i) { o[h] = officeCell_(h, r[i]); });
    return o;
  });
}

// Columns of a campus-book table, or of a Config tab (Accounts, Vehicles) from its seed header.
function officeCols_(tab) { return OFFICE_TABLES[tab] || (OFFICE_CONFIG_SEED[tab] && OFFICE_CONFIG_SEED[tab][0]); }

function officeWriteRow_(ss, tab, obj) {
  const cols = officeCols_(tab);
  const sh = ss.getSheetByName(tab);
  // '@' = plain text, so Sheets never turns ISO dates into Dates or '=...' text into formulas.
  sh.getRange(sh.getLastRow() + 1, 1, 1, cols.length).setNumberFormat('@').setValues([cols.map(function (c) { return obj[c] === undefined ? '' : obj[c]; })]);
  if (OFFICE_MEMO) OFFICE_MEMO.values = new Map(); // reads after a write see it
}

// Appends `row` to `tab` once per row.id and audits it. Caller must hold the script lock (officeHandle_ does
// for write actions). Stamps created_at/created_by, and campus if absent. opts: {action} names the audit row;
// {key} the unique column (default 'id'; Vehicles use 'reg'); {auditSs} the book whose Audit tab records it
// (Config books have none).
function officeAppend_(ss, tab, row, caller, opts) {
  if (!officeCols_(tab)) throw new Error('NO_TAB: ' + tab);
  const key = (opts && opts.key) || 'id';
  if (!row || !row[key]) throw new Error('MISSING_ID');
  const id = String(row[key]);
  if (officeRows_(ss, tab).some(function (r) { return String(r[key]) === id; })) return { id: id, duplicate: true };
  const iso = officeNow_().toISOString();
  const full = Object.assign({}, row, { [key]: id, created_at: iso, created_by: (opts && opts.createdBy) || caller.email }); // createdBy: an approved entry stays the clerk's
  if (!full.campus) full.campus = (opts && opts.campus) || '';
  officeWriteRow_(ss, tab, full);
  officeWriteRow_((opts && opts.auditSs) || ss, 'Audit', {
    id: Utilities.getUuid(), ts: iso, who: caller.email, action: (opts && opts.action) || '',
    tab: tab, row_id: id, campus: full.campus, after: JSON.stringify(full),
  });
  return { id: id, duplicate: false };
}

// 1450: change one existing row in place (index = 0-based among data rows), and audit it with the row before and after. Only for a
// row the caller's rule says may be replaced (opening.bankSet's old-Seal ₹0 bank row). Caller holds the lock.
function officeReplaceRow_(ss, tab, index, patch, caller, opts) {
  const cols = officeCols_(tab), sh = ss.getSheetByName(tab), before = officeRows_(ss, tab)[index];
  if (!before) throw new Error('NO_ROW');
  const after = Object.assign({}, before, patch);
  sh.getRange(index + 2, 1, 1, cols.length).setNumberFormat('@').setValues([cols.map(function (c) { return after[c] === undefined ? '' : after[c]; })]);
  if (OFFICE_MEMO) OFFICE_MEMO.values = new Map();
  officeWriteRow_(ss, 'Audit', { id: Utilities.getUuid(), ts: officeNow_().toISOString(), who: caller.email, action: (opts && opts.action) || '',
    tab: tab, row_id: before.id, campus: (opts && opts.campus) || before.campus || '', after: JSON.stringify({ before: before, after: after }) });
}

// One Audit row for an event that is not an appended record (e.g. file.view). Caller holds the lock.
function officeAuditWrite_(ss, caller, action, rowId, campus, after) {
  officeWriteRow_(ss, 'Audit', {
    id: Utilities.getUuid(), ts: officeNow_().toISOString(), who: caller.email, action: action,
    tab: 'Files', row_id: rowId, campus: campus, after: JSON.stringify(after),
  });
}
