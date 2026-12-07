// ═══════════════════════════════════════════════════════════════════
// Employee Roster Proxy — narrow, public-read Web App in front of the
// Employee Master workbook (1OjVMUvpLM8JkdAwjmljCtZUI1VUqGLbic36cW9dm0C0).
//
// This project ALSO now contains staff-management-api.gs AND
// principal-allowlist.gs (merged in 2026-09-23, per Uday, to redeploy
// as one project instead of three) -- see each file's own header for
// what it adds. doGet() below is the ONE entry point for the whole
// project and routes to staffDoGet_()/allowlistDoGet_() for those
// files' actions. Note principal-allowlist.gs's merge is NOT a
// no-op for security the way staff-management-api.gs's was -- its
// OLD deployment was domain-restricted (lms.org.in only) and this
// one is "Anyone"; see that file's header for the trade-off Uday
// accepted.
//
// WHY THIS EXISTS (2026-08-27): that workbook is currently shared
// "anyone with the link" so the portal's client-side JS can read it
// directly — but Google Sheets sharing is per-FILE, not per-tab, and
// the same workbook also has EmpPersonal/EmpProfessional/EmpKeyNumbers
// tabs with home addresses, DOB, phone numbers, Aadhar, PAN, and bank
// account details for all 158 employees. Public sharing on the file
// exposes all of that, not just the two tabs the portal actually needs.
//
// The fix: this script runs AS THE OWNER (Execute as: Me), so it can
// read the workbook even after its sharing is locked down to fully
// private. It reads ONLY EmpMaster and EmpAcademic, and returns ONLY
// {employeeCode, name, school, class, subject} rows -- never anything
// from the PII tabs. Once this is deployed and the workbook's sharing
// is restricted, the raw workbook becomes unreachable to the public;
// only this filtered subset is.
//
// Reads are public (no ID token) -- same model as every other read in
// this app (Daily sheet, Course Mapping, the old Allocation sheet were
// all directly public before this). Nothing this endpoint returns is
// more sensitive than "so-and-so teaches Class 3 Science at LMS 6",
// which was already visible in the (also public) old Allocation Sheet.
//
// STATUS FILTERING (2026-08-29): EmpMaster has a Status column (blank or
// "Active" = still employed, anything else e.g. "Left" = departed).
// readEmployees() checks it inline (see PERF note below); readRosterRows()
// still uses readDepartedCodes_() since it's excluding EmpAcademic rows
// against EmpMaster's status, a different sheet -- so flipping one
// employee's Status in EmpMaster cascades everywhere this proxy feeds
// (Missing Uploads, Course Mapping teacher assignment, the Chapter
// Tracker's teacher lookup) without hunting down every place their name
// might still appear.
//
// PERF (2026-09-15): measured 3.5-29.5s per call under LMCSManagement's
// perf audit, for a ~12KB response covering 158 employees -- way more
// than the data size justifies. Two causes found and fixed here:
//   1. readEmployees() used to call readDepartedCodes_() (a full
//      EmpMaster read) and THEN separately re-read all of EmpMaster
//      itself -- two full reads of the same sheet in one request. Now a
//      single pass checks Status inline while building the employee
//      list. readRosterRows() still calls readDepartedCodes_() as its
//      own read, since it's cross-referencing a DIFFERENT sheet
//      (EmpAcademic) -- that one was never a duplicate read.
//   2. No caching anywhere in this file (despite a comment elsewhere in
//      the codebase claiming a "1-hour cache" here -- it didn't exist;
//      that comment was stale/aspirational). Added CacheService below,
//      keyed per action, TTL CACHE_TTL_SECONDS -- roster data changes on
//      hire/transfer/departure, not minute-to-minute, so a few minutes
//      of staleness is a non-issue. No admin-write endpoint in this file
//      to bust it on write (unlike principal-allowlist.gs) -- it's
//      read-only, so a plain TTL is enough.
//
// SETUP:
//   1. script.google.com -> New project -> paste this file
//   2. Deploy -> New deployment -> Web App
//      Execute as: Me | Who has access: Anyone
//   3. Copy the Web App URL into course-mapping-admin.html's
//      "Daily Sheet & Proxy" config (Employee Roster Proxy URL field)
//   4. ONLY THEN: go to the Employee Master sheet -> Share -> Restricted
//      (remove "Anyone with the link"). Do this AFTER step 2/3 are
//      confirmed working, not before -- verify with curl that the
//      deployed URL still returns real data once sharing is locked
//      down, since Apps Script owner-execution should be unaffected,
//      but confirm before assuming.
// ═══════════════════════════════════════════════════════════════════

const EMP_ROSTER_SHEET_ID = '1OjVMUvpLM8JkdAwjmljCtZUI1VUqGLbic36cW9dm0C0';
// 1 hour, raised from 5 min (2026-09-30, PayRoll session's perf audit) --
// these three (roster/employees/designations) are public reads with no
// write path of their own to bust on; a new hire/transfer/inactive DOES
// change them, but that already goes through staff-management-api.gs's
// bustStaffListCache_(), which now also clears these same keys (see that
// function) -- so an hour-stale cache here only matters for the rare
// direct-sheet-edit case, not the normal write flow.
const EMP_CACHE_TTL_SECONDS = 3600;

// EmployeeCode prefix -> School Code, matching the LMS Campuses convention
// used throughout the portal. Confirmed against the live sheet 2026-08-27.
// HES ("HES — Head Office", added 2026-09-23 per Uday) is a real prefix
// already used in the sheet (Head Office / admin staff, e.g.
// HES/19/07/001) -- without this entry those rows silently mapped to
// school: null everywhere this proxy is read.
const EMP_PREFIX_TO_SCHOOL = {
  KUL: 'LMS 1', KEL: 'LMS 2', DUN: 'LMS 3', NCM: 'LMS 4', SAY: 'LMS 5', JOG: 'LMS 6', HES: 'HES',
};

// Employees whose EmpSalary.Department is one of these are excluded from
// every read below (readEmployees/readRosterRows), regardless of which
// campus prefix their EmployeeCode carries -- per Uday (2026-09-23):
// senior/leadership staff (MD Academics, MD Operations, Finance Head,
// Marketing & PR Head, Admin/School/Systems Coordinator -- all tagged
// "AdminTM" in the real sheet) should never show up by name to Principals
// or in any of this proxy's consumers (Staff Portal search boxes, Course
// Mapping, Chapter Tracker, Curriculum Progress, Teacher Portal). Some of
// these people ALSO have older, stale rows still coded to an LMS1-6
// prefix (pre-HES data) -- filtering on Department, not prefix, catches
// those too.
const EMP_HIDDEN_DEPARTMENTS = ['admintm'];

/** EmployeeCode -> Department (lowercased, trimmed), from EmpSalary.
 *  Separate read from EmpMaster -- see EMP_HIDDEN_DEPARTMENTS above for
 *  why this exists. Own copy, not shared with staff-management-api.gs's
 *  equivalent (a separate file, same project as of 2026-09-23 -- but
 *  each file's helpers still aren't literally shared code). */
function readDepartmentByCode_() {
  const sheet = openWorkbook_().getSheetByName('EmpSalary');
  if (!sheet) return {};
  const rows = sheet.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('EmployeeCode');
  const deptCol = header.indexOf('Department');
  const map = {};
  if (codeCol < 0 || deptCol < 0) return map;
  for (let i = 1; i < rows.length; i++) {
    const code = String(rows[i][codeCol] || '').trim();
    if (code) map[code] = String(rows[i][deptCol] || '').trim().toLowerCase();
  }
  return map;
}

// C1..C12 -> "Class 1".."Class 12", M1..M3 -> "M-I".."M-III" -- matches
// mapDailyClass() in daily-progress.html exactly, so the client needs no
// translation step for what this endpoint returns.
function empClassLabel(code) {
  const m = String(code).match(/^C(\d+)$/);
  if (m) return 'Class ' + m[1];
  if (code === 'M1') return 'M-I';
  if (code === 'M2') return 'M-II';
  if (code === 'M3') return 'M-III';
  return code;
}

// EmpAcademic's no-space subject codes -> the spelling already used
// elsewhere in the portal (Allocation Sheet, Course Mapping). Every code
// actually observed in the sheet as of 2026-08-27 is listed; anything
// else passes through unchanged (visible as-is rather than silently
// dropped, so a newly added subject code doesn't just disappear).
const EMP_SUBJECT_LABEL = {
  SocialScience: 'Social Science',
  CognitiveActivities: 'Cognitive Activities',
  EVS: 'E.V.S.',
  GK: 'GK',
  PolSc: 'Political Science',
  BussStud: 'Business Studies',
  PEd: 'P.Ed',
};
function empSubjectLabel(code) {
  return EMP_SUBJECT_LABEL[code] || code;
}

// Merged into this ONE project 2026-09-23, per Uday -- this file,
// staff-management-api.gs, and principal-allowlist.gs now live
// together as three files in the same Apps Script project ("LMCS
// Employee Roster Proxy"), sharing one Web App deployment/exec URL,
// instead of three separate projects each needing their own redeploy.
// This is the single doGet() Apps Script requires (only one function
// of that name is allowed per project) -- it just routes to whichever
// file's actions the request asked for. Nothing about EACH action's
// own access rule changed by the routing itself: 'roster'/'employees'/
// 'designations' below are still fully public with no token check;
// staff-management-api.gs's STAFF_ACTIONS_ (nextcode/list/detail/
// addnewhire/transfer/markinactive) still go through staffDoGet_(),
// which still verifies a real Google ID token against the Principal
// Allowlist for every one of them, completely unchanged from when it
// was its own project. principal-allowlist.gs's ALLOWLIST_ACTIONS_
// (allowlist_list/allowlist_add/allowlist_edit/allowlist_delete) go
// through allowlistDoGet_() -- writes are still gated the same way
// they always were. allowlist_list is gated in doGet() below (since 26 Nov, 8a5470f4: ROSTER_GAME_KEY, or a verified token that sees only its
// own entry; tests/roster/test-roster-lock.js). The deployment is "Anyone", unlike that file's old
// domain-restricted deployment -- see that file's header for the
// trade-off Uday explicitly accepted merging it in.
const STAFF_ACTIONS_ = ['nextcode', 'list', 'detail', 'addnewhire', 'starthire', 'joinhire', 'transfer', 'markinactive', 'documentstatus', 'uploadstatus', 'verificationqueue', 'reassigncertificate', 'autoresolvequeue', 'salaryfullrecord', 'installjobrolesync', 'bumpincrement', 'docrules', 'savedocrules'];
const ALLOWLIST_ACTIONS_ = ['allowlist_list', 'allowlist_add', 'allowlist_edit', 'allowlist_delete', 'datasrc_links'];

// a supporting Principal's switch (supporting-charge.gs, auth.js actAs): these reads still answer; every other action is a write and is refused
const ROSTER_SUPPORT_READS_ = ['roster', 'employees', 'designations', 'drivecheck', 'allowlist_list', 'nextcode', 'list', 'detail', 'documentstatus', 'uploadstatus', 'verificationqueue', 'salaryfullrecord', 'docrules'];
// 26 Nov SECURITY (an unauthenticated GET returned the staff roster): the read actions are no longer public. A data read needs
// ROSTER_GAME_KEY (?key=, constant-time; server to server only, never in browser JS) or a verified Google ID token of someone on the
// Allowlist (?idToken=, what the browser pages hold). There is no default action. Open, booleans only: ?op=hrSetupStatus and ?op=ping.
// The staff-management actions and the allowlist writes keep their own token gates; allowlist_list is gated in doGet() below: the key
// sees all of it, a verified token sees only its own entry (all the sign-in screen reads).
function rosterSameKey_(want, got) {
  if (!want || typeof got !== 'string' || want.length !== got.length) return false;
  let d = 0;
  for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return d === 0;
}
function rosterKeyOk_(key) {
  const want = String(PropertiesService.getScriptProperties().getProperty('ROSTER_GAME_KEY') || '').trim();
  return want.length >= 32 && rosterSameKey_(want, String(key || '').trim());
}
/** someone the school knows: on the Allowlist, or an Employee Master sign-in (EmpPersonal.AuthEmail: teachers sign in that way) */
function rosterKnownEmail_(email) {
  if (readEntries().some(function (x) { return String(x.email || '').toLowerCase() === email; })) return true;
  const cache = CacheService.getScriptCache();
  let set = cache.get('roster_authemails');
  if (set === null) {
    const rows = SpreadsheetApp.openById(EMP_ROSTER_SHEET_ID).getSheetByName('EmpPersonal').getDataRange().getValues();
    const col = rows[0].indexOf('AuthEmail'), mails = [];
    for (let i = 1; col >= 0 && i < rows.length; i++) { const m = String(rows[i][col] || '').trim().toLowerCase(); if (m.indexOf('@') !== -1) mails.push(m); }
    set = mails.join(' ');
    try { cache.put('roster_authemails', set, 600); } catch (err) { /* too big for the cache: read again next time */ }
  }
  return (' ' + set + ' ').indexOf(' ' + email + ' ') !== -1;
}
/** a Google ID token (audience and email checked by Google) whose email the school knows: that email, else ''; remembered 5 minutes per token */
function rosterTokenEmail_(idToken) {
  if (!idToken) return '';
  try {
    const cache = CacheService.getScriptCache();
    const ck = 'rtok_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(idToken))).slice(0, 40);
    const hit = cache.get(ck);
    if (hit) return hit;
    const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return '';
    const payload = JSON.parse(res.getContentText());
    if (payload.aud !== GOOGLE_CLIENT_ID || (payload.email_verified !== 'true' && payload.email_verified !== true)) return '';
    const email = String(payload.email || '').toLowerCase();
    if (!email || !rosterKnownEmail_(email)) return '';
    cache.put(ck, email, 300);
    return email;
  } catch (err) { return ''; }
}
const rosterTokenOk_ = function (idToken) { return !!rosterTokenEmail_(idToken); };
function doGet(e) {
  const p = (e && e.parameter) || {};
  const action = String(p.action || '').toLowerCase();   // no default action: a bare GET answers nothing
  if (p.actAs && ROSTER_SUPPORT_READS_.indexOf(action) === -1) return jsonOut(SUPPORT_READ_ONLY);
  if (p.op === 'hrSetupStatus') return jsonOut(hrfSetupStatus_()); // hr-file.gs: booleans only, read-only; never runs the setup itself
  if (p.op === 'ping') return jsonOut({ success: true, ok: true }); // health: no data
  if (STAFF_ACTIONS_.indexOf(action) !== -1) return staffDoGet_(e);
  const NO = { success: false, error: 'not_authorized' }; // nothing else is said: no echo of the action
  if (action === 'allowlist_list') { // the access list: the key sees all of it; a signed-in person sees only their own entry (that is all the sign-in reads)
    if (rosterKeyOk_(p.key)) { hrfSelfSetup_(); return allowlistDoGet_(e); } // hr-file.gs: derives HR_DRIVE_LIVE_URL, installs the sweep trigger once; never throws; only after the key check
    const me = rosterTokenEmail_(p.idToken);
    return me ? jsonOut({ success: true, entries: readEntries().filter(function (x) { return String(x.email || '').toLowerCase() === me; }) }) : jsonOut(NO);
  }
  if (ALLOWLIST_ACTIONS_.indexOf(action) !== -1) return allowlistDoGet_(e); // add/edit/delete: the admin token gate inside
  if (action === 'drivecheck') { if (!rosterKeyOk_(p.key)) return jsonOut(NO); hrfSelfSetup_(); return jsonOut(captureDriveCheck_()); } // creates and bins a folder: the key only
  if (!rosterKeyOk_(p.key) && !rosterTokenOk_(p.idToken)) return jsonOut(NO);
  hrfSelfSetup_(); // only for an authorised read: an anonymous GET never reaches it
  try {
    if (action === 'roster') return jsonOut({ success: true, rows: cached_('emp_roster', readRosterRows) });
    if (action === 'employees') return jsonOut({ success: true, employees: cached_('emp_employees', readEmployees) });
    if (action === 'designations') return jsonOut({ success: true, designations: cached_('emp_designations', readDesignationSummary) });
    return jsonOut({ success: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonOut({ success: false, error: err.message });
  }
}

// Only POST in this project: document uploads from the Staff Portal's Documents matrix (too big for a GET URL).
// Sent as text/plain JSON so the browser skips the CORS preflight Apps Script can't answer.
function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (body && body.actAs !== undefined && body.actAs !== null && body.actAs !== '') return staffJsonOut_(SUPPORT_READ_ONLY); // a supporting Principal's switch: no writes here
    hrfSelfSetup_(); // hr-file.gs (see doGet)
    if (body.action === 'gameAfVideoTicket') return staffJsonOut_(gameAfVideoTicket_(body)); // af-video.gs: lms-game's classic proxy, ROSTER_GAME_KEY
    if (body.action === 'gameAfVideoPart') return staffJsonOut_(gameAfVideoPart_(body)); // af-video.gs: the browser's parts against that ticket
    if (body.action === 'gameMsgFileTicket') return staffJsonOut_(gameMsgFileTicket_(body)); // msg-file.gs: messaging files (lms-game 678), the proxy's ROSTER_GAME_KEY
    if (body.action === 'gameMsgFilePart') return staffJsonOut_(gameMsgFilePart_(body)); // msg-file.gs: the phone's parts against that ticket
    if (body.action === 'gameMsgFileView') return staffJsonOut_(gameMsgFileView_(body)); // msg-file.gs: a member opens a file (msg_file_can_view)
    if (body.action === 'gameMsgFileRead') return staffJsonOut_(gameMsgFileRead_(body)); // msg-file.gs: the read parts, membership asked on each
    if (body.action === 'gameAfVideoHealth') return staffJsonOut_(gameAfVideoHealth_(body)); // af-video.gs: read-only booleans/counts/codes (18 Nov upload fault)
    if (body.action === 'gameHrFileTicket') return staffJsonOut_(gameHrFileTicket_(body)); // hr-file.gs: a staff paper to the school's HR Drive folder (lms-game 618)
    if (body.action === 'gameHrFilePart') return staffJsonOut_(gameHrFilePart_(body)); // hr-file.gs: the browser's parts against that ticket
    if (body.action === 'gameStaffLogins') return staffJsonOut_(gameStaffLogins_(body)); // staff-logins.gs: lms-game's teacher-rollout, ROSTER_GAME_KEY
    if (body.action === 'gameStaffAliases') return staffJsonOut_(gameStaffAliases_(body)); // staff-alias.gs: employee code as an email alias, dry by default, counts only, ROSTER_GAME_KEY
    if (body.action === 'gameStaffMaster') return staffJsonOut_(gameStaffMaster_(body)); // game-staff-master.gs: lms-game's staff-master / staff-links --roster, ROSTER_GAME_KEY (read-only, allow-listed columns)
    if (body.action === 'gameStaffMasterAdd') return staffJsonOut_(gameStaffMasterAdd_(body)); // game-staff-master.gs: a game hire onto EmpMaster + EmpSalary with the game's code, Owner, ROSTER_GAME_KEY
    if (body.action === 'uploaddocument') return staffJsonOut_(sdocUpload_(body));
    if (body.action === 'transportupload') return staffJsonOut_(tupUpload_(body)); // transport-uploads.gs
    if (body.action === 'driverfilllist') return staffJsonOut_(driverFillList_(body)); // driver-fill-confirm.gs: the Fee Clerk's check
    if (body.action === 'driverfilldecide') return staffJsonOut_(driverFillDecide_(body));
    if (body.action === 'capturefile') return staffJsonOut_(captureFile_(body)); // transport-capture.gs
    if (body.action === 'gameCaptureTicket') return staffJsonOut_(gameCaptureTicket_(body)); // transport-capture.gs: lms-game's route capture (ROSTER_GAME_KEY)
    if (body.action === 'gameCapturePart') return staffJsonOut_(gameCapturePart_(body)); // the phone's frame or stop against the run's ticket
    if (body.action === 'gameCaptureRun') return staffJsonOut_(gameCaptureRun_(body)); // the run manifest
    if (body.action === 'capturefiles') return staffJsonOut_(captureFiles_(body)); // a batch of frames, one round trip
    if (body.action === 'capturerun') return staffJsonOut_(captureRun_(body));
    if (body.action === 'capturepoints') return staffJsonOut_(capturePoints_(body)); // the Coordinator backend's pull: where each frame was taken (same secret)
    if (body.action === 'captureprocessed') return staffJsonOut_(captureProcessed_(body)); // the Coordinator backend, shared secret
    if (body.action === 'capturerunview') return staffJsonOut_(captureRunView_(body)); // the route view: a run the Coordinator backend signed a ticket for
    if (body.action === 'capturediscard') return staffJsonOut_(captureDiscard_(body)); // the shelf's Discard (same secret), or a driver phone's own run
    if (body.action === 'driverlinkcreate') return staffJsonOut_(driverLinkCreate_(body)); // driver-link.gs
    if (body.action === 'driverlinkrevoke') return staffJsonOut_(driverLinkRevoke_(body));
    if (body.action === 'driverlinklist') return staffJsonOut_(driverLinkList_(body));
    if (body.action === 'driverstaff') return staffJsonOut_(driverStaff_(body)); // the Driver phones picker (driver-google.gs)
    if (body.action === 'driverme') return staffJsonOut_(driverMe_(body)); // a linked driver phone, deviceToken
    if (body.action === 'driverlinkself') return staffJsonOut_(driverLinkSelf_(body)); // a driver's own Google sign-in links the phone (driver-google.gs)
    if (body.action === 'driverroute') return staffJsonOut_(driverRoute_(body)); // the linked bus's own stops and tracks (driver-link.gs)
    if (body.action === 'driverviewbuses') return staffJsonOut_(driverViewBuses_(body)); // the Owner's or a Coordinator's bus list for the read-only view
    if (body.action === 'driverfuel') return staffJsonOut_(driverFuel_(body)); // driver-fuel.gs, deviceToken
    return staffJsonOut_({ success: false, error: 'Unknown action: ' + body.action });
  } catch (err) {
    return staffJsonOut_({ success: false, error: err.message });
  }
}

// 2026-10-08: keep-warm, same fix main.gs (pdrKeepWarm) and coordinator-pdr.gs (coordKeepWarm) already
// have. This project (roster + staff + allowlist, 190+ KB of source) goes cold when idle, and the next
// request then stalls 20-60s or comes back as an HTML error page -- and EVERY sign-in waits on its
// allowlist_list call, so a cold start here is the first thing each person experiences. Every 5 minutes
// this pings the two reads people hit first (which also keeps their CacheService entries filled).
// SETUP: run rosterInstallKeepWarmTrigger ONCE from the editor (it asks for the trigger permission);
// re-running replaces the old trigger rather than adding a second.
function rosterKeepWarm() {
  const base = ScriptApp.getService().getUrl(), key = String(PropertiesService.getScriptProperties().getProperty('ROSTER_GAME_KEY') || '');
  ['allowlist_list', 'employees'].forEach(function (action) {
    try { UrlFetchApp.fetch(base + '?action=' + action + (key ? '&key=' + encodeURIComponent(key) : ''), { muteHttpExceptions: true }); }
    catch (err) { /* best-effort: a missed ping just means one cold start later */ }
  });
}

function rosterInstallKeepWarmTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'rosterKeepWarm') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('rosterKeepWarm').timeBased().everyMinutes(5).create();
  Logger.log('Keep-warm trigger installed: rosterKeepWarm every 5 minutes');
}

// Thin CacheService wrapper -- `key` is the cache key, `compute` is the
// (no-arg) function that builds the real result on a miss. See PERF note.
function cached_(key, compute) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const result = compute();
  cache.put(key, JSON.stringify(result), EMP_CACHE_TTL_SECONDS);
  return result;
}

/** Distinct Designation values from EmpSalary, with counts -- NEVER any
 *  name, email, or other per-employee field. Built 2026-09-01 so Claude
 *  could see the real job-title taxonomy (for designing the
 *  PortalAccessTier mapping) without needing raw access to the workbook,
 *  which is intentionally Restricted -- this is a read of the same narrow
 *  shape as everything else in this file, just aggregated instead of
 *  per-row. */
function readDesignationSummary() {
  const rows = openWorkbook_().getSheetByName('EmpSalary').getDataRange().getValues();
  const header = rows[0];
  const desigCol = header.indexOf('Designation');
  const deptCol = header.indexOf('Department');
  const statusCol = header.indexOf('Status');
  const counts = {}; // "Designation|Department" -> {designation, department, count, active, inactive}
  for (let i = 1; i < rows.length; i++) {
    const designation = String(rows[i][desigCol] || '').trim();
    if (!designation) continue;
    const department = deptCol >= 0 ? String(rows[i][deptCol] || '').trim() : '';
    const status = statusCol >= 0 ? String(rows[i][statusCol] || '').trim() : '';
    const key = designation + '|' + department;
    if (!counts[key]) counts[key] = { designation, department, count: 0, active: 0, inactive: 0 };
    counts[key].count++;
    if (status.toLowerCase() === 'active' || !status) counts[key].active++;
    else counts[key].inactive++;
  }
  return Object.values(counts).sort((a, b) => b.count - a.count);
}

function openWorkbook_() {
  return SpreadsheetApp.openById(EMP_ROSTER_SHEET_ID);
}

/** EmpMaster's Status column -> {EmployeeCode: true} for everyone marked
 *  departed (anything other than blank/"Active", case-insensitively).
 *  Used by readRosterRows() below to cross-reference EmpAcademic against
 *  EmpMaster's status -- readEmployees() no longer calls this (see PERF
 *  note at the top of this file); it checks Status inline in its own
 *  single pass over EmpMaster instead. */
function readDepartedCodes_() {
  const rows = openWorkbook_().getSheetByName('EmpMaster').getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('EmployeeCode');
  const statusCol = header.indexOf('Status');
  const departed = {};
  if (statusCol < 0) return departed; // no Status column -- nothing to exclude
  for (let i = 1; i < rows.length; i++) {
    const code = String(rows[i][codeCol] || '').trim();
    if (!code) continue;
    const status = String(rows[i][statusCol] || '').trim().toLowerCase();
    if (status && status !== 'active') departed[code] = true;
  }
  return departed;
}

/** EmpMaster: EmployeeCode -> {name, school}. Never reads AuthEmail/ReportsTo
 *  or any other tab -- deliberately narrow. Excludes departed staff.
 *  Single pass over EmpMaster (Status checked inline) -- this used to call
 *  readDepartedCodes_() AND read EmpMaster again itself, two full reads of
 *  the same sheet per request; see PERF note at the top of this file. */
function readEmployees() {
  const departments = readDepartmentByCode_();
  const rows = openWorkbook_().getSheetByName('EmpMaster').getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('EmployeeCode');
  const nameCol = header.indexOf('Name');
  const statusCol = header.indexOf('Status');
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const code = String(rows[i][codeCol] || '').trim();
    if (!code) continue;
    const status = statusCol >= 0 ? String(rows[i][statusCol] || '').trim().toLowerCase() : '';
    if (status && status !== 'active') continue; // departed -- see STATUS FILTERING note above
    if (EMP_HIDDEN_DEPARTMENTS.indexOf(departments[code]) !== -1) continue; // see EMP_HIDDEN_DEPARTMENTS above
    const prefix = code.split('/')[0];
    out.push({
      employeeCode: code,
      name: String(rows[i][nameCol] || '').trim(),
      school: EMP_PREFIX_TO_SCHOOL[prefix] || null,
    });
  }
  return out;
}

/** EmpAcademic, flattened to one row per (school, class, subject, teacher) --
 *  same shape as the old Allocation Sheet's rows, so it's a drop-in
 *  replacement in the client's matching logic. Excludes departed staff'
 *  class/subject rows too, not just their name in the roster list -- a
 *  Status flip in EmpMaster is enough, no need to also clear EmpAcademic. */
function readRosterRows() {
  const departed = readDepartedCodes_();
  const departments = readDepartmentByCode_();
  const rows = openWorkbook_().getSheetByName('EmpAcademic').getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('EmployeeCode');
  const nameCol = header.indexOf('Name');
  const subjectCols = [];
  for (let i = 1; i <= 10; i++) {
    const idx = header.indexOf('Class_Subject' + i);
    if (idx >= 0) subjectCols.push(idx);
  }

  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const code = String(rows[i][codeCol] || '').trim();
    if (!code || departed[code]) continue;
    if (EMP_HIDDEN_DEPARTMENTS.indexOf(departments[code]) !== -1) continue; // see EMP_HIDDEN_DEPARTMENTS above
    const prefix = code.split('/')[0];
    const school = EMP_PREFIX_TO_SCHOOL[prefix];
    if (!school) continue; // unknown prefix -- skip rather than mis-attribute
    const name = String(rows[i][nameCol] || '').trim();

    subjectCols.forEach(function (col) {
      const val = String(rows[i][col] || '').trim();
      if (!val) return;
      const m = val.match(/^([A-Za-z]+\d+)_(.+)$/);
      if (!m) return; // shouldn't happen -- confirmed 0 malformed cells 2026-08-27
      out.push({
        employeeCode: code,
        school: school,
        class: empClassLabel(m[1]),
        subject: empSubjectLabel(m[2]),
        teacher: name,
      });
    });
  }
  return out;
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
