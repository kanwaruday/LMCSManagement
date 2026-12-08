// LMCS Office Backend -- Fee Clerk + PRO Portal. Entry points, auth, campus/role enforcement, clock.
// Modules (separate files) each define a hoisted officeXxxActions_() returning
// {name: {roles, write, run(ctx, data)}}; officeAllActions_() below merges them, so a module
// file needs no registration beyond its line there. Script Properties (read at call time):
// OFFICE_GOOGLE_CLIENT_ID, OFFICE_ALLOWLIST_SHEET_ID. No IDs live in source (public repo).
// Allowlist (first tab; the shared Principal Allowlist, R40): A email, B name, C campus (one code or ALL: the
// pages' assets/auth.js reads C as one value, so a comma list here would break them), D roles (comma list).

var officeClock_ = null; // tests set a Date here (see officeNow_)

// a supporting Principal's switch (assets/auth.js actAs, supporting-charge.gs): not for this backend, refused before anything runs
function officeActAsRefused_(actAs) { return actAs !== undefined && actAs !== null && actAs !== ''; }
var OFFICE_SUPPORT_READ_ONLY = { success: false, code: 'SUPPORT_READ_ONLY', error: "You're supporting another school: this page is read-only there." };
function doGet(e) {
  if (officeActAsRefused_(e.parameter.actAs)) return ContentService.createTextOutput(JSON.stringify(OFFICE_SUPPORT_READ_ONLY)).setMimeType(ContentService.MimeType.JSON);
  return officeHandle_(e.parameter.action, e.parameter.idToken, e.parameter.data || {});
}

// Writes are POST with a text/plain JSON body (no CORS preflight).
function doPost(e) {
  let b = null; try { b = JSON.parse((e.postData && e.postData.contents) || '{}'); } catch (err) { b = null; }
  if (b && officeActAsRefused_(b.actAs)) return ContentService.createTextOutput(JSON.stringify(OFFICE_SUPPORT_READ_ONLY)).setMimeType(ContentService.MimeType.JSON);
  // the game's native screens (office-game.gs): the classic proxy's key-gated game* calls and the browser's ticket upload parts
  if (b && typeof b.action === 'string' && /^game[A-Z]\w*$/.test(b.action) && typeof officeGame_ === 'function') return officeJson_(officeGame_(b));
  return officeHandle_(null, null, null, (e.postData && e.postData.contents) || '{}');
}

function officeAllActions_() {
  return Object.assign({},
    typeof officeConfigActions_ === 'function' ? officeConfigActions_() : {},
    typeof officeDaybookActions_ === 'function' ? officeDaybookActions_() : {},
    typeof officeCloseActions_ === 'function' ? officeCloseActions_() : {},
    typeof officeReportActions_ === 'function' ? officeReportActions_() : {},
    typeof officeFilesActions_ === 'function' ? officeFilesActions_() : {},
    typeof officeDepositsActions_ === 'function' ? officeDepositsActions_() : {},
    typeof officeHandoverActions_ === 'function' ? officeHandoverActions_() : {},
    typeof officeTodayActions_ === 'function' ? officeTodayActions_() : {},
    typeof officeLedgerActions_ === 'function' ? officeLedgerActions_() : {},
    typeof officeStartActions_ === 'function' ? officeStartActions_() : {},
    typeof officeDriverFillsActions_ === 'function' ? officeDriverFillsActions_() : {});
}

// Verify the token on every call (cached 5 min), then check role and campus, then run.
// JSON is parsed inside the try so malformed input returns {success:false}: `data` may be a JSON
// string (GET), and `rawBody` (POST) carries the whole {action, idToken, data} envelope.
function officeHandle_(action, idToken, data, rawBody) {
  let caller = null;
  officeMemoStart_();
  try {
    if (rawBody !== undefined) { const b = JSON.parse(rawBody); action = b.action; idToken = b.idToken; data = b.data; }
    if (typeof data === 'string') data = JSON.parse(data);
    caller = officeCaller_(idToken);
    if (!caller) return officeJson_({ success: false, error: 'Not authorized' });
    return officeJson_(officeDispatch_(caller, action, data || {}));
  } catch (err) {
    if (err.message === 'FORBIDDEN_CAMPUS' && action === 'file.view') officeAuditRefusal_(caller, action, data);
    // A thrown error with a `code` (e.g. DAY_CLOSED) returns both, so clients can branch on code.
    return officeJson_(err.code ? { success: false, code: err.code, error: err.message } : { success: false, error: err.message });
  } finally {
    OFFICE_MEMO = null;
  }
}

// One action for a known caller: role check (or a Substitutes grant), campus check, then run, writes under the script lock.
// Returns the response object; throws the action's errors. Shared by officeHandle_ (the portal's signed-in pages) and
// officeGame_ (office-game.gs: the game's proxy, whose caller the game already checked), so both obey the same rules.
function officeDispatch_(caller, action, data) {
  const def = officeAllActions_()[String(action || '')];
  if (!def) return { success: false, error: 'Unknown action: ' + action };
  let viaSubstitute = false;
  if (!def.roles.some(function (r) { return caller.roles.indexOf(r) !== -1; })) {
    // Only actions that declare `substitute: true` honour a Substitutes grant (active for data.campus on data.report_date).
    viaSubstitute = !!def.substitute && officeIsSubstitute_(caller, data);
    if (!viaSubstitute) return { success: false, error: 'FORBIDDEN_ROLE' };
  }
  // Enforced here so no module can forget it: any action naming a campus must be one the caller holds.
  if (data.campus !== undefined && data.campus !== null && data.campus !== '') {
    officeAssertCampus_(caller, data.campus);
    data.campus = String(data.campus).trim().toUpperCase(); // canonical form: officeOpen_ builds its property key from it
  }
  // Day Book Phase A (chief-accountant #3): once a school's Day Book runs in the game, the office refuses the writes the game now owns, so the two
  // books can't drift. Pay requests, fund transfers, handovers and driver fills still write here and reach the game by absorb.
  // g2b-2 C: checked inside the script lock, so a write that waited behind sync.native sees the switch it waited for
  const native = def.write && OFFICE_NATIVE_GUARDED.indexOf(String(action)) !== -1 && data.campus;
  const ctx = { caller: caller, now: officeNow_(), viaSubstitute: viaSubstitute };
  if (!def.write) return Object.assign({ success: true }, def.run(ctx, data));
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (native && officeIsNative_(data.campus)) throw officeCoded_('NATIVE_BOOK');
    return Object.assign({ success: true }, def.run(ctx, data));
  } finally {
    lock.releaseLock();
  }
}

// Records a refused cross-campus file.view in the caller's own campus book (skipped if they have none);
// takes the lock itself because the refusal happens before the action's write lock. Never changes the response.
function officeAuditRefusal_(caller, action, data) {
  try {
    const home = caller && caller.campuses.filter(function (c) { return c !== 'ALL'; })[0];
    if (!home) return;
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      officeAuditWrite_(officeOpen_(home, officeFy_(officeToday_())), caller, action, String((data && data.id) || ''), home,
        { refused: 'FORBIDDEN_CAMPUS', requested: String((data && data.campus) || '') });
    } finally { lock.releaseLock(); }
  } catch (err) { /* audit failure must not change the response */ }
}

// Substitute grant lookup for the role check; any failure (bad date, no book, no helper) means no access.
function officeIsSubstitute_(caller, data) {
  try {
    if (typeof officeSubstitute_ !== 'function' || !data.campus || !officeIsoDate_(data.report_date)) return false;
    return officeSubstitute_(officeOpen_(String(data.campus).trim().toUpperCase(), officeFy_(data.report_date)), caller.email, data.report_date);
  } catch (err) { return false; }
}

function officeJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ── Auth ─────────────────────────────────────────────────────────────
// Verified Google ID token -> {email, name, campuses[], roles[]} from the allowlist, or null.
// Cached 5 min under a token hash: removing someone's access takes up to 5 minutes to apply.
function officeCaller_(idToken) {
  if (!idToken) return null;
  const key = 'office_tok_' + Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, idToken)
    .map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); }).join('');
  const cache = CacheService.getScriptCache();
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const caller = officeVerifyAllowlist_(idToken);
  if (caller) cache.put(key, JSON.stringify(caller), 300);
  return caller;
}

function officeVerifyAllowlist_(idToken) {
  const props = PropertiesService.getScriptProperties();
  const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  const p = JSON.parse(res.getContentText());
  if (p.aud !== props.getProperty('OFFICE_GOOGLE_CLIENT_ID') || (p.email_verified !== 'true' && p.email_verified !== true)) return null;
  const email = String(p.email || '').toLowerCase();
  const rows = SpreadsheetApp.openById(props.getProperty('OFFICE_ALLOWLIST_SHEET_ID')).getSheets()[0].getDataRange().getValues();
  const list = function (v) { return String(v || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean); };
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0] || '').trim().toLowerCase() !== email) continue;
    const caller = { email: email, name: String(rows[i][1] || '').trim(), campuses: list(rows[i][2]).map(function (c) { return c.toUpperCase(); }), roles: list(rows[i][3]), functions: officeFunctionsOf_(rows[0], rows[i]) };
    // Accounts (Tilak Sir) = FinanceHead on every campus. Applied here so the cached caller carries it.
    if (caller.roles.indexOf('Accounts') !== -1) {
      if (caller.roles.indexOf('FinanceHead') === -1) caller.roles.push('FinanceHead');
      caller.campuses = ['ALL'];
    }
    return caller;
  }
  return null;
}

// The allowlist's "Functions" column (found by header; '' or missing = []). Copy of gameFunctionsOf_ (game.gs): keep the two in step.
function officeFunctionsOf_(header, row) {
  const at = (header || []).map(function (h) { return String(h || '').trim().toLowerCase(); }).indexOf('functions');
  return at === -1 ? [] : String(row[at] || '').split(',').map(function (f) { return f.trim(); }).filter(Boolean);
}

function officeAssertCampus_(caller, campus) {
  const c = String(campus || '').trim().toUpperCase();
  if (!c || (caller.campuses.indexOf('ALL') === -1 && caller.campuses.indexOf(c) === -1)) throw new Error('FORBIDDEN_CAMPUS');
}

// ── Clock ────────────────────────────────────────────────────────────
function officeNow_() { return officeClock_ || new Date(); }

// Business date in Asia/Kolkata, 'YYYY-MM-DD'.
function officeToday_() { return Utilities.formatDate(officeNow_(), 'Asia/Kolkata', 'yyyy-MM-dd'); }

// Financial year (Apr-Mar) of an ISO date: '2026-04-01' -> '2026-27'.
function officeFy_(isoDate) {
  const y = Number(isoDate.slice(0, 4)), m = Number(isoDate.slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  return start + '-' + String((start + 1) % 100).padStart(2, '0');
}
