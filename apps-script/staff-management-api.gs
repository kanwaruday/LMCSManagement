// ═══════════════════════════════════════════════════════════════════
// LMCS Staff Management API — write-capable actions for the Employee
// Master workbook (1OjVMUvpLM8JkdAwjmljCtZUI1VUqGLbic36cW9dm0C0).
//
// LIVES IN THE SAME APPS SCRIPT PROJECT as employee-roster.gs ("LMCS
// Employee Roster Proxy") as of 2026-09-23, per Uday -- one project/one
// deployment to redeploy instead of two. That project's doGet() (in
// employee-roster.gs) is the single entry point and routes every
// STAFF_ACTIONS_ action to staffDoGet_() below. The original reason
// these were two separate projects still holds and hasn't gone away:
// employee-roster.gs's own actions ('roster'/'employees'/'designations')
// are public reads with NO token check, deliberately narrow in what they
// return; every action in THIS file writes real HR data or returns PII
// (Aadhar/PAN/bank details), so it's verified against the "LMCS
// Principal Allowlist" sheet principal-allowlist.gs backs, re-derived
// server-side from a real Google ID token -- never trusted from the
// client, regardless of which project's doGet answered the request. Only
// 'Coordinator' (their own locked campus only) or 'Owner' (any campus)
// can call the write actions; everyone else gets "Not authorized," full
// stop. Merging the deployment did not merge that trust boundary.
//
// Reads for dropdowns (existing employee names/schools) are NOT
// duplicated here -- the frontend calls the roster proxy's own
// ?action=employees for that (already excludes departed staff) --
// same URL, now, as this file's own actions.
//
// PERF (2026-09-23): the Directory tab was extremely slow to load.
// Root cause: every single action call here -- including read-only ones
// like 'list'/'detail'/'nextcode' (the last of which re-fires on every
// School/Date-of-Joining keystroke in New Hire) -- did a live external
// fetch to oauth2.googleapis.com AND a full read of the allowlist sheet
// to verify the token, PLUS listEmployees_() read two more full sheets
// (EmpMaster + EmpSalary), with NO caching anywhere -- the exact same
// problem employee-roster.gs already hit and fixed (see its own PERF
// note), just never carried over to this sibling file. Fixed the same
// way: cachedStaff_()/tokenCacheKey_() cache token verification for
// read-only actions only (STAFF_READ_ACTIONS_) -- write actions always
// verify live, so a just-revoked access can't slip a mutation through
// during the cache window -- and listEmployees_() is cached per campusId,
// busted on every write via bustStaffListCache_() so a hire/transfer/
// inactive the caller just made shows up immediately.
//
// SETUP:
//   1. Open the "LMCS Employee Roster Proxy" Apps Script project
//      (the one that already has employee-roster.gs in it)
//   2. Add this file to that SAME project (+ next to Files -> paste in)
//      -- do NOT create a separate project for it
//   3. Deploy -> Manage deployments -> pencil icon on the existing
//      deployment -> New version (deploys BOTH files together, keeps
//      the same Web App URL everything already points at)
//   4. staff/add-employee.html's STAFF_API_URL should already equal
//      EMPLOYEE_ROSTER_URL -- if you ever see them differ, that's a bug
// ═══════════════════════════════════════════════════════════════════

const STAFF_EMP_SHEET_ID = '1OjVMUvpLM8JkdAwjmljCtZUI1VUqGLbic36cW9dm0C0';
const STAFF_ALLOWLIST_SHEET_ID = '1NZu0ElismFytG395Nxjz29vAz7OfkmJtZhs70bOwT58'; // "LMCS Principal Allowlist"
const STAFF_GOOGLE_CLIENT_ID = '697999989724-mvi85iobr20g4mm8a8nrjd1rms2o8tf6.apps.googleusercontent.com';
const STAFF_CACHE_TTL_SECONDS = 300; // 5 min -- same TTL/reasoning as employee-roster.gs's EMP_CACHE_TTL_SECONDS

// Thin CacheService wrapper -- `key` is the cache key, `compute` is the
// (no-arg) function that builds the real result on a miss. Same pattern as
// employee-roster.gs's cached_() (own copy -- a separate file, same
// project as of 2026-09-23, but not literally shared code).
function cachedStaff_(key, compute) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const result = compute();
  // A refusal (null, e.g. a token not yet allowed) isn't kept: access granted a minute later works on the next reload.
  if (result !== null) cache.put(key, JSON.stringify(result), STAFF_CACHE_TTL_SECONDS);
  return result;
}

// CacheService keys cap at 250 chars; a Google ID token (JWT) easily runs
// past that, so this hashes it down to a fixed-length key. Only used to
// avoid RE-verifying the identical token repeatedly within the TTL -- the
// verification itself (below) is unchanged, still re-derived from the
// allowlist every cache miss, never trusted from the client.
function tokenCacheKey_(idToken) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, idToken || '');
  return 'tok_' + digest.map(function (b) { return ((b < 0 ? b + 256 : b)).toString(16).padStart(2, '0'); }).join('');
}

// EmployeeCode prefix per campus -- matches EMP_PREFIX_TO_SCHOOL in
// employee-roster.gs (that one maps prefix -> school; this is the reverse,
// keyed by campusId the portal already uses, e.g. 'LMS1' not 'LMS 1').
// HES added 2026-09-23 per Uday -- Head Office, a real prefix already used
// in the sheet (e.g. HES/19/07/001). Staff Portal is the only place this
// is exposed (Coordinator/Owner-only page already, see canManageStaff in
// auth.js), so no extra role check is needed to keep it Coordinator/
// Owner-only.
const STAFF_SCHOOL_PREFIX = {
  LMS1: 'KUL', LMS2: 'KEL', LMS3: 'DUN', LMS4: 'NCM', LMS5: 'SAY', LMS6: 'JOG', HES: 'HES',
};

// Employees whose EmpSalary.Department is one of these are excluded from
// the Directory and blocked from the detail view, regardless of which
// campus their EmployeeCode is coded to -- per Uday (2026-09-23): senior
// leadership (MD Academics/Operations, Finance Head, Marketing & PR Head,
// Admin/School/Systems Coordinator, all tagged "AdminTM" in the real
// sheet) shouldn't be visible here. Own copy of employee-roster.gs's
// EMP_HIDDEN_DEPARTMENTS (a separate file, same project) -- keep both in
// sync if this list ever changes.
const STAFF_HIDDEN_DEPARTMENTS = ['admintm'];

// 17 Dec (Uday: "no one, lower on the hierarchy sees a seniors data"): a Coordinator's or Owner's file (ID, bank, personal) opens
// only for the Owner or for that person themself -- whatever department they sit in. The allowlist role is the seniority (the MDs
// sit on it as Owner; HR is a Coordinator function, not a role); rows are the allowlist sheet's values (email col A, role col D).
// targetEmail is EmpPersonal.AuthEmail. Fails CLOSED: with no real address we cannot tell a senior apart, so only the Owner opens it.
// Answers "hide it?".
const STAFF_SENIOR_ROLES = ['Coordinator', 'Owner', 'FinanceHead', 'Accounts'];
function staffSeniorHidden_(caller, targetEmail, rows) {
  if ((caller.roles || []).indexOf('Owner') !== -1) return false;
  const email = String(targetEmail || '').trim().toLowerCase();
  if (email.indexOf('@') === -1) return true;
  if (email === String(caller.email || '').trim().toLowerCase()) return false;
  return rows.slice(1).some(function (r) {
    return String(r[0] || '').trim().toLowerCase() === email &&
      String(r[3] || '').split(',').some(function (x) { return STAFF_SENIOR_ROLES.indexOf(x.trim()) !== -1; });
  });
}

// Read-only actions get their token verification CACHED (below) -- these
// fire far more often than writes (nextcode alone re-fires on every
// School/Date-of-Joining keystroke in New Hire) and a few minutes of
// staleness on a read carries no real risk. Write actions always verify
// live, uncached, so a just-revoked access can never slip a mutation
// through during the cache window.
const STAFF_READ_ACTIONS_ = ['nextcode', 'list', 'detail', 'documentstatus', 'uploadstatus', 'verificationqueue', 'salaryfullrecord', 'docrules'];

// Roles that get a slice of the Staff Portal without being Coordinator/Owner -- always for their own campus:
// FeeClerk (2026-10-21): the Documents matrix; Principal (2026-10-22, per Uday): Directory + Documents,
// but not the employee detail panel (ID and bank numbers), Needs Verification or any write besides uploads.
// 'starthire' (2026-10-23, per Uday): the Principal's "Start Hiring Process" adds an Owner-approved hire to the roster.
const STAFF_LIMITED_ACTIONS_ = { FeeClerk: ['documentstatus'], Principal: ['documentstatus', 'list', 'starthire'] };
const STAFF_LIMITED_ROLES_ = Object.keys(STAFF_LIMITED_ACTIONS_);

// "HR & Hiring" in the allowlist's Functions column (2026-10-28, per Uday): the Documents matrix --
// view (documentstatus) and upload (uploaddocument, staff-documents.gs) -- for EVERY campus, whatever
// the person's own role or campus. Nothing else: no detail panel, Needs Verification or other writes.
const STAFF_HR_FUNCTION_ = 'hr & hiring';
const STAFF_HR_ACTIONS_ = ['documentstatus'];

function staffLimitedAllows_(caller, action) {
  if (caller.hrHiring && STAFF_HR_ACTIONS_.indexOf(action) !== -1) return true;
  return (caller.roles || []).some(function (r) { return (STAFF_LIMITED_ACTIONS_[r] || []).indexOf(action) !== -1; });
}

// The caller as seen by the Documents matrix and its uploads: every campus for an HR & Hiring holder.
function staffDocCaller_(caller) {
  return caller.hrHiring ? Object.assign({}, caller, { campusId: 'ALL' }) : caller;
}

// The allowlist's "Functions" column, found by header ('' or missing = []). Same reading as
// officeFunctionsOf_ (office.gs, another project): keep the two in step.
function staffFunctionsOf_(header, row) {
  const at = (header || []).map(function (h) { return String(h || '').trim().toLowerCase(); }).indexOf('functions');
  return at === -1 ? [] : String(row[at] || '').split(',').map(function (f) { return f.trim(); }).filter(Boolean);
}

// Renamed from doGet() 2026-09-23 when this file merged into the same
// Apps Script project as employee-roster.gs (see that file's doGet() --
// only one function may be named doGet per project, so it's now the
// single dispatcher and routes here for every STAFF_ACTIONS_ action).
// Everything below is otherwise unchanged from when this was its own
// project's doGet().
function staffDoGet_(e) {
  try {
    const action = (e.parameter.action || '').toLowerCase();
    const caller = STAFF_READ_ACTIONS_.indexOf(action) !== -1
      ? cachedStaff_(tokenCacheKey_(e.parameter.idToken), function () { return verifyStaffManagerToken_(e.parameter.idToken, STAFF_LIMITED_ROLES_, true); })
      : verifyStaffManagerToken_(e.parameter.idToken, STAFF_LIMITED_ROLES_, true);
    if (!caller) return staffJsonOut_({ success: false, error: 'Not authorized' });
    // Someone in only via a limited role (not also Coordinator/Owner/ALL) gets just that role's actions,
    // for their own campus(es). `=== false` so a caller cached before this field existed (always a manager then) still passes.
    if (caller.manager === false && !staffLimitedAllows_(caller, action)) return staffJsonOut_({ success: false, error: 'Not authorized' });

    const data = e.parameter.data ? JSON.parse(e.parameter.data) : {};
    if (action === 'documentstatus' || action === 'verificationqueue') refreshCertificateLinksIfStale_(); // staff-documents.gs
    let result;
    if (action === 'nextcode') result = { employeeCode: previewNextCode_(data) };
    else if (action === 'list') result = { employees: listEmployees_(caller) };
    else if (action === 'detail') result = { detail: employeeDetail_(data, caller) };
    else if (action === 'salaryfullrecord') result = salaryFullRecord_(data, caller);
    else if (action === 'installjobrolesync') result = installJobRolePayScaleSyncTriggerAction_(data, caller);
    else if (action === 'documentstatus') result = { rows: listDocumentStatus_(staffDocCaller_(caller)), rules: staffDocRules_(), allCampuses: !!caller.hrHiring };
    else if (action === 'docrules') result = sdocRulesForEditor_();
    else if (action === 'savedocrules') result = sdocSaveRules_(data, caller);
    else if (action === 'uploadstatus') result = { schools: checkNewUploads_(e.parameter.force === '1') };
    else if (action === 'verificationqueue') result = { rows: listVerificationQueue_(caller) };
    else if (action === 'reassigncertificate') result = reassignCertificate_(data, caller);
    else if (action === 'autoresolvequeue') result = autoResolveFromResponseSheets_(caller);
    else if (action === 'addnewhire') result = addNewHire_(data, caller);
    else if (action === 'starthire') result = startHire_(data, caller);
    else if (action === 'joinhire') result = joinHire_(data, caller);
    else if (action === 'transfer') result = transferEmployee_(data, caller);
    else if (action === 'markinactive') result = markInactive_(data, caller);
    else if (action === 'bumpincrement') result = bumpIncrement_(data, caller);
    else return staffJsonOut_({ success: false, error: 'Unknown action: ' + action });

    return staffJsonOut_(Object.assign({ success: true }, result));
  } catch (err) {
    return staffJsonOut_({ success: false, error: err.message });
  }
}

// ── Auth: verified Google ID token -> {email, campusId, role}, re-derived
//    from the allowlist sheet every call (never trusts client-passed
//    role/campusId). Returns null if the token doesn't verify, or the
//    email isn't on the list, or their role isn't Coordinator/Owner. ──
// extraRoles: further allowlist roles accepted for this one call (e.g. ['FeeClerk'] for the document
// upload form in staff-documents.gs). allowHrFunction: also admit an "HR & Hiring" Functions holder --
// only the Staff Portal routes and the document upload pass it, so e.g. the transport uploads never do.
function verifyStaffManagerToken_(idToken, extraRoles, allowHrFunction) {
  // TEMPORARY diagnostic logging (2026-09-24) -- every return path below
  // logs WHY, so the Execution log shows the real cause instead of just
  // "Not authorized" everywhere. Safe to leave (Stackdriver logs cost
  // nothing extra), but remove once the live issue is confirmed fixed.
  if (!idToken) { console.log('verifyStaffManagerToken_: no idToken provided'); return null; }
  try {
    const res = UrlFetchApp.fetch(
      'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken),
      { muteHttpExceptions: true }
    );
    if (res.getResponseCode() !== 200) {
      console.log('verifyStaffManagerToken_: tokeninfo HTTP ' + res.getResponseCode() + ' -- ' + res.getContentText());
      return null;
    }
    const payload = JSON.parse(res.getContentText());
    if (payload.aud !== STAFF_GOOGLE_CLIENT_ID) {
      console.log('verifyStaffManagerToken_: aud mismatch -- got ' + payload.aud + ', expected ' + STAFF_GOOGLE_CLIENT_ID);
      return null;
    }
    if (payload.email_verified !== 'true' && payload.email_verified !== true) {
      console.log('verifyStaffManagerToken_: email_verified is ' + payload.email_verified + ' for ' + payload.email);
      return null;
    }
    const email = (payload.email || '').toLowerCase();

    const rows = SpreadsheetApp.openById(STAFF_ALLOWLIST_SHEET_ID).getSheets()[0].getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][0] || '').trim().toLowerCase() !== email) continue;
      const campusId = String(rows[i][2] || '').trim().toUpperCase();
      // Multi-role aware (2026-09-19) -- same comma-split as main.gs's
      // verifyCallerToken_ (separate deployment/project, so this is its
      // own copy, not a shared function). "Coordinator,Teacher" still
      // gets Staff Portal access via the Coordinator half.
      const role = String(rows[i][3] || '').trim();
      const roles = role.split(',').map(function (r) { return r.trim(); }).filter(Boolean);
      // campusId ALL makes a manager, except a Principal's (Uday, 29 Oct, the school lock: a Principal set to ALL is not a manager
      // across schools -- no transport uploads, fuel-fill decisions or driver links -- unless they also hold Owner or Coordinator).
      // Nor a plain Fee Clerk's (30 Oct: a Fee Clerk is "only itself and below"): ALL widens their campus, never their role. A Fee Clerk who
      // also holds another role (e.g. FeeClerk,Accounts) keeps what that role had.
      const onlyFeeClerk = roles.length > 0 && roles.every(function (r) { return r === 'FeeClerk'; });
      const manager = roles.indexOf('Coordinator') !== -1 || roles.indexOf('Owner') !== -1 || (campusId === 'ALL' && roles.indexOf('Principal') === -1 && !onlyFeeClerk);
      const extra = (extraRoles || []).some(function (r) { return roles.indexOf(r) !== -1; });
      const hrHiring = staffFunctionsOf_(rows[0], rows[i]).some(function (f) { return f.toLowerCase().replace(/\s+/g, ' ') === STAFF_HR_FUNCTION_; });
      if (!manager && !extra && !(allowHrFunction && hrHiring)) {
        console.log('verifyStaffManagerToken_: ' + email + ' is on the allowlist but role="' + role + '" campusId="' + campusId + '" -- not Coordinator/Owner/ALL');
        return null;
      }
      console.log('verifyStaffManagerToken_: OK -- ' + email + ' campusId=' + campusId + ' role=' + role);
      return { email: email, campusId: campusId, role: role, roles: roles, manager: manager, hrHiring: hrHiring };
    }
    console.log('verifyStaffManagerToken_: ' + email + ' verified by Google but NOT found on the allowlist sheet');
    return null; // not on the allowlist at all
  } catch (err) {
    console.log('verifyStaffManagerToken_: threw -- ' + err.message);
    return null;
  }
}

// A Coordinator may only act on their own locked campus; Owner (campusId
// ALL) may act on any. For a single-campus action (new hire, mark
// inactive) `schools` has one entry, which must equal the caller's campus.
function assertScope_(caller, schools) {
  if (caller.campusId === 'ALL') return;
  schools.forEach(function (s) {
    if (s !== caller.campusId) throw new Error('Coordinators can only manage their own campus');
  });
}

// Transfers touch TWO campuses (old + new) -- a Coordinator locked to one
// campus can never match BOTH, so assertScope_'s all-must-match rule would
// make every cross-campus transfer impossible for them, which defeats the
// point (Uday, 2026-08-29: transfers must work for Coordinators from day
// one). Instead: a Coordinator may act if EITHER side of the transfer is
// their own campus -- releasing one of their own staff, or receiving one
// -- but not for a transfer between two campuses neither of which is
// theirs. Owner (campusId ALL) is unrestricted either way.
function assertTransferScope_(caller, oldSchool, newSchool) {
  if (caller.campusId === 'ALL') return;
  if (caller.campusId !== oldSchool && caller.campusId !== newSchool) {
    throw new Error('Coordinators can only manage transfers involving their own campus');
  }
}

function openEmpWorkbook_() {
  return SpreadsheetApp.openById(STAFF_EMP_SHEET_ID);
}

// ── EmployeeCode generation ──────────────────────────────────────────
// Next-unused sequence number for a school prefix, computed as
// MAX(existing seq for that prefix, including departed/transferred
// employees) + 1 -- a number is never reused, so an old payroll/salary
// record referencing a departed employee's code can never collide with a
// new hire's. Per Uday (2026-08-29): the YY/MM segment is normally the
// employee's real join date, EXCEPT on a transfer between LMS campuses,
// where it carries over from their original code unchanged (that's how
// movement between campuses is tracked) -- see transferEmployee_ below.
function nextSeqForPrefix_(prefix) {
  const rows = openEmpWorkbook_().getSheetByName('EmpMaster').getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('EmployeeCode');
  let maxSeq = 0;
  for (let i = 1; i < rows.length; i++) {
    const code = String(rows[i][codeCol] || '').trim();
    if (!code) continue;
    const parts = code.split('/');
    if (parts[0] !== prefix || parts.length < 4) continue;
    const seq = parseInt(parts[3], 10);
    if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
  }
  // Also counts every code already LOCKED in the Hiring Dashboard's
  // Teaching Applicants sheet for a candidate who hasn't joined yet (see
  // hirAllLockedCodes_ above) -- otherwise a different new hire at the
  // same campus could be issued a number that's reserved for someone
  // whose documents just haven't completed yet (per Uday, 2026-10-03,
  // relayed via the Hiring Dashboard session). Swallows a failure here
  // rather than blocking every new hire at this campus over an unrelated
  // sheet being briefly unreachable.
  try {
    hirAllLockedCodes_().forEach(function (code) {
      const parts = code.split('/');
      if (parts[0] !== prefix || parts.length < 4) return;
      const seq = parseInt(parts[3], 10);
      if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
    });
  } catch (err) {
    console.log('nextSeqForPrefix_: hirAllLockedCodes_ failed -- ' + err.message);
  }
  return maxSeq + 1;
}

// ── Hiring Dashboard's locked employee codes (hiring.gs's own
//    HIR_SHEET_ID/HIR_SHEET_GID -- same Teaching Applicants tab, read
//    directly here rather than via that project's doGet since both
//    files already read sheets directly by ID). Added 2026-10-03 per
//    Uday (relayed via the Hiring Dashboard session): once an Owner
//    approves a hire and every compulsory document is on file, hiring.gs
//    permanently locks an employee code into column P ("Employee Code
//    (locked)") for that candidate's row -- their documents form is
//    prefilled with it, so it's the code the person is actually known
//    by, and addNewHire_ below must use it as-is rather than minting a
//    different one. ──────────────────────────────────────────────────
const HIR_TEACHING_APPLICANTS_SHEET_ID_ = '1aSCQ3IGO-ZP_5yRjtnMpZdlauTdWj3814ATD9qwskPQ';
const HIR_TEACHING_APPLICANTS_GID_ = 1181288827; // targets the exact tab regardless of its name
const HIR_EMP_CODE_COL_ = 16; // column P, "Employee Code (locked)"
const HIR_EMPCODE_RE_ = /^([A-Z]{3})\/(\d{2})\/(\d{2})\/(\d{3,})$/;

function hirTeachingApplicantsSheet_() {
  const sheet = SpreadsheetApp.openById(HIR_TEACHING_APPLICANTS_SHEET_ID_).getSheets()
    .filter(function (s) { return s.getSheetId() === HIR_TEACHING_APPLICANTS_GID_; })[0];
  if (!sheet) throw new Error('Teaching Applicants sheet tab not found');
  return sheet;
}

// Every locked code in column P, any row -- same "a number is never
// reused" guarantee nextSeqForPrefix_ already gives EmpMaster's own
// codes, just extended to cover a hire that's locked but hasn't joined
// (appeared in EmpMaster) yet.
function hirAllLockedCodes_() {
  const sheet = hirTeachingApplicantsSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  return sheet.getRange(2, HIR_EMP_CODE_COL_, lastRow - 1, 1).getValues()
    .map(function (r) { return String(r[0] || '').trim().toUpperCase(); })
    .filter(Boolean);
}

function empMasterHasCode_(code) {
  const rows = openEmpWorkbook_().getSheetByName('EmpMaster').getDataRange().getValues();
  const codeCol = rows[0].indexOf('EmployeeCode');
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][codeCol] || '').trim().toUpperCase() === code) return true;
  }
  return false;
}

// applicantId e.g. "T-0943" -- the Teaching Applicants row is the digits
// (943). Any failed check throws rather than silently falling back to a
// freshly minted code: the candidate's documents are already filed under
// the locked one, so issuing a different number here would leave those
// documents pointing at a code nobody has.
function lockedApplicantCode_(applicantId, prefix) {
  const digits = String(applicantId).match(/\d+/);
  const row = digits ? parseInt(digits[0], 10) : NaN;
  if (!row || row < 2) throw new Error('Invalid applicantId: ' + applicantId);
  const sheet = hirTeachingApplicantsSheet_();
  const locked = String(sheet.getRange(row, HIR_EMP_CODE_COL_).getValue() || '').trim();
  if (!locked) throw new Error('No employee code is locked for applicant ' + applicantId + ' yet');
  const m = locked.toUpperCase().match(HIR_EMPCODE_RE_);
  if (!m) throw new Error('Locked code "' + locked + '" for applicant ' + applicantId + ' is not a valid employee code');
  if (m[1] !== prefix) throw new Error('Locked code ' + locked + ' for applicant ' + applicantId + ' does not match school prefix ' + prefix);
  if (empMasterHasCode_(locked)) throw new Error('Employee code ' + locked + ' is already in use in EmpMaster');
  return locked;
}

function buildEmployeeCode_(prefix, yy, mm) {
  return prefix + '/' + yy + '/' + mm + '/' + String(nextSeqForPrefix_(prefix)).padStart(3, '0');
}

// Preview-only (no write) so the frontend can show the code that WOULD be
// assigned before the user confirms.
function previewNextCode_(data) {
  const prefix = STAFF_SCHOOL_PREFIX[data.school];
  if (!prefix) throw new Error('Unknown school: ' + data.school);
  const doj = new Date(data.dateOfJoining);
  if (isNaN(doj.getTime())) throw new Error('Invalid dateOfJoining');
  const yy = String(doj.getFullYear()).slice(-2);
  const mm = String(doj.getMonth() + 1).padStart(2, '0');
  return buildEmployeeCode_(prefix, yy, mm);
}

// ── Class/Subject label <-> EmpAcademic code (reverse of empClassLabel /
//    empSubjectLabel in employee-roster.gs) ──────────────────────────
const STAFF_SUBJECT_TO_CODE = {
  'Social Science': 'SocialScience',
  'Cognitive Activities': 'CognitiveActivities',
  'E.V.S.': 'EVS',
  'GK': 'GK',
  'Political Science': 'PolSc',
  'Business Studies': 'BussStud',
  'P.Ed': 'PEd',
};
function classToCode_(label) {
  const l = String(label || '').trim();
  if (l === 'M-I') return 'M1';
  if (l === 'M-II') return 'M2';
  if (l === 'M-III') return 'M3';
  const m = l.match(/^Class\s*(\d+)$/i);
  return m ? 'C' + m[1] : l;
}
function subjectToCode_(label) {
  return STAFF_SUBJECT_TO_CODE[label] || String(label || '').replace(/[^A-Za-z0-9]/g, '');
}
function classSubjectCode_(cls, subj) {
  return classToCode_(cls) + '_' + subjectToCode_(subj);
}

// ── Row builders -- always by HEADER NAME, never a hardcoded column
//    index, so a future column reorder in EmpMaster/EmpAcademic can't
//    silently misalign a write (see fixMisalignedRows in Code.gs for
//    exactly the kind of past incident this guards against). Fields not
//    passed in `values` are left blank, e.g. AuthEmail/OldSystemID/
//    NewEmployeeCode -- the latter two are reserved for a future
//    database migration and deliberately untouched here. ──
function buildRow_(header, values) {
  const row = new Array(header.length).fill('');
  header.forEach(function (h, i) {
    if (Object.prototype.hasOwnProperty.call(values, h)) row[i] = values[h];
  });
  return row;
}

function appendAcademicRow_(ss, employeeCode, name, classSubjects) {
  if (!classSubjects || !classSubjects.length) return;
  const sheet = ss.getSheetByName('EmpAcademic');
  const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const codeCol = header.indexOf('EmployeeCode');
  const nameCol = header.indexOf('Name');
  const subjectCols = [];
  for (let i = 1; i <= 10; i++) {
    const idx = header.indexOf('Class_Subject' + i);
    if (idx >= 0) subjectCols.push(idx);
  }
  const row = new Array(header.length).fill('');
  if (codeCol >= 0) row[codeCol] = employeeCode;
  if (nameCol >= 0) row[nameCol] = name;
  classSubjects.slice(0, subjectCols.length).forEach(function (cs, i) {
    row[subjectCols[i]] = classSubjectCode_(cs.class, cs.subject);
  });
  sheet.appendRow(row);
}

// ── Directory (Staff Portal's "school-wise existing employees" view) ──
// Full EmpMaster rows, scoped like every write action here -- Coordinator
// sees only their own locked campus, Owner sees all. Deliberately separate
// from employee-roster.gs's readEmployees(): that one is an UNAUTHENTICATED
// public read, narrowed to {code, name, school} for Active staff only. This
// one is behind the same verified-token gate as every write in this file,
// so it can safely include Role/ReportsTo/DateOfJoining/Status (Inactive
// and Transferred included, not just Active) for the people actually
// allowed to manage staff.
//
// Role comes from EmpSalary.Designation, NOT EmpMaster.Role -- confirmed
// against a real export 2026-09-23: EmpMaster.Role is 100% empty across
// all 173 employees, the actual job title ("PRT", "Head Master/Principal",
// "Helper"...) only exists in EmpSalary. EmpMaster.AuthEmail is also NOT a
// real email (it's a bare row-number in the real sheet) -- the real one is
// EmpPersonal.AuthEmail, read separately in employeeDetail_ below.
// Cached per campusId (below) -- this reads two full sheets (EmpMaster +
// EmpSalary for the Designation lookup) which was the dominant cost of a
// Directory load with no caching at all. Busted on every write (see
// bustStaffListCache_) so a hire/transfer/inactive the caller JUST made
// shows up immediately rather than waiting out the TTL.
function listEmployees_(caller) {
  // A comma-list campus isn't one of the per-campus keys bustStaffListCache_ clears, so it's not cached.
  if (caller.campusId.indexOf(',') !== -1) return buildEmployeeList_(caller);
  return cachedStaff_('staff_list_' + caller.campusId, function () { return buildEmployeeList_(caller); });
}

// Every per-campusId cache key this file (and employee-roster.gs's public
// roster/employees/designations) ever writes -- shared by bustStaffListCache_
// below so one list stays the single source of truth for "which keys must
// die on a write" instead of three copies drifting apart.
const STAFF_CAMPUS_IDS_ = ['ALL', 'LMS1', 'LMS2', 'LMS3', 'LMS4', 'LMS5', 'LMS6', 'HES'];

function buildEmployeeList_(caller) {
  const rows = openEmpWorkbook_().getSheetByName('EmpMaster').getDataRange().getValues();
  const header = rows[0];
  const idx = {};
  header.forEach(function (h, i) { idx[h] = i; });
  const salaryByCode = readEmpSalaryByCode_();
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const code = String(rows[i][idx.EmployeeCode] || '').trim();
    if (!code) continue;
    const school = String(rows[i][idx.SchoolCode] || '').trim().toUpperCase();
    if (!callerCovers_(caller, school)) continue;
    const salary = salaryByCode[code] || { designation: '', department: '' };
    if (STAFF_HIDDEN_DEPARTMENTS.indexOf(salary.department) !== -1) continue; // see STAFF_HIDDEN_DEPARTMENTS above
    out.push({
      employeeCode: code,
      name: String(rows[i][idx.Name] || '').trim(),
      school: school,
      role: salary.designation,
      reportsTo: idx.ReportsTo >= 0 ? String(rows[i][idx.ReportsTo] || '').trim() : '',
      dateOfJoining: idx.DateOfJoining >= 0 ? formatStaffDate_(rows[i][idx.DateOfJoining]) : '',
      status: (idx.Status >= 0 ? String(rows[i][idx.Status] || '').trim() : '') || 'Active',
    });
  }
  return out;
}

// Broadened 2026-09-30 (PayRoll session's perf audit) -- originally only
// cleared this file's own staff_list_* keys (the Directory). Now also
// clears documentstatus/verificationqueue's per-campus keys (added below,
// same caching gap the audit flagged) and employee-roster.gs's
// emp_employees/emp_roster keys (that file raised its own TTL from 5 min
// to 1 hour, relying on THIS function to bust it promptly on a real write
// instead of just waiting out the hour). All three live in the same
// project's shared CacheService.getScriptCache(), so one removeAll() here
// clears them regardless of which file's function reads them back.
function bustStaffListCache_() {
  const prefixed = [];
  ['staff_list_', 'doc_status_', 'verify_queue_'].forEach(function (prefix) {
    STAFF_CAMPUS_IDS_.forEach(function (c) { prefixed.push(prefix + c); });
  });
  CacheService.getScriptCache().removeAll(prefixed.concat(['emp_employees', 'emp_roster']));
}

// The real, fixed set of Document Type values in the "Certificate Links"
// tab, confirmed against a live export 2026-09-24 -- the sheet has NO
// placeholder row for a document that was never uploaded (every single
// row already has a Drive Link), so "missing" can only be worked out by
// checking, per employee, which of these types have zero rows at all.
// If a 9th type is ever added in the sheet, it just won't show up as a
// column here until this list is updated -- there's no way to discover
// new types automatically without also inventing a false "missing" state
// for something that's really just a not-yet-seen category.
const STAFF_DOCUMENT_TYPES = [
  'BACHELORS CERTIFICATE',
  'CLASS 10 BOARD RESULT SHEET',
  'CLASS 12 BOARD RESULT SHEET',
  'MASTER CERTIFICATE',
  'MEDICAL CERTIFICATE',
  'POLICE VERIFICATION CHARACTER CERTIFICATE',
  'Professional Degrees (D.El.Ed, B.Ed, B.P.Ed, M.P.Ed, Technical, etc.)',
  'HIGHEST QUALIFICATION',
  'BIODATA + PROFICIENCY',
  'HIRING SLIP',
  'SERVICE CONTRACT',
  'SIGNED JOB ROLE',
  'TET DOCUMENT',
  'EXPERIENCE CERTIFICATE',
  'LAST SALARY DRAWN CERTIFICATE',
  'PAN CARD',
  'AADHAAR CARD',
  'CANCELLED CHEQUE / BANK COPY',
  'DRIVING LICENCE',
  'NTT / JBT CERTIFICATE',
];

// EmployeeCode -> { documentType: [{filename, driveLink}, ...] } -- only
// types with at least one non-blank Drive Link are present as keys (an
// employee can have more than one file under the same type -- multiple
// scans/re-uploads -- all are kept, not just the first).
function readCertificatesByCode_() {
  const sheet = openEmpWorkbook_().getSheetByName('Certificate Links');
  if (!sheet) return {};
  const rows = sheet.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('Employee Code');
  const typeCol = header.indexOf('Document Type');
  const fileCol = header.indexOf('Filename');
  const linkCol = header.indexOf('Drive Link');
  if (codeCol < 0) return {};
  const map = {};
  for (let i = 1; i < rows.length; i++) {
    const code = String(rows[i][codeCol] || '').trim();
    if (!code) continue;
    const driveLink = linkCol >= 0 ? String(rows[i][linkCol] || '').trim() : '';
    if (!driveLink) continue;
    const type = typeCol >= 0 ? String(rows[i][typeCol] || '').trim() : '';
    if (!map[code]) map[code] = {};
    if (!map[code][type]) map[code][type] = [];
    map[code][type].push({ filename: fileCol >= 0 ? String(rows[i][fileCol] || '').trim() : '', driveLink: driveLink });
  }
  return map;
}

// ── Upload check (Uday, 2026-09-24; reworked 2026-10-21) ─────────────
// Every file in each campus's "Staff Document Submission form (File responses)" folders is compared,
// by Drive file ID, with the Documents table (staff-documents.gs). Any file the table doesn't have --
// its form response was deleted, or it came from another form -- is ADDED to the table as Source
// "Drive", ID Check "No form record", so nothing uploaded is ever invisible. The banner then reports
// what still needs a person: files whose Employee ID is blank / not on the roster / missing a form
// record (all filterable in the table's ID Check column). Certificate Links itself refreshes on its
// own (refreshCertificateLinksIfStale_), so there's nothing to "re-run".
// Cached 1 hour: walking six Drive trees isn't cheap. "Check now" (force) bypasses the cache.
const CENTRAL_REPO_FOLDER_ID_ = '1ogMId6iUIA2WTnnSsEKqj5eDOxqaZeWJ';
const SCHOOL_TO_CAMPUS_DIR_ = {
  'LMS 1': 'LMS 1 - Dhalpur', 'LMS 2': 'LMS 2 - Kelheli', 'LMS 3': 'LMS 3 - Dunkhra',
  'LMS 4': 'LMS 4 - Ner Chowk', 'LMS 5': 'LMS 5 - Sayoli', 'LMS 6': 'LMS 6 - Jogindernagar',
};

function getSubfolder_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : null;
}

// Every file under `folder` (depth-guarded), as [file, top-level subfolder name].
function filesUnder_(folder, depth, top, out) {
  if (depth > 6) return out; // guard against an unexpectedly deep/looping tree
  const files = folder.getFiles();
  while (files.hasNext()) out.push([files.next(), top]);
  const subs = folder.getFolders();
  while (subs.hasNext()) { const f = subs.next(); filesUnder_(f, depth + 1, top || f.getName(), out); }
  return out;
}

const UPLOAD_STATUS_CACHE_TTL_SECONDS_ = 3600; // 1 hour: how long action=uploadstatus reuses its last Drive scan (deleted by mistake in 5f2363d)
function checkNewUploads_(forceCheck) {
  const cache = CacheService.getScriptCache();
  if (!forceCheck) {
    const hit = cache.get('upload_status');
    if (hit) return JSON.parse(hit);
  }
  const result = computeNewUploads_();
  cache.put('upload_status', JSON.stringify(result), UPLOAD_STATUS_CACHE_TTL_SECONDS_);
  return result;
}

function computeNewUploads_() {
  const C = SDOC_COL_;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const wb = SpreadsheetApp.openById(RESPONSE_WORKBOOK_ID_);
    if (!wb.getSheetByName(SDOC_TABLE_TAB_)) sdocSyncDocumentsTable_();
    const table = wb.getSheetByName(SDOC_TABLE_TAB_);
    const rows = table.getLastRow() > 1 ? table.getRange(2, 1, table.getLastRow() - 1, SDOC_TABLE_HEADER_.length).getValues() : [];
    const known = {};
    rows.forEach(function (r) { const id = extractDriveFileId_(r[C.link]); if (id) known[id] = true; });

    const root = DriveApp.getFolderById(CENTRAL_REPO_FOLDER_ID_);
    const added = [];
    const result = {};
    Object.keys(SCHOOL_TO_CAMPUS_DIR_).forEach(function (school) {
      try {
        const campusFolder = getSubfolder_(root, SCHOOL_TO_CAMPUS_DIR_[school]);
        const empFile = campusFolder && getSubfolder_(campusFolder, 'Employee File - ' + school);
        const formRoot = empFile && getSubfolder_(empFile, school + ' Staff Document Submission form (File responses)');
        if (!formRoot) { result[school] = null; return; }
        filesUnder_(formRoot, 0, '', []).forEach(function (pair) {
          const file = pair[0];
          if (known[file.getId()]) return;
          const folder = String(pair[1] || '').replace(/\s*\(\d+\)$/, '').replace(/\s*\(File responses\)$/i, '').trim();
          added.push([file.getDateCreated(), '', '', school, sdocTypeOfHeader_(folder) || folder || '(no folder)',
            'https://drive.google.com/open?id=' + file.getId(), '', 'Drive', 'No form record']);
          known[file.getId()] = true;
        });
        result[school] = {};
      } catch (err) {
        result[school] = null;
      }
    });
    if (added.length) table.getRange(table.getLastRow() + 1, 1, added.length, SDOC_TABLE_HEADER_.length).setValues(added);

    rows.concat(added).forEach(function (r) {
      const s = result[r[C.school]];
      if (!s || !r[C.check]) return;
      s[r[C.check]] = (s[r[C.check]] || 0) + 1;
    });
    return result; // {'LMS 1': {'Blank ID': n, 'Not on roster': n, 'No form record': n} | null, ...}
  } finally {
    lock.releaseLock();
  }
}

// School-wise document-compliance table (Uday, 2026-09-24): every ACTIVE
// employee the caller can see, with each of STAFF_DOCUMENT_TYPES marked
// uploaded (count + first file's link) or missing -- so gaps are visible
// at a glance instead of having to open each person's detail view one by
// one. Same campus-scoping and AdminTM exclusion as the Directory.
//
// Cached per campusId (2026-09-30, PayRoll session's perf audit) -- the
// 100KB-per-value cap that ruled out caching the ALL-campus payload
// (2026-09-24 incident, see git history) doesn't apply per-campus: even
// LMS's largest single campus is well under that. A Coordinator's own
// request (always one campus) was never the problem; only Owner's 'ALL'
// request risks the old crash, so that one specific key is deliberately
// left uncached below -- everything else gets the normal 5-min TTL, busted
// on reassigncertificate/autoresolvequeue (see bustStaffListCache_).
function listDocumentStatus_(caller) {
  if (caller.campusId === 'ALL') return buildDocumentStatus_(caller);
  // A comma-list campus (FeeClerk) isn't one of the per-campus keys bustStaffListCache_ clears, so it's not cached.
  if (caller.campusId.indexOf(',') !== -1) return buildDocumentStatus_(caller);
  return cachedStaff_('doc_status_' + caller.campusId, function () { return buildDocumentStatus_(caller); });
}

function buildDocumentStatus_(caller) {
  const rows = openEmpWorkbook_().getSheetByName('EmpMaster').getDataRange().getValues();
  const header = rows[0];
  const idx = {};
  header.forEach(function (h, i) { idx[h] = i; });
  const docRules = staffDocRules_();
  const salaryByCode = readEmpSalaryByCode_();
  const certsByCode = readCertificatesByCode_();
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const code = String(rows[i][idx.EmployeeCode] || '').trim();
    if (!code) continue;
    const school = String(rows[i][idx.SchoolCode] || '').trim().toUpperCase();
    if (!callerCovers_(caller, school)) continue;
    const status = (idx.Status >= 0 ? String(rows[i][idx.Status] || '').trim() : '') || 'Active';
    if (status !== 'Active') continue; // departed/transferred staff aren't tracked for document compliance
    const salary = salaryByCode[code] || { designation: '', department: '' };
    if (STAFF_HIDDEN_DEPARTMENTS.indexOf(salary.department) !== -1) continue;
    const docs = certsByCode[code] || {};
    const documents = {};
    STAFF_DOCUMENT_TYPES.forEach(function (t) {
      const files = docs[t];
      documents[t] = files && files.length ? { count: files.length, driveLink: files[0].driveLink } : null;
    });
    out.push({
      rule: staffDocRuleKey_(salary.designation, docRules), // which document-rules entry applies (staff-documents.gs)
      employeeCode: code,
      name: String(rows[i][idx.Name] || '').trim(),
      school: school,
      documents: documents,
    });
  }
  return out;
}

// School column in "Certificate Links" is "LMS 1" (with a space), not the
// campusId convention ("LMS1") used everywhere else -- reverse of the
// normalize-on-read done in listVerificationQueue_ below, needed when
// WRITING the School cell back in reassignCertificate_.
const STAFF_CAMPUS_SHEET_LABEL_ = {
  LMS1: 'LMS 1', LMS2: 'LMS 2', LMS3: 'LMS 3', LMS4: 'LMS 4', LMS5: 'LMS 5', LMS6: 'LMS 6', HES: 'HES',
};

// "Needs Verification" queue (Uday, 2026-09-24): every Certificate Links
// row the automated matcher (drive-index/build_employee_cert_links.py)
// couldn't confidently attribute to one person on its own -- either it
// fell back to whoever SUBMITTED the batch ("Matched (submitter-based --
// verify)" -- the "Kamlesh has +16 files" problem: one Fee Clerk uploads
// a whole campus's documents in one go, and every file whose filename
// didn't clearly name the real owner gets attributed to the submitter
// instead) or found no/multiple roster candidates ("Unmatched"/
// "Ambiguous"). Scoped to the caller's campus like everything else here.
// Rows with no Drive Link (the "Unmatched" case has none) are skipped --
// nothing to actually review without a file to open. NOT cached, same
// reasoning as listDocumentStatus_ -- this is a review workflow; a stale
// Cached per campusId as of 2026-09-30 (PayRoll session's perf audit) --
// "stale queue" risk is real but bounded by the same 5-min TTL as
// everything else here, and is busted immediately on reassigncertificate/
// autoresolvequeue (see bustStaffListCache_), so the only staleness window
// left is two people resolving the exact same item within seconds of each
// other -- already handled by reassignCertificate_'s "already reassigned
// by someone else" error on a re-match-miss. Owner's 'ALL' view stays
// uncached, same 100KB-cap reasoning as listDocumentStatus_ above.
function listVerificationQueue_(caller) {
  if (caller.campusId === 'ALL') return buildVerificationQueue_(caller);
  return cachedStaff_('verify_queue_' + caller.campusId, function () { return buildVerificationQueue_(caller); });
}

function buildVerificationQueue_(caller) {
  const sheet = openEmpWorkbook_().getSheetByName('Certificate Links');
  if (!sheet) return [];
  const rows = sheet.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('Employee Code');
  const nameCol = header.indexOf('Employee Name');
  const schoolCol = header.indexOf('School');
  const typeCol = header.indexOf('Document Type');
  const fileCol = header.indexOf('Filename');
  const linkCol = header.indexOf('Drive Link');
  const statusCol = header.indexOf('Status');
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const status = statusCol >= 0 ? String(rows[i][statusCol] || '').trim() : '';
    const needsReview = status.indexOf('submitter-based') !== -1 || status.indexOf('Ambiguous') !== -1 || status.indexOf('Unmatched') !== -1;
    if (!needsReview) continue;
    const link = linkCol >= 0 ? String(rows[i][linkCol] || '').trim() : '';
    if (!link) continue; // e.g. "Unmatched" rows have no file to review at all
    // "LMS 1" -> "LMS1", matching the campusId convention used everywhere else.
    const school = (schoolCol >= 0 ? String(rows[i][schoolCol] || '').trim() : '').replace(/\s+/g, '').toUpperCase();
    if (caller.campusId !== 'ALL' && school !== caller.campusId) continue;
    out.push({
      currentEmployeeCode: codeCol >= 0 ? String(rows[i][codeCol] || '').trim() : '',
      currentEmployeeName: nameCol >= 0 ? String(rows[i][nameCol] || '').trim() : '',
      school: school,
      documentType: typeCol >= 0 ? String(rows[i][typeCol] || '').trim() : '',
      filename: fileCol >= 0 ? String(rows[i][fileCol] || '').trim() : '',
      driveLink: link,
      status: status,
    });
  }
  return out;
}

/** data: {filename, documentType, driveLink, newEmployeeCode?, remarks?}
 *  -- matches the row to update by filename+documentType+driveLink
 *  together (not just filename+type) so a queue item built from one
 *  specific row can never accidentally overwrite a different one that
 *  happens to share a filename. At least one of newEmployeeCode/remarks
 *  is required:
 *  - newEmployeeCode given: reassigns as before (writes the new
 *    employee's code/name/school onto the row); if remarks is ALSO
 *    given, it's appended to the Status stamp.
 *  - remarks only, no newEmployeeCode: for a document that can't be
 *    attributed to anyone currently in the live roster (per Uday,
 *    2026-09-24: a departed employee's leftover file, or "NA" -- not
 *    actually a real certificate) -- the row's Employee Code/Name are
 *    left exactly as they are, only Status records the remark. Scoped
 *    by the ROW'S OWN current School in this case (there's no target
 *    employee to scope by); by the target employee's school when
 *    reassigning, same as before. Either way, Status records who
 *    resolved it and when -- distinguishes a human decision from the
 *    importer's own automated guesses. */
function reassignCertificate_(data, caller) {
  if (!data.filename || !data.documentType) {
    throw new Error('filename and documentType are required');
  }
  const remarks = data.remarks ? String(data.remarks).trim() : '';
  if (!data.newEmployeeCode && !remarks) {
    throw new Error('Pick an employee, add a remark, or both');
  }

  const ss = openEmpWorkbook_();
  let target = null, targetSchool = '';
  if (data.newEmployeeCode) {
    target = readRowByCode_(ss, 'EmpMaster', data.newEmployeeCode);
    if (!target) throw new Error('Employee not found: ' + data.newEmployeeCode);
    targetSchool = String(target.SchoolCode || '').trim().toUpperCase();
    assertScope_(caller, [targetSchool]);
  }

  const sheet = ss.getSheetByName('Certificate Links');
  if (!sheet) throw new Error('Certificate Links tab not found');
  const rows = sheet.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('Employee Code');
  const nameCol = header.indexOf('Employee Name');
  const schoolCol = header.indexOf('School');
  const typeCol = header.indexOf('Document Type');
  const fileCol = header.indexOf('Filename');
  const linkCol = header.indexOf('Drive Link');
  const statusCol = header.indexOf('Status');

  for (let i = 1; i < rows.length; i++) {
    const filename = fileCol >= 0 ? String(rows[i][fileCol] || '').trim() : '';
    const type = typeCol >= 0 ? String(rows[i][typeCol] || '').trim() : '';
    const link = linkCol >= 0 ? String(rows[i][linkCol] || '').trim() : '';
    if (filename !== data.filename || type !== data.documentType) continue;
    if (data.driveLink && link !== data.driveLink) continue;
    const rowNum = i + 1;

    if (target) {
      if (codeCol >= 0) sheet.getRange(rowNum, codeCol + 1).setValue(data.newEmployeeCode);
      if (nameCol >= 0) sheet.getRange(rowNum, nameCol + 1).setValue(target.Name || '');
      if (schoolCol >= 0) sheet.getRange(rowNum, schoolCol + 1).setValue(STAFF_CAMPUS_SHEET_LABEL_[targetSchool] || targetSchool);
      if (statusCol >= 0) {
        const stamp = 'Reassigned (verified by ' + caller.email + ', ' + formatStaffDate_(new Date()) + ')';
        sheet.getRange(rowNum, statusCol + 1).setValue(remarks ? stamp + ' -- ' + remarks : stamp);
      }
    } else {
      // Remarks-only -- no employee target to scope by, so scope against
      // the row's OWN current school instead (same normalization as
      // listVerificationQueue_/autoResolveFromResponseSheets_).
      const rowSchool = (schoolCol >= 0 ? String(rows[i][schoolCol] || '').trim() : '').replace(/\s+/g, '').toUpperCase();
      assertScope_(caller, [rowSchool]);
      if (statusCol >= 0) {
        sheet.getRange(rowNum, statusCol + 1).setValue('Resolved with remark (' + caller.email + ', ' + formatStaffDate_(new Date()) + '): ' + remarks);
      }
    }
    bustStaffListCache_();
    return { success: true };
  }
  throw new Error('Could not find that document row -- it may have already been reassigned by someone else');
}

// ── Auto-resolve from the Form Response sheets (Uday, 2026-09-24) ─────
// The 6 campus "Staff Document Submission form (Responses)" sheets each
// have an Employee Name + Employee ID column filled in SEPARATELY from
// who submitted the form (confirmed live: a row submitted by
// jai.chand@lms.org.in correctly lists NIDHI SINGH / KUL/25/06/108, not
// his own identity) -- that's a 100% reliable owner per file, which the
// importer (drive-index/build_employee_cert_links.py) doesn't use at
// all; it only parses the FILENAME, which is what caused the submitter-
// based misattribution in the first place.
//
// This cross-references by the Drive FILE ID itself (the long token in
// the URL), not by document-type label or filename -- deliberately,
// since the response sheet's own column headers ("Teachers Biodata+
// Proficiency" etc.) don't match STAFF_DOCUMENT_TYPES' category names,
// and a file's ID is unique regardless of which label either sheet uses
// for it. A row is only resolved if the response sheet's Employee ID
// also matches a REAL, current EmpMaster row -- a typo'd/stale ID in the
// response sheet is skipped rather than trusted blindly.
// One consolidated workbook (Uday, 2026-10-07) with one tab per campus,
// named "LMS 1".."LMS 6" -- read by tab NAME, never by position.
const RESPONSE_WORKBOOK_ID_ = '1PJ2acPOHopbHzzwGes8X4YPWSDBdXnd0zl46zvFCvIg';
const RESPONSE_CAMPUSES_ = ['LMS1', 'LMS2', 'LMS3', 'LMS4', 'LMS5', 'LMS6'];

// Throws if the campus tab is missing (callers already catch per campus).
function openResponseSheet_(campus) {
  const name = STAFF_CAMPUS_SHEET_LABEL_[campus];
  const sheet = SpreadsheetApp.openById(RESPONSE_WORKBOOK_ID_).getSheetByName(name);
  if (!sheet) throw new Error('Tab "' + name + '" not found in response workbook');
  return sheet;
}

// Drive file IDs are long (25+ char) alphanumeric/-/_ tokens -- matches
// them the same way regardless of URL shape (.../open?id=X or
// .../file/d/X/view), since the two sheets use different link formats.
function extractDriveFileId_(url) {
  if (!url) return null;
  const m = String(url).match(/[-\w]{25,}/);
  return m ? m[0] : null;
}

// fileId -> {employeeCode, employeeName}, built fresh from all 6
// response sheets every run (cheap -- a few thousand cells total, not a
// hot path, this is a manual one-off/occasional cleanup action).
// `diagnostics` (per-campus: opened Y/N, row count, file IDs found) is
// filled in as a side effect if the caller passes an object for it --
// lets autoResolveFromResponseSheets_ report exactly which campus, if
// any, failed to open (e.g. a wrong sheet ID) instead of just an overall
// resolved count that can't explain a partial result.
function buildFileIdOwnerMap_(diagnostics) {
  const map = {};
  RESPONSE_CAMPUSES_.forEach(function (campus) {
    const diag = { opened: false, rows: 0, fileIdsFound: 0, error: null };
    if (diagnostics) diagnostics[campus] = diag;
    let sheet;
    try {
      sheet = openResponseSheet_(campus);
      diag.opened = true;
    } catch (err) {
      diag.error = err.message;
      return;
    }
    const rows = sheet.getDataRange().getValues();
    diag.rows = Math.max(rows.length - 1, 0);
    const header = rows[0];
    const nameCol = header.indexOf('Employee Name');
    const idCol = header.indexOf('Employee ID');
    if (nameCol < 0 || idCol < 0) { diag.error = 'no Employee Name/ID column found'; return; }
    for (let i = 1; i < rows.length; i++) {
      const employeeCode = String(rows[i][idCol] || '').trim();
      if (!employeeCode) continue; // can't resolve anything from a row with no ID typed in
      const employeeName = String(rows[i][nameCol] || '').trim();
      for (let c = 0; c < rows[i].length; c++) {
        if (c === nameCol || c === idCol) continue;
        const fileId = extractDriveFileId_(rows[i][c]);
        if (fileId) { map[fileId] = { employeeCode: employeeCode, employeeName: employeeName }; diag.fileIdsFound++; }
      }
    }
  });
  return map;
}

// Walks every "needs verification" row in Certificate Links (same
// definition as listVerificationQueue_) and resolves whichever ones the
// response-sheet cross-reference can confidently answer. Write-gated
// like everything else -- Coordinator/Owner only -- but NOT scoped to
// the caller's own campus, since this is a one-shot bulk cleanup over
// the whole sheet, same as re-running the importer would be.
function autoResolveFromResponseSheets_(caller) {
  const sheetDiagnostics = {};
  const ownerMap = buildFileIdOwnerMap_(sheetDiagnostics);
  const ss = openEmpWorkbook_();
  const sheet = ss.getSheetByName('Certificate Links');
  if (!sheet) throw new Error('Certificate Links tab not found');
  const rows = sheet.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('Employee Code');
  const nameCol = header.indexOf('Employee Name');
  const schoolCol = header.indexOf('School');
  const linkCol = header.indexOf('Drive Link');
  const statusCol = header.indexOf('Status');
  let checked = 0, resolved = 0;
  // Why a checked-but-unresolved row stayed that way -- shown back to the
  // caller so "it didn't match everything" has a real answer instead of
  // just a bare number. 'noFileId': the Drive Link cell didn't parse.
  // 'noResponseRow': the file's ID never showed up in ANY response
  // sheet's cells (also where a campus that failed to open shows up).
  // 'staleEmployeeId': the response sheet's Employee ID isn't a real,
  // current EmpMaster row (typo, or someone who's left).
  const reasons = { noFileId: 0, noResponseRow: 0, staleEmployeeId: 0 };
  for (let i = 1; i < rows.length; i++) {
    const status = statusCol >= 0 ? String(rows[i][statusCol] || '').trim() : '';
    const needsReview = status.indexOf('submitter-based') !== -1 || status.indexOf('Ambiguous') !== -1 || status.indexOf('Unmatched') !== -1;
    if (!needsReview) continue;
    checked++;
    const fileId = extractDriveFileId_(linkCol >= 0 ? rows[i][linkCol] : '');
    if (!fileId) { reasons.noFileId++; continue; }
    const owner = ownerMap[fileId];
    if (!owner) { reasons.noResponseRow++; continue; }
    const target = readRowByCode_(ss, 'EmpMaster', owner.employeeCode);
    if (!target) { reasons.staleEmployeeId++; continue; } // response sheet's ID doesn't match a real, current employee -- don't guess
    const targetSchool = String(target.SchoolCode || '').trim().toUpperCase();
    const rowNum = i + 1;
    if (codeCol >= 0) sheet.getRange(rowNum, codeCol + 1).setValue(owner.employeeCode);
    if (nameCol >= 0) sheet.getRange(rowNum, nameCol + 1).setValue(target.Name || owner.employeeName);
    if (schoolCol >= 0) sheet.getRange(rowNum, schoolCol + 1).setValue(STAFF_CAMPUS_SHEET_LABEL_[targetSchool] || targetSchool);
    if (statusCol >= 0) sheet.getRange(rowNum, statusCol + 1).setValue('Resolved via response-sheet cross-reference (' + caller.email + ', ' + formatStaffDate_(new Date()) + ')');
    resolved++;
  }
  if (resolved > 0) bustStaffListCache_();
  return { checked: checked, resolved: resolved, unresolvedReasons: reasons, sheetDiagnostics: sheetDiagnostics };
}

// EmployeeCode -> {designation, department (lowercased, for the
// STAFF_HIDDEN_DEPARTMENTS check)}, one pass over EmpSalary instead of a
// separate read per field.
function readEmpSalaryByCode_() {
  const sheet = openEmpWorkbook_().getSheetByName('EmpSalary');
  if (!sheet) return {};
  const rows = sheet.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('EmployeeCode');
  const desigCol = header.indexOf('Designation');
  const deptCol = header.indexOf('Department');
  const map = {};
  if (codeCol < 0) return map;
  for (let i = 1; i < rows.length; i++) {
    const code = String(rows[i][codeCol] || '').trim();
    if (!code) continue;
    map[code] = {
      designation: desigCol >= 0 ? String(rows[i][desigCol] || '').trim() : '',
      department: deptCol >= 0 ? String(rows[i][deptCol] || '').trim().toLowerCase() : '',
    };
  }
  return map;
}

function formatStaffDate_(d) {
  if (!(d instanceof Date) || isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, 'Etc/GMT', 'yyyy-MM-dd');
}

// Every column of one sheet's row matching EmployeeCode, as {header: value} --
// generic (not a hardcoded field list) because most of these tabs' exact
// column names weren't known when this was first written (they're the PII
// tabs employee-roster.gs's file header deliberately never reads -- see
// that file's WHY note). `exclude` drops specific headers confirmed to be
// junk or redundant against a real export (2026-09-23): EmpMaster's
// AuthEmail (a bare row-number, not a real email) and OldSystemID/
// NewEmployeeCode (broken #NAME?/#VALUE! formulas, not real data);
// EmpPersonal's "Staff Master" (just Code+Name concatenated).
function readRowByCode_(ss, sheetName, code, exclude) {
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) return null;
  const rows = sheet.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('EmployeeCode');
  if (codeCol < 0) return null;
  const skip = exclude || [];
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][codeCol] || '').trim() !== code) continue;
    const obj = {};
    header.forEach(function (h, idx) {
      if (!h || skip.indexOf(h) !== -1) return;
      const v = rows[i][idx];
      obj[h] = v instanceof Date ? formatStaffDate_(v) : v;
    });
    return obj;
  }
  return null;
}

// Same idea as readRowByCode_ but an INCLUDE list instead of exclude --
// used for EmpSalary, where Basic/GradePay/Increment (actual pay figures)
// stay out of this portal by design (per Uday, 2026-09-23: those are
// reserved for the future dedicated Salary Dashboard module); only the
// non-monetary job info is surfaced here.
function readRowFieldsByCode_(ss, sheetName, code, fields) {
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) return null;
  const rows = sheet.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('EmployeeCode');
  if (codeCol < 0) return null;
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][codeCol] || '').trim() !== code) continue;
    const obj = {};
    fields.forEach(function (f) {
      const idx = header.indexOf(f);
      if (idx < 0) return;
      const v = rows[i][idx];
      obj[f] = v instanceof Date ? formatStaffDate_(v) : v;
    });
    return obj;
  }
  return null;
}

// Reverse of classToCode_/subjectToCode_ above -- decodes EmpAcademic's
// Class_SubjectN codes (e.g. "C4_Science") into a friendly label ("Class 4
// — Science") for the detail view, same decode employee-roster.gs's
// empClassLabel/empSubjectLabel already do for the read-only proxy (own
// copy here, not shared -- a separate file, same project).
function codeToClassLabel_(code) {
  const m = String(code).match(/^C(\d+)$/);
  if (m) return 'Class ' + m[1];
  if (code === 'M1') return 'M-I';
  if (code === 'M2') return 'M-II';
  if (code === 'M3') return 'M-III';
  return code;
}
const STAFF_CODE_TO_SUBJECT = {};
Object.keys(STAFF_SUBJECT_TO_CODE).forEach(function (label) { STAFF_CODE_TO_SUBJECT[STAFF_SUBJECT_TO_CODE[label]] = label; });
function codeToSubjectLabel_(code) { return STAFF_CODE_TO_SUBJECT[code] || code; }

function readClassSubjects_(ss, code) {
  const sheet = ss.getSheetByName('EmpAcademic');
  if (!sheet) return [];
  const rows = sheet.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('EmployeeCode');
  const subjectCols = [];
  for (let i = 1; i <= 10; i++) {
    const idx = header.indexOf('Class_Subject' + i);
    if (idx >= 0) subjectCols.push(idx);
  }
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][codeCol] || '').trim() !== code) continue;
    const out = [];
    subjectCols.forEach(function (col) {
      const val = String(rows[i][col] || '').trim();
      const m = val.match(/^([A-Za-z]+\d+)_(.+)$/);
      if (!m) return;
      out.push(codeToClassLabel_(m[1]) + ' — ' + codeToSubjectLabel_(m[2]));
    });
    return out;
  }
  return [];
}

// "Certificate Links" tab (2026-09-24, per Uday) -- one row per SCANNED
// DOCUMENT, not per employee (a person can have several: Aadhar, PAN,
// certificates, etc.), keyed by "Employee Code" (note the space in that
// header, unlike every other tab's "EmployeeCode"). Rows with a blank
// Drive Link are skipped -- no point listing a document that was never
// actually uploaded/linked.
function readCertificateLinks_(ss, code) {
  const sheet = ss.getSheetByName('Certificate Links');
  if (!sheet) return [];
  const rows = sheet.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('Employee Code');
  const typeCol = header.indexOf('Document Type');
  const fileCol = header.indexOf('Filename');
  const linkCol = header.indexOf('Drive Link');
  const statusCol = header.indexOf('Status');
  if (codeCol < 0) return [];
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][codeCol] || '').trim() !== code) continue;
    const driveLink = linkCol >= 0 ? String(rows[i][linkCol] || '').trim() : '';
    if (!driveLink) continue;
    out.push({
      documentType: typeCol >= 0 ? String(rows[i][typeCol] || '').trim() : '',
      filename: fileCol >= 0 ? String(rows[i][fileCol] || '').trim() : '',
      driveLink: driveLink,
      status: statusCol >= 0 ? String(rows[i][statusCol] || '').trim() : '',
    });
  }
  return out;
}

// Full per-employee record for the Directory's "view all information" panel
// -- merges EmpMaster with every other per-employee tab in the workbook
// (EmpPersonal: address/DOB/phone; EmpSalary: job info, pay figures
// excluded by design; EmpProfessional: qualifications; EmpKeyNumbers:
// Aadhar/PAN/bank details, shown in full -- per Uday, 2026-09-23, anyone
// who can already open this portal (Owner, or a Coordinator for their own
// campus) is trusted with the full numbers, same as every write action
// here) plus their decoded EmpAcademic class/subject list and Certificate
// Links (scanned document links, added 2026-09-24). Gated behind the same
// verified-token + campus-scope check as every write action in this file,
// which is WHY this can safely return the PII tabs the public
// employee-roster.gs proxy deliberately never touches.
function employeeDetail_(data, caller) {
  if (!data.employeeCode) throw new Error('employeeCode is required');
  const ss = openEmpWorkbook_();
  const master = readRowByCode_(ss, 'EmpMaster', data.employeeCode, ['AuthEmail', 'OldSystemID', 'NewEmployeeCode']);
  if (!master) throw new Error('Employee not found: ' + data.employeeCode);
  // Same "Employee not found" error as a truly-missing code -- a hidden
  // employee (see STAFF_HIDDEN_DEPARTMENTS above) should look identical to
  // one that doesn't exist, not distinguishable as "exists but blocked."
  const salaryLookup = readEmpSalaryByCode_()[data.employeeCode];
  if (salaryLookup && STAFF_HIDDEN_DEPARTMENTS.indexOf(salaryLookup.department) !== -1) {
    throw new Error('Employee not found: ' + data.employeeCode);
  }
  const school = String(master.SchoolCode || '').trim().toUpperCase();
  assertScope_(caller, [school]);
  // The real address is EmpPersonal.AuthEmail; EmpMaster's AuthEmail column holds a bare row number (see the note above listEmployees_).
  const personal = readRowByCode_(ss, 'EmpPersonal', data.employeeCode, ['Staff Master']);
  if (staffSeniorHidden_(caller, personal && personal.AuthEmail, SpreadsheetApp.openById(STAFF_ALLOWLIST_SHEET_ID).getSheets()[0].getDataRange().getValues())) {
    throw new Error('Employee not found: ' + data.employeeCode);
  }

  const detail = { EmpMaster: master };
  if (personal) detail.EmpPersonal = personal;

  const salary = readRowFieldsByCode_(ss, 'EmpSalary', data.employeeCode, ['EmployeeType', 'Designation', 'Department', 'WorkingHour']);
  if (salary) detail.EmpSalary = salary;

  const professional = readRowByCode_(ss, 'EmpProfessional', data.employeeCode);
  if (professional) detail.EmpProfessional = professional;

  const keyNumbers = readRowByCode_(ss, 'EmpKeyNumbers', data.employeeCode);
  if (keyNumbers) detail.EmpKeyNumbers = keyNumbers;

  const classSubjects = readClassSubjects_(ss, data.employeeCode);
  if (classSubjects.length) detail.classSubjects = classSubjects;

  const certificates = readCertificateLinks_(ss, data.employeeCode);
  if (certificates.length) detail.certificates = certificates;

  return detail;
}

// Full EmpSalary row INCLUDING Basic/GradePay/Increment (2026-09-28, per
// Uday) -- the Salary Dashboard's "revise an existing employee" flow
// needs their real current pay to prefill/show what they're actually on,
// which is exactly the carve-out readRowFieldsByCode_'s comment above
// flagged as reserved for this module. Same EmpMaster-lookup + scope-
// check + hidden-department pattern as employeeDetail_, but ALSO
// hard-requires Owner specifically (not just Coordinator) -- matches
// salary/index.html's own UI gate, which only shows the existing-
// employee revise flow to an Owner in the first place; a Coordinator can
// see non-monetary staff info via 'detail' but not raw pay figures here.
function salaryFullRecord_(data, caller) {
  if (!data.employeeCode) throw new Error('employeeCode is required');
  if (caller.roles.indexOf('Owner') === -1) throw new Error('Only the Owner can view an employee\'s full pay record');
  const ss = openEmpWorkbook_();
  const master = readRowByCode_(ss, 'EmpMaster', data.employeeCode, ['AuthEmail', 'OldSystemID', 'NewEmployeeCode']);
  if (!master) throw new Error('Employee not found: ' + data.employeeCode);
  const salaryLookup = readEmpSalaryByCode_()[data.employeeCode];
  if (salaryLookup && STAFF_HIDDEN_DEPARTMENTS.indexOf(salaryLookup.department) !== -1) {
    throw new Error('Employee not found: ' + data.employeeCode);
  }
  const school = String(master.SchoolCode || '').trim().toUpperCase();
  assertScope_(caller, [school]);

  const salary = readRowByCode_(ss, 'EmpSalary', data.employeeCode, []);
  if (!salary) throw new Error('No EmpSalary record for ' + data.employeeCode);
  // Subject Allocated (2026-09-28, per Uday) -- reuses employeeDetail_'s
  // existing EmpAcademic reader/decoder rather than a second copy; comes
  // back as e.g. ["Class 4 — Science", "Class 5 — Science"].
  const classSubjects = readClassSubjects_(ss, data.employeeCode);
  // DateOfJoining (2026-09-29, per Uday) -- RRF is a refundable reserve
  // fund accumulated during someone's actual first 3 years of service
  // (12%/9%/6%), not a "new hire vs existing" on/off switch -- this lets
  // salary/index.html work out which year of service applies to HER
  // right now (or none, past year 3), instead of the old blanket
  // "existing employee = no RRF at all."
  return {
    school: school, name: String(master.Name || '').trim(), salary: salary,
    classSubjects: classSubjects, dateOfJoining: master.DateOfJoining || '',
  };
}

// ── Actions ───────────────────────────────────────────────────────────

/** data: {name, dateOfJoining ('YYYY-MM-DD'), school (campusId), role,
 *  reportsTo (EmployeeCode), classSubjects: [{class,subject}, ...],
 *  applicantId?} -- applicantId (e.g. "T-0943", from the Hiring
 *  Dashboard's Joined button) means this hire already has a code LOCKED
 *  in the Teaching Applicants sheet (see lockedApplicantCode_ above);
 *  that locked code is used as-is instead of minting a fresh one, and
 *  its YY/MM segment is therefore the lock month, not dateOfJoining. No
 *  applicantId (or any other caller of this action) behaves exactly as
 *  before. */
/** data: {applicantId, school (campusId), role}. The Hiring Dashboard's "Start Hiring Process" (Principal for their own
 *  campus, or a manager). Name, joining date and the locked employee code are read from the applicant's own row --
 *  never from the caller -- so a Principal can only add a hire the Hiring Dashboard already locked a code for, and only
 *  into their own school (assertScope_ + the code's prefix check in lockedApplicantCode_). Idempotent: a code already
 *  in EmpMaster returns as-is. */
function startHire_(data, caller) {
  const digits = String(data.applicantId || '').match(/\d+/);
  const row = digits ? parseInt(digits[0], 10) : NaN;
  if (!row || row < 2) throw new Error('Invalid applicantId');
  if (!data.school) throw new Error('school is required');
  assertScope_(caller, [data.school]);
  const sheet = hirTeachingApplicantsSheet_();
  const code = String(sheet.getRange(row, HIR_EMP_CODE_COL_).getValue() || '').trim();
  if (!code) throw new Error('No employee code is locked for ' + data.applicantId + ' yet');
  if (empMasterHasCode_(code)) return { employeeCode: code, alreadyAdded: true };
  const name = String(sheet.getRange(row, 2).getValue() || '').trim();
  const dojRaw = sheet.getRange(row, 17).getValue(); // column Q, the saved Date of Joining
  const doj = dojRaw instanceof Date ? Utilities.formatDate(dojRaw, 'Asia/Kolkata', 'yyyy-MM-dd') : String(dojRaw || '').trim();
  if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(doj)) throw new Error('The applicant has no saved name or Date of Joining');
  return addNewHire_({ applicantId: data.applicantId, name: name, dateOfJoining: doj, school: data.school, role: String(data.role || '').slice(0, 120), reportsTo: '', classSubjects: [] }, caller);
}

/** data: {applicantId, code, designation}. Payroll's "Joined" (Owner, 2026-10-24): makes sure the joiner is on the
 *  Employee Master -- added through startHire_ if the Hiring Dashboard's "Start Hiring Process" was never pressed --
 *  and has an EmpSalary row with their Designation, which the Staff Directory's role and the document rules read.
 *  No pay figures: Payroll owns pay. Checks the applicant's locked code before writing anything. Idempotent. */
function joinHire_(data, caller) {
  if (caller.roles.indexOf('Owner') === -1) throw new Error('Only the Owner can record a joiner');
  const code = String(data.code || '').trim().toUpperCase();
  const designation = String(data.designation || '').trim().slice(0, 120);
  if (!HIR_EMPCODE_RE_.test(code)) throw new Error('Not a valid employee code: ' + data.code);
  const school = Object.keys(STAFF_SCHOOL_PREFIX).filter(function (k) { return STAFF_SCHOOL_PREFIX[k] === code.split('/')[0]; })[0];
  if (!school) throw new Error('Unknown school prefix in ' + code);

  let addedToMaster = false;
  if (!empMasterHasCode_(code)) {
    const digits = String(data.applicantId || '').match(/\d+/);
    const row = digits ? parseInt(digits[0], 10) : NaN;
    const locked = row >= 2 ? String(hirTeachingApplicantsSheet_().getRange(row, HIR_EMP_CODE_COL_).getValue() || '').trim().toUpperCase() : '';
    if (locked !== code) throw new Error('The Hiring Dashboard has ' + (locked || 'no code') + ' locked for ' + data.applicantId + ', not ' + code);
    startHire_({ applicantId: data.applicantId, school: school, role: designation }, caller);
    addedToMaster = true;
  }

  const ss = openEmpWorkbook_();
  const sal = ss.getSheetByName('EmpSalary');
  if (!sal) throw new Error('EmpSalary tab not found');
  const rows = sal.getDataRange().getValues();
  const h = rows[0], iCode = h.indexOf('EmployeeCode'), iDes = h.indexOf('Designation'), iDep = h.indexOf('Department');
  if (iCode < 0 || iDes < 0) throw new Error('EmpSalary is missing EmployeeCode or Designation');
  let at = -1;
  const deptCount = {};
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][iCode] || '').trim().toUpperCase() === code) at = i;
    if (iDep >= 0 && designation && String(rows[i][iDes] || '').trim().toLowerCase() === designation.toLowerCase()) {
      const dep = String(rows[i][iDep] || '').trim();
      if (dep) deptCount[dep] = (deptCount[dep] || 0) + 1;
    }
  }
  // Department = the one most people with this designation already have (e.g. PRT -> Teaching).
  const department = Object.keys(deptCount).sort(function (a, b) { return deptCount[b] - deptCount[a]; })[0] || '';
  let salaryRow = 'kept';
  if (at === -1) {
    const master = readRowByCode_(ss, 'EmpMaster', code) || {};
    sal.appendRow(buildRow_(h, { EmployeeCode: code, Name: master.Name || '', Designation: designation, Department: department }));
    salaryRow = 'added';
  } else if (!String(rows[at][iDes] || '').trim() && designation) {
    sal.getRange(at + 1, iDes + 1).setValue(designation);
    if (iDep >= 0 && !String(rows[at][iDep] || '').trim() && department) sal.getRange(at + 1, iDep + 1).setValue(department);
    salaryRow = 'designation set';
  }
  bustStaffListCache_();
  return { employeeCode: code, addedToMaster: addedToMaster, salaryRow: salaryRow };
}

function addNewHire_(data, caller) {
  if (!data.name || !data.dateOfJoining || !data.school) {
    throw new Error('name, dateOfJoining, and school are required');
  }
  assertScope_(caller, [data.school]);
  const prefix = STAFF_SCHOOL_PREFIX[data.school];
  if (!prefix) throw new Error('Unknown school: ' + data.school);

  const doj = new Date(data.dateOfJoining);
  if (isNaN(doj.getTime())) throw new Error('Invalid dateOfJoining');
  const yy = String(doj.getFullYear()).slice(-2);
  const mm = String(doj.getMonth() + 1).padStart(2, '0');
  const code = data.applicantId ? lockedApplicantCode_(data.applicantId, prefix) : buildEmployeeCode_(prefix, yy, mm);

  const ss = openEmpWorkbook_();
  const master = ss.getSheetByName('EmpMaster');
  const header = master.getRange(1, 1, 1, master.getLastColumn()).getValues()[0];
  master.appendRow(buildRow_(header, {
    DateOfJoining: doj, SchoolCode: data.school, EmployeeCode: code,
    Name: data.name, Role: data.role || '', ReportsTo: data.reportsTo || '', Status: 'Active',
  }));
  appendAcademicRow_(ss, code, data.name, data.classSubjects);

  bustStaffListCache_();
  return { employeeCode: code };
}

/** data: {oldEmployeeCode, newSchool (campusId), role, reportsTo,
 *  classSubjects: [{class,subject}, ...]}
 *  Original DateOfJoining and the YY/MM segment of the code carry over
 *  unchanged -- that's how movement between campuses is tracked, per
 *  Uday (2026-08-29). The old row is marked Transferred (excluded from
 *  the roster the same way Inactive is, via employee-roster.gs's Status
 *  filter -- no separate change needed there) and stamped with today's
 *  date in DoRel; a new row is created at the new campus with a fresh
 *  sequence number. */
function transferEmployee_(data, caller) {
  if (!data.oldEmployeeCode || !data.newSchool) {
    throw new Error('oldEmployeeCode and newSchool are required');
  }
  const ss = openEmpWorkbook_();
  const master = ss.getSheetByName('EmpMaster');
  const rows = master.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('EmployeeCode');
  const nameCol = header.indexOf('Name');
  const dojCol = header.indexOf('DateOfJoining');
  const schoolCol = header.indexOf('SchoolCode');
  const statusCol = header.indexOf('Status');
  const dorelCol = header.indexOf('DoRel');

  let oldRowNum = -1, oldName = '', oldDoj = null, oldSchool = '';
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][codeCol] || '').trim() === data.oldEmployeeCode) {
      oldRowNum = i + 1;
      oldName = rows[i][nameCol];
      oldDoj = rows[i][dojCol];
      oldSchool = String(rows[i][schoolCol] || '').trim().toUpperCase();
      break;
    }
  }
  if (oldRowNum === -1) throw new Error('Employee not found: ' + data.oldEmployeeCode);
  assertTransferScope_(caller, oldSchool, data.newSchool);

  const newPrefix = STAFF_SCHOOL_PREFIX[data.newSchool];
  if (!newPrefix) throw new Error('Unknown school: ' + data.newSchool);
  const oldParts = data.oldEmployeeCode.split('/');
  const newCode = buildEmployeeCode_(newPrefix, oldParts[1], oldParts[2]);

  if (statusCol >= 0) master.getRange(oldRowNum, statusCol + 1).setValue('Transferred');
  if (dorelCol >= 0) master.getRange(oldRowNum, dorelCol + 1).setValue(new Date());

  master.appendRow(buildRow_(header, {
    DateOfJoining: oldDoj, SchoolCode: data.newSchool, EmployeeCode: newCode,
    Name: oldName, Role: data.role || '', ReportsTo: data.reportsTo || '', Status: 'Active',
  }));
  appendAcademicRow_(ss, newCode, oldName, data.classSubjects);

  bustStaffListCache_();
  return { employeeCode: newCode };
}

/** data: {employeeCode, dateOfResignation ('YYYY-MM-DD', optional),
 *  dateOfRelieving ('YYYY-MM-DD', optional)}. Never deletes the row --
 *  preserves salary/incentive history that may still reference this
 *  EmployeeCode. */
function markInactive_(data, caller) {
  if (!data.employeeCode) throw new Error('employeeCode is required');
  const master = openEmpWorkbook_().getSheetByName('EmpMaster');
  const rows = master.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('EmployeeCode');
  const schoolCol = header.indexOf('SchoolCode');
  const statusCol = header.indexOf('Status');
  const doresCol = header.indexOf('DoRes');
  const dorelCol = header.indexOf('DoRel');

  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][codeCol] || '').trim() !== data.employeeCode) continue;
    const school = String(rows[i][schoolCol] || '').trim().toUpperCase();
    assertScope_(caller, [school]);
    const rowNum = i + 1;
    if (statusCol >= 0) master.getRange(rowNum, statusCol + 1).setValue('Inactive');
    if (doresCol >= 0 && data.dateOfResignation) {
      const d = new Date(data.dateOfResignation);
      if (!isNaN(d.getTime())) master.getRange(rowNum, doresCol + 1).setValue(d);
    }
    if (dorelCol >= 0 && data.dateOfRelieving) {
      const d = new Date(data.dateOfRelieving);
      if (!isNaN(d.getTime())) master.getRange(rowNum, dorelCol + 1).setValue(d);
    }
    bustStaffListCache_();
    return { success: true };
  }
  throw new Error('Employee not found: ' + data.employeeCode);
}

// Bumps EmpSalary.Increment by 1 for each code -- called server-to-server
// from the Payroll backend's applyincrement action (2026-10-01, per Uday),
// right after it raises Full Basic there, so the Offer Calculator's
// increment-count-driven pay derivation (salaryfullrecord / applyExisting-
// EmployeePay_) stays in sync with Payroll's own Salary Master. Owner-only,
// same bar as salaryfullrecord (this is compensation data). Best-effort per
// code -- one missing EmpSalary row doesn't fail the rest of the batch,
// since Payroll's own record is already the source of truth for actual pay
// by the time this runs; the caller (Payroll) surfaces which codes failed.
function bumpIncrement_(data, caller) {
  if (caller.roles.indexOf('Owner') === -1) throw new Error('Only the Owner can update increment counts');
  const codes = Array.isArray(data.codes) ? data.codes.map(function (c) { return String(c).trim(); }) : [];
  if (!codes.length) throw new Error('codes is required');
  const sheet = openEmpWorkbook_().getSheetByName('EmpSalary');
  if (!sheet) throw new Error('EmpSalary tab not found');
  const rows = sheet.getDataRange().getValues();
  const header = rows[0];
  const codeCol = header.indexOf('EmployeeCode');
  const incCol = header.indexOf('Increment');
  if (codeCol < 0 || incCol < 0) throw new Error('EmpSalary is missing EmployeeCode or Increment column');
  const byCode = {};
  for (let i = 1; i < rows.length; i++) byCode[String(rows[i][codeCol] || '').trim()] = i + 1;
  const updated = [], notFound = [];
  codes.forEach(function (code) {
    const rowNum = byCode[code];
    if (!rowNum) { notFound.push(code); return; }
    const cell = sheet.getRange(rowNum, incCol + 1);
    const current = Number(String(cell.getValue() || '0').replace(/[^0-9.-]/g, '')) || 0;
    cell.setValue(current + 1);
    updated.push(code);
  });
  bustStaffListCache_();
  return { updated: updated, notFound: notFound };
}

function staffJsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
