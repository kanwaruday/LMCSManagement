// ═══════════════════════════════════════════════════════════════════
// HIR — Hiring Dashboard: browse the Teaching Applicants sheet and track
// a candidate's status through an evidence-derived ladder. As of
// 2026-09-28, "Hired"/"Rejected" are no longer written here at all --
// they're DERIVED from an Owner's decision on that candidate's "Salary
// Offer Approval" request (see hirEffectiveStatus_ further down).
//
// Ported from ~/lmcs-salary-dashboard/apps-script/teaching-applicants.gs
// (built 2026-07-06, verified locally, never deployed) and refined
// 2026-09-14 by applying first-principles + Musk's 5-step algorithm to
// the whole hiring flow before porting anything over. What changed and
// why, vs. the original:
//   - DELETED its own verifyPrincipal() -- this file lives in the SAME
//     Apps Script project as main.gs/approvals.gs now, so it takes the
//     already-verified `caller` from main.gs's dispatcher like every
//     other concern here, instead of a second copy of Google
//     token-verification logic.
//   - DELETED addStaffMaster()/suggestStaffCode() -- staff-management-
//     api.gs's addNewHire_ already does this correctly against the
//     LIVE EmpMaster schema (by header name, handles EmpAcademic too,
//     campus-scope-checked). Duplicating a second, older hire-writer
//     against the same sheet risked two different column layouts
//     fighting over one row shape. The frontend calls that existing,
//     already-deployed API directly instead.
//   - DELETED the read-time gate on browsing applicants -- browsing is
//     just reading; nothing is committed until a status write. The
//     real control point is the WRITE that sets status to 'Hired',
//     which is the one place this file actually checks Approvals (see
//     hirApprovalsOk_) instead of gating every list call.
//   - DELETED the idea of a separate "Hiring Cases" tracking sheet --
//     status/notes/interview-at already live as trailing columns on
//     the Teaching Applicants sheet itself, matching how that sheet
//     already works; a second sheet would just be the same fact
//     tracked twice.
//   - KEPT (already good, no reason to touch): dedupe-by-phone,
//     warn-don't-block interview-report and document cross-checks by
//     phone/name, keyword-based document-column matching (already
//     handles the duplicated document-question columns headers-first).
//
// SETUP: no new deployment -- this file joins the existing "LMCS
// Principal's Daily Reporting Backend" Apps Script project (paste
// alongside main.gs/approvals.gs/etc.), and main.gs's doGet/doPost
// already route to it. Nothing to configure beyond that.
// ═══════════════════════════════════════════════════════════════════

// 2026-09-25: Uday merged the standalone "Interview Report Form
// (Responses)" spreadsheet into this one as a second tab ("Interview
// Reports"), so HIR_IR_SHEET_ID now equals HIR_SHEET_ID -- same file,
// two tabs, each still owned by its own live Google Form. The merge
// ALSO changed the Teaching Applicants tab's own gid (800656734 ->
// 1181288827) as a side effect -- gids aren't guaranteed stable across
// a spreadsheet-merge operation the way they are across a plain rename,
// so if this ever needs re-pointing again, re-check the gid in the
// tab's own URL rather than assuming it held.
const HIR_SHEET_ID = '1aSCQ3IGO-ZP_5yRjtnMpZdlauTdWj3814ATD9qwskPQ'; // "Teaching Applicants"
const HIR_SHEET_GID = 1181288827; // targets the exact tab regardless of its name

// Columns in the response sheet (1-indexed) -- STATUS/NOTES/INTERVIEW_AT
// reuse the form's own trailing Remarks/"Column 1" columns plus one
// appended-for-this-purpose column, same as the code this was ported
// from -- never touching the columns the live Google Form owns.
// Column 14 (MD_INTERVIEW_AT) added 2026-09-25 -- brand new, appended
// past the form's own columns same as INTERVIEW_AT (13) already was.
// Column 15 (SALARY_OFFER_AT) added same day, same convention -- written
// by the new Salary Dashboard module (salary.gs's caller, via
// updatehiringstatus's body.salaryOfferAt) once an offer is computed and
// recorded there, giving 'Salary Offer' the evidence source it never had
// (see hirDerivedLadderStage_ below). If the live sheet doesn't have a
// column N/O yet, Apps Script's getRange/setValue on it auto-extends the
// sheet's grid on first write -- no manual "add a column" step needed,
// though header labels there ("MD Academics Interview At", "Salary
// Offer At") are worth adding by hand for anyone reading the raw sheet.
const HIR_COL = {
  TIMESTAMP: 1, NAME: 2, PHONE: 3, AGE: 4, SUBJECTS: 5, BRANCHES: 6,
  QUALIFICATION: 7, BED: 8, GENDER: 9, CV: 10, STATUS: 11, NOTES: 12, INTERVIEW_AT: 13,
  MD_INTERVIEW_AT: 14, SALARY_OFFER_AT: 15,
  // 2026-10-03, per Uday: the permanent employee code, written once a
  // candidate at 'Hiring Approved' has every compulsory document on file
  // (see hirAssignEmployeeCodes_). Column P, appended past the form's own
  // columns like 13-15 before it.
  EMP_CODE: 16,
  // 2026-10-03, per Uday: the Principal enters the Date of Joining (text
  // 'yyyy-MM-dd') at 'Hiring Approved', BEFORE the Document Submission Form
  // -- the employee code's YY/MM comes from it. Column Q.
  DOJ: 17,
  // Salary Dashboard's computed breakdown (JSON), for the Appointment Letter shown on Hired. Column R.
  OFFER_BREAKDOWN: 18,
  // 2026-10-22, per Uday (Principal's day): rejection reason, revival, origin and progress marks. Columns S-Y.
  REJECT_REASON: 19, REVIVED_AT: 20, HISTORY: 21, SOURCE: 22, ADDED_BY: 23, STAGE_MARKS: 24, DEMO_AT: 25,
  // Hiring v2: the Principal's shortlist call (Z, AA).
  SHORTLISTED_AT: 26, SHORTLISTED_BY: 27,
  // 2026-10-23, per Uday: when the Principal pressed "Start Hiring Process" (the hire was added to the Employee Master).
  HIRING_STARTED_AT: 28,
};

// 2026-10-22, per Uday: 'Interview & Demo Done' split in two -- the paper report became two portal
// forms (Interview Report, Demo Report). The rest of the ladder is unchanged since 2026-09-28: Salary
// Offer before the MD Academics interview, 'Hiring Approved' once an Owner approves the Salary Offer
// Approval, 'Hired' a real Principal click behind the document gate. 'Rejected' is an exit, not a rung
// (hirLadderIndex_ gives -1 for it and for blank / legacy values).
const HIR_STATUSES = ['Shortlisted', 'Interview Scheduled', 'Interview Done', 'Demo Done', 'Salary Offer', 'MD Academics Interview Scheduled', 'Hiring Approved', 'Hired', 'Rejected'];
const HIR_LADDER = HIR_STATUSES.slice(0, -1);
function hirLadderIndex_(status) { return HIR_LADDER.indexOf(status); }

// Rejection reasons (2026-10-22, Uday's three + the rest). group drives the Rejected pool: 'notnow' =
// the candidate's choice, the first people to call when a role opens; 'notsuitable' = the school's call.
const HIR_REJECT_REASONS = [
  { label: "Doesn't want to join right now", group: 'notnow' },
  { label: 'Working at another school / serving notice', group: 'notnow' },
  { label: 'Salary expectation too high', group: 'notnow' },
  { label: 'Location / commute / relocation', group: 'notnow' },
  { label: 'Not reachable / stopped responding', group: 'notnow' },
  { label: 'Took another offer / withdrew', group: 'notnow' },
  { label: 'Personal or family reasons', group: 'notnow' },
  { label: 'Poor communication skills', group: 'notsuitable' },
  { label: 'Weak subject knowledge', group: 'notsuitable' },
  { label: 'Weak demo / classroom handling', group: 'notsuitable' },
  { label: "Doesn't meet the qualification norm", group: 'notsuitable' },
  { label: 'Attitude / conduct at interview', group: 'notsuitable' },
  { label: 'Reference / background concern', group: 'notsuitable' },
  { label: 'Position filled or closed', group: 'filled' },
  { label: 'Other', group: 'other' },
  // Walk-through extra (c), 2 Nov: set only by hiringdupsettle ("same person"), never offered in the reject list.
  { label: 'Duplicate entry', group: 'duplicate' },
];

// The campuses a caller may browse: null = every campus (campusId ALL); otherwise the union of the
// districts of each campus in their cell -- a Fee Clerk's cell can be a comma list ("LMS1,LMS4").
function hirCallerCampuses_(caller) {
  const ids = String(caller.campusId || '').split(',').map(function (c) { return c.trim().toUpperCase(); }).filter(Boolean);
  if (ids.indexOf('ALL') !== -1) return null;
  const out = [];
  ids.forEach(function (c) { hirDistrictCampuses_(c).forEach(function (d) { if (out.indexOf(d) === -1) out.push(d); }); });
  return out;
}

function hirMs_(v) {
  if (!v) return 0;
  const t = (v instanceof Date ? v : new Date(v)).getTime();
  return isNaN(t) ? 0 : t;
}
function hirJson_(v, fallback) {
  try { const o = JSON.parse(String(v || '')); return o && typeof o === 'object' ? o : fallback; } catch (e) { return fallback; }
}

// phone -> [{atMs, pdf, remarks, position}] for every Interview Report Google Form row (the old combined
// report: bio-data + interview + demo in one scanned PDF, so it counts as both interview and demo).
function hirIrIndex_(irValues) {
  const idx = {};
  const head = (irValues[0] || []).map(function (h) { return String(h).toLowerCase(); });
  const posCol = head.findIndex(function (h) { return h.indexOf('position interviewed') !== -1; });
  for (let i = 1; i < irValues.length; i++) {
    const r = irValues[i];
    const phone = hirNormalizePhone_(r[HIR_IR_COL.PHONE]);
    if (!phone) continue;
    (idx[phone] = idx[phone] || []).push({ atMs: hirMs_(r[0]), pdf: String(r[HIR_IR_COL.PDF] || '').trim(),
      remarks: String(r[HIR_IR_COL.REMARKS] || '').trim(), position: posCol === -1 ? '' : String(r[posCol] || '').trim() });
  }
  return idx;
}
function hirByPhone_(reports) {
  const idx = {};
  (reports || []).forEach(function (rep) { const p = hirNormalizePhone_(rep.phone); if (p) (idx[p] = idx[p] || []).push(rep); });
  return idx;
}

// What has happened for one person since their last revival (revivedAtMs; 0 = never revived).
// src = {ir, interviews, demos} phone-keyed indexes. A Principal's mark ("interview done, report later")
// counts as the rung; reportPending says a mark is still waiting for its report.
function hirEvidence_(phone, revivedAtMs, src, marks) {
  const after = function (list, atKey) { return (list || []).filter(function (x) { return (x[atKey] || 0) >= revivedAtMs; }); };
  const ir = after(src.ir[phone], 'atMs');
  const interviews = after(src.interviews[phone], 'submittedAtMs');
  const demos = after(src.demos[phone], 'submittedAtMs');
  const mark = function (k) { return marks && marks[k] && hirMs_(marks[k].at) >= revivedAtMs ? marks[k] : null; };
  const demoReport = demos.some(function (d) { return d.recommendation === 'proceed'; });
  const hasInterview = ir.length > 0 || interviews.length > 0 || !!mark('interview');
  const hasDemo = ir.length > 0 || demoReport || !!mark('demo');
  let reportPending = '';
  if (mark('interview') && !ir.length && !interviews.length) reportPending = 'interview';
  else if (mark('demo') && !ir.length && !demoReport) reportPending = 'demo';
  return { interview: hasInterview, demo: hasDemo, reportPending: reportPending, ir: ir,
    interviewReports: src.interviews[phone] || [], demoReports: src.demos[phone] || [] };
}

// The status everything SHOWS. Stored 'Hired'/'Rejected' win (a Principal's call). An Owner declining
// the Salary Offer Approval after the MD interview derives 'Rejected'; approving it unlocks 'Hiring
// Approved'. a = {storedStatus, interviewAt, evidence, salaryOfferAt, mdInterviewAt, decision}.
function hirDerive_(a) {
  if (a.storedStatus === 'Hired' || a.storedStatus === 'Rejected') return a.storedStatus;
  const ev = a.evidence;
  const legacyDemo = a.storedStatus === 'Interview & Demo Done';
  if (a.mdInterviewAt && a.decision === APR_STATUS.REJECTED) return 'Rejected';
  if (!a.interviewAt && !ev.interview && !legacyDemo) return a.shortlistedAt ? 'Shortlisted' : '';
  if (!ev.interview && !legacyDemo) return 'Interview Scheduled';
  if (!ev.demo && !legacyDemo) return 'Interview Done';
  if (!a.salaryOfferAt) return 'Demo Done';
  if (!a.mdInterviewAt) return 'Salary Offer';
  return a.decision === APR_STATUS.APPROVED ? 'Hiring Approved' : 'MD Academics Interview Scheduled';
}

// One sheet row -> applicant with its derived status, no visibility/matching. i = 0-based index into
// values (sheet row i+1). ctx: {ir, interviews, demos} indexes + decisions {applicantId: {status, decidedAtMs}}.
function hirRowApplicant_(r, i, ctx) {
  const phone = hirNormalizePhone_(r[HIR_COL.PHONE - 1]);
  const applicantId = hirApplicantId_(i + 1);
  const revivedAtMs = hirMs_(r[HIR_COL.REVIVED_AT - 1]);
  const marks = hirJson_(r[HIR_COL.STAGE_MARKS - 1], {});
  const evidence = hirEvidence_(phone, revivedAtMs, ctx, marks);
  const dec = ctx.decisions[applicantId];
  const decision = dec && dec.decidedAtMs >= revivedAtMs ? dec.status : '';
  const history = hirJson_(r[HIR_COL.HISTORY - 1], []);
  const a = {
    row: i + 1, applicantId: applicantId, phoneNorm: phone,
    timestamp: hirSafeISO_(r[HIR_COL.TIMESTAMP - 1]),
    name: String(r[HIR_COL.NAME - 1] || '').trim(),
    phone: String(r[HIR_COL.PHONE - 1] || '').trim(),
    age: String(r[HIR_COL.AGE - 1] || '').trim(),
    subjects: String(r[HIR_COL.SUBJECTS - 1] || '').trim(),
    branches: String(r[HIR_COL.BRANCHES - 1] || '').trim(),
    qualification: String(r[HIR_COL.QUALIFICATION - 1] || '').trim(),
    bed: String(r[HIR_COL.BED - 1] || '').trim(),
    gender: String(r[HIR_COL.GENDER - 1] || '').trim(),
    cv: String(r[HIR_COL.CV - 1] || '').trim(),
    storedStatus: String(r[HIR_COL.STATUS - 1] || '').trim(),
    notes: String(r[HIR_COL.NOTES - 1] || '').trim(),
    interviewAt: hirSafeISO_(r[HIR_COL.INTERVIEW_AT - 1]),
    mdInterviewAt: hirSafeISO_(r[HIR_COL.MD_INTERVIEW_AT - 1]),
    salaryOfferAt: hirSafeISO_(r[HIR_COL.SALARY_OFFER_AT - 1]),
    employeeCode: String(r[HIR_COL.EMP_CODE - 1] || '').trim(),
    dateOfJoining: hirDojStr_(r[HIR_COL.DOJ - 1]),
    hiringStartedAt: hirSafeISO_(r[HIR_COL.HIRING_STARTED_AT - 1]),
    offerBreakdown: hirParseJson_(r[HIR_COL.OFFER_BREAKDOWN - 1]),
    rejectReason: String(r[HIR_COL.REJECT_REASON - 1] || '').trim(),
    revivedAt: hirSafeISO_(r[HIR_COL.REVIVED_AT - 1]),
    history: Array.isArray(history) ? history : [],
    source: String(r[HIR_COL.SOURCE - 1] || '').trim(),
    addedBy: String(r[HIR_COL.ADDED_BY - 1] || '').trim(),
    stageMarks: marks,
    demoAt: hirSafeISO_(r[HIR_COL.DEMO_AT - 1]),
    shortlistedAt: hirSafeISO_(r[HIR_COL.SHORTLISTED_AT - 1]),
    shortlistedBy: String(r[HIR_COL.SHORTLISTED_BY - 1] || '').trim(),
    decision: decision,
    reportPending: evidence.reportPending,
    interviewReports: evidence.interviewReports, demoReports: evidence.demoReports,
    interviewReportPdf: (evidence.ir.length ? evidence.ir[evidence.ir.length - 1].pdf : '') ||
      ((ctx.ir[phone] || []).slice(-1)[0] || {}).pdf || '',
    // This round only (evidence is cut at the last revival): an older round's report must not name today's position.
    reportedPosition: ((evidence.interviewReports.filter(function (x) { return (x.submittedAtMs || 0) >= revivedAtMs; }).slice(-1)[0] || {}).position) || ((evidence.ir.slice(-1)[0] || {}).position) || '',
  };
  a.employeeCodePermanent = !!a.employeeCode;
  a.round = a.history.length + 1;
  a.status = hirDerive_({ storedStatus: a.storedStatus, interviewAt: a.interviewAt, evidence: evidence,
    salaryOfferAt: a.salaryOfferAt, mdInterviewAt: a.mdInterviewAt, decision: decision, shortlistedAt: a.shortlistedAt });
  if (a.status === 'Rejected' && !a.rejectReason && decision === APR_STATUS.REJECTED) a.rejectReason = 'Salary offer not approved';
  // Anything that shows we've dealt with this person (Rejected alone doesn't: it can sit on rows nobody touched).
  a.inPipeline = !!(a.interviewAt || evidence.interview || a.demoAt || a.shortlistedAt || a.source || a.storedStatus === 'Hired' || hirLadderIndex_(a.status) >= 0);
  return a;
}
// For de-dupe: how far along a row is (Rejected sits just above an untouched row).
function hirProgressRank_(a) { return a.status === 'Rejected' ? 0 : hirLadderIndex_(a.status) + 1; }

// Which of two rows for one person (same phone) to show. Evidence is shared by phone, so a decision a
// Principal STORED on one row must win over a duplicate that merely shares the reports: Hired first,
// then a stored Rejected -- unless the other row was revived after it. Otherwise furthest along, and
// the later row (a) on a tie. `a` is always the later sheet row.
function hirPreferRow_(a, prev) {
  const hired = function (x) { return x.storedStatus === 'Hired'; };
  if (hired(a) !== hired(prev)) return hired(a) ? a : prev;
  const rej = function (x) { return x.storedStatus === 'Rejected'; };
  if (rej(a) !== rej(prev)) {
    const r = rej(a) ? a : prev, other = r === a ? prev : a;
    return hirMs_(other.revivedAt) > hirMs_(r.revivedAt) ? other : r;
  }
  return hirProgressRank_(a) >= hirProgressRank_(prev) ? a : prev;
}

// The candidate list a caller sees -- pure, so the rules are testable with plain arrays.
// ctx: {requisitions, visibleCampuses (null = all), irRows, portalInterviews, portalDemos, decisions, nowMs}.
// 1. every row -> applicant (status from evidence since its last revival);
// 2. one per phone: the row furthest along wins, the latest row breaks a tie, a missing CV is borrowed;
// 3. visible if in the caller's district AND (matches an approved requisition, OR is in progress, OR was
//    added in the portal). A requisition the Principal named on a report wins over subject matching.
function hirBuildApplicants_(values, ctx) {
  const src = { ir: hirIrIndex_(ctx.irRows || [[]]), interviews: hirByPhone_(ctx.portalInterviews), demos: hirByPhone_(ctx.portalDemos), decisions: ctx.decisions || {} };
  const byPhone = {}, order = [];
  for (let i = 1; i < values.length; i++) {
    if (!values[i][HIR_COL.NAME - 1]) continue;
    const a = hirRowApplicant_(values[i], i, src);
    const key = a.phoneNorm || ('row' + a.row);
    const prev = byPhone[key];
    if (!prev) { byPhone[key] = a; order.push(key); continue; }
    const keep = hirPreferRow_(a, prev);
    const other = keep === a ? prev : a;
    // a missing detail is borrowed from the person's other row (walk-through extra (b), 2 Nov: "pull from the application data")
    HIR_DETAIL_KEYS.forEach(function (k) { if (!keep[k] && other[k]) keep[k] = other[k]; });
    byPhone[key] = keep;
  }
  const reqs = ctx.requisitions || {};
  const vis = ctx.visibleCampuses;
  const out = [];
  order.forEach(function (k) {
    const a = byPhone[k];
    const tags = (a.branches.match(/LMS-\d/g) || []).map(function (t) { return 'LMS' + t.slice(4); });
    if (vis && !tags.some(function (c) { return vis.indexOf(c) !== -1; })) return;
    const relevant = [];
    Object.keys(reqs).forEach(function (c) {
      if (vis && vis.indexOf(c) === -1) return;
      reqs[c].forEach(function (req) {
        const named = a.reportedPosition && HIR_POSITION_NONE.indexOf(a.reportedPosition) === -1 && hirPositionLabel_(c, req) === a.reportedPosition;
        if (named || (tags.indexOf(c) !== -1 && hirSubjectsMatch_(req.matchSubjects, a.subjects))) relevant.push(Object.assign({ campusId: c }, req));
      });
    });
    if (!relevant.length && !a.inPipeline) return;
    a.matchedRoleKeys = relevant.map(function (req) { return hirRoleKey_(req.campusId, req.roleLevel, req.subjects); });
    a.noOpenRole = !relevant.length;
    const home = tags.filter(function (c) { return !vis || vis.indexOf(c) !== -1; })[0];
    a.campusId = home || '';
    a.role = relevant.length ? { roleLevel: relevant[0].roleLevel, subjects: relevant[0].subjects } : null;
    a.positionLabel = relevant.length ? hirPositionLabel_(relevant[0].campusId, relevant[0]) : '';
    const scored = relevant.length ? hirScoreApplicant_(a, relevant) : null;
    a.matchScore = scored ? scored.total : null;
    a.matchRemarks = scored ? scored.remarks : [];
    out.push(a);
  });
  return out;
}

// "Interview Reports" tab -- filled in independently by whoever conducts
// the interview. Read-only here, to warn (not block) if a report can't
// be found once an applicant is marked Interviewed. Same spreadsheet as
// HIR_SHEET_ID now (see comment above); HIR_IR_SHEET_GID targets its
// specific tab the same way HIR_SHEET_GID does for Teaching Applicants
// -- getSheets()[0] (first tab by index) would silently grab the WRONG
// tab now that this is no longer that tab's own dedicated file.
const HIR_IR_SHEET_ID = HIR_SHEET_ID;
const HIR_IR_SHEET_GID = 1241435504;
const HIR_IR_COL = { NAME: 1, PHONE: 2, BRANCH: 3, SUBJECT: 4, REMARKS: 5, PDF: 6 }; // 0-indexed

// "Applicant Live Status" tab -- 2026-09-25, per Uday: an ungated,
// management-wide view (every applicant, not just those matching an
// approved role for the caller's own district) for tracking the whole
// pipeline outside the per-Principal dashboard. Same spreadsheet as
// HIR_SHEET_ID; script-maintained (hiringRefreshTracker_ rewrites it
// wholesale on demand), never hand-edited -- it's a derived view, not a
// source of truth.
const HIR_TRACKER_SHEET_GID = 1351967428;
const HIR_TRACKER_HEADERS = [
  'Applicant ID', 'Name', 'Phone', 'Age', 'Subjects Applied', 'Branches Applied',
  'Status', 'Best Matching Role', 'Match Score', 'Requisition Approved?',
  'Salary Offer Approved?', 'Interview Report Link', 'CV Link', 'Applied On', 'Last Refreshed',
];

// Per-campus Google-Form response sheets (the old document intake). No longer read by the Hired gate (2026-10-25: documents
// come from the Staff Portal's Documents table); kept for the mapping audit (hiring-audit.gs section 5).
const HIR_DOC_SHEET_IDS = {
  LMS1: '1PJ2acPOHopbHzzwGes8X4YPWSDBdXnd0zl46zvFCvIg',
  LMS2: '10xxFM1li1-6xzWEBEEPkZIF4MJcilddoVJkEfVbkScM',
  LMS3: '1qdQnXrWWTrgnCt82MSk_fN6Fqaox-EoenuF_XToypAc',
  LMS4: '1x8eFlnFcEKaCwF9HMRan_EQwTgSPq9xHubZ7n5vyR8k',
  LMS5: '1-bhS4eu4OHFhRzllsALtWLRWiGFt-KutbNke3nNlCk8',
  LMS6: '1-3_3BT7zHVJXy7UqxwZuZmpzUJp4uaibHNaA7onI0jU',
};

// 2026-10-01, per Uday (PayRoll session's speed audit): hirSheet_,
// hirIrSheet_, and hirTrackerSheet_ all open HIR_SHEET_ID (the same
// workbook -- HIR_IR_SHEET_ID is just an alias for it) independently,
// which used to mean a single hiringApplicants_ call opened it twice.
// Cached here forever, same reasoning as approvals.gs's aprWorkbook_ --
// the handle is never stale, only cell values can be.
let HIR_SS_HANDLE_ = null;
function hirWorkbook_() {
  if (!HIR_SS_HANDLE_) HIR_SS_HANDLE_ = SpreadsheetApp.openById(HIR_SHEET_ID);
  return HIR_SS_HANDLE_;
}
function hirSheet_() {
  const sheet = hirWorkbook_().getSheets().find(function (s) { return s.getSheetId() === HIR_SHEET_GID; });
  if (!sheet) throw new Error('Teaching Applicants sheet tab not found');
  return sheet;
}

function hirNormalizePhone_(p) {
  const digits = String(p || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function hirNormalizeName_(n) {
  return String(n || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// Stable, opaque identifier for one specific open requisition (campus +
// role + subjects) -- 2026-09-25, per Uday's "click a campus, see its
// open roles, click a role, see just that role's applicants" redesign.
// hiringApplicants_ tags each applicant with every roleKey they match
// (see matchedRoleKeys below); hiringApprovalStatus_ tags each open
// requisition with the same key, so the frontend can filter the
// applicant list down to one clicked role without re-implementing any
// subject-matching logic client-side.
function hirRoleKey_(campusId, roleLevel, subjects) {
  return campusId + '|' + (roleLevel || '') + '|' + (subjects || '');
}

// Temporary Applicant ID (2026-09-25, per Uday) -- "T-0764" from the
// sheet row, so Principals/Owner have a stable way to refer to a
// candidate in conversation/approval notes without name collisions
// (there are several duplicate names in the real sheet). Derived, not
// stored -- no new column, no counter, no Apps Script trigger. Row
// number is already what hiringUpdateStatus_ depends on for writing
// status back, so this doesn't add any new fragility, just surfaces
// the same stability the app already relies on. Naturally stops
// mattering once someone's Hired (they get a real EmployeeCode instead)
// or Rejected (nobody references it again) -- "temporary" without
// needing an active expiry. Would shift only if the sheet were manually
// re-sorted, same pre-existing caveat as the status-write path.
function hirApplicantId_(row) {
  return 'T-' + String(row).padStart(4, '0');
}

// ONE-TIME migration (2026-09-25, per Uday) -- the status ladder was
// just replaced (HIR_STATUSES above); this carries forward whatever
// stage an already-in-progress applicant was actually at, instead of
// every legacy value silently rendering as "not started" on the new
// ladder. Not web-exposed (no action= route) -- there's no way for this
// session to call it with real write access, so it's meant to be run
// ONCE directly from the Apps Script editor: select
// "hirMigrateLegacyStatuses_" in the function dropdown next to Run,
// click Run, authorize if prompted, then check View > Logs for the
// count. Idempotent -- a row already holding a valid new-ladder value
// (including one already migrated) is left untouched, so running it
// twice by accident does nothing the second time.
const HIR_LEGACY_STATUS_MAP = {
  'Interviewed': 'Interview & Demo Done',
  'Offered': 'Salary Offer',
  // No ladder equivalent for these two anymore (see HIR_STATUSES
  // comment -- output-only now, per Uday) -- migrate to blank, i.e.
  // "not yet at Interview Scheduled".
  'New': '', 'Contacted': '',
};
function hirMigrateLegacyStatuses_() {
  const sheet = hirSheet_();
  const values = sheet.getDataRange().getValues();
  let changed = 0;
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const current = String(row[HIR_COL.STATUS - 1] || '').trim();
    if (!current || HIR_STATUSES.indexOf(current) !== -1) continue; // already blank, or already a valid new-ladder value
    const rowNum = i + 1;
    if (current === 'Not Responding') {
      // Folds into Rejected, per Uday -- only fills Notes if it's
      // currently blank, so a real existing note is never overwritten.
      sheet.getRange(rowNum, HIR_COL.STATUS).setValue('Rejected');
      const notes = String(row[HIR_COL.NOTES - 1] || '').trim();
      if (!notes) sheet.getRange(rowNum, HIR_COL.NOTES).setValue('Did not respond');
    } else if (HIR_LEGACY_STATUS_MAP.hasOwnProperty(current)) {
      sheet.getRange(rowNum, HIR_COL.STATUS).setValue(HIR_LEGACY_STATUS_MAP[current]);
    } else {
      continue; // unrecognized value -- leave alone rather than guess
    }
    changed++;
  }
  Logger.log('hirMigrateLegacyStatuses_: updated ' + changed + ' row(s)');
  return changed;
}

// REUSABLE, re-runnable backfill for walk-in interviewees (2026-09-25,
// per Uday: "add them in showing us as walk-in interviewee ... we are
// building for the future not the past"). Root problem found live:
// ~47% of Interview Reports entries have no matching Teaching
// Applicants row by phone -- some are people interviewed without ever
// filling the initial Google Form (genuine walk-ins), others are the
// same applicant under a mismatched/typo'd phone number in one sheet
// or the other. Either way, hirInterviewReportPhones_'s phone-match
// can never find them, which silently caps their derived ladder stage
// at nothing -- a genuinely-interviewed, fully-documented candidate
// could look like zero progress, or get wrongly blocked from Hired.
//
// This appends a new Teaching Applicants row for each SIMPLE case --
// deliberately skips anything "complicated" rather than guessing:
//   - phone doesn't cleanly normalize to exactly 10 digits (garbled,
//     short, multi-number) -- not a usable join key
//   - the name already exists in Teaching Applicants under a DIFFERENT
//     phone -- likely the same real person with a typo somewhere, and
//     auto-merging that risks silently attaching one person's report
//     to a different person's applicant record. Needs a human to pick
//     the right one, not this function.
// Not web-exposed -- run manually from the Apps Script editor (function
// dropdown -> Run), same as hirMigrateLegacyStatuses_. Safe to re-run
// on a schedule if Uday wants it ongoing: only ever acts on phones
// that are STILL unmatched at run time, so a person only ever gets
// backfilled once, and running it again later just sweeps up whatever
// NEW walk-in reports have shown up since.
function hirBackfillWalkInApplicants_() {
  const appSheet = hirSheet_();
  const appValues = appSheet.getDataRange().getValues();
  const existingPhones = {};
  const existingNames = {};
  for (let i = 1; i < appValues.length; i++) {
    const p = hirNormalizePhone_(appValues[i][HIR_COL.PHONE - 1]);
    if (p) existingPhones[p] = true;
    const n = hirNormalizeName_(appValues[i][HIR_COL.NAME - 1]);
    if (n) existingNames[n] = i + 1;
  }

  const irValues = hirIrSheet_().getDataRange().getValues();
  // "Role interviewed for" is appended by hirApplyReportForm (a new column at the end) -- found by header text.
  const roleCol = irValues[0].map(function (h) { return String(h).toLowerCase(); }).findIndex(function (h) { return h.indexOf('role interviewed') !== -1; });
  const newRows = [];
  let skippedComplicated = 0;
  for (let i = 1; i < irValues.length; i++) {
    const r = irValues[i];
    const name = String(r[HIR_IR_COL.NAME] || '').trim();
    const rawPhone = String(r[HIR_IR_COL.PHONE] || '').trim();
    if (!name) continue;
    const normPhone = hirNormalizePhone_(rawPhone);
    if (normPhone && existingPhones[normPhone]) continue; // already a real match, nothing to do
    // 2026-10-13 (Mapping Audit): was "skip unless a clean 10-digit phone AND a never-seen name" --
    // that silently hid ~20 interviewees (common names like "Rajesh Kumar", a 9-digit typo). Phone
    // matching uses the same digits on both sides, so any usable number links fine; a name already
    // on file is now added anyway, with a note, rather than dropped.
    if (rawPhone.replace(/\D/g, '').length < 6) { skippedComplicated++; continue; }
    const dupRow = existingNames[hirNormalizeName_(name)];

    // "LMS 6" (Interview Reports' own wording) -> "LMS-6" -- only needs
    // to contain the substring hirSheet_-reading code already matches
    // on (branches.indexOf('LMS-' + n)), doesn't need to replicate the
    // full multi-campus checkbox text Teaching Applicants normally has.
    const branchTag = String(r[HIR_IR_COL.BRANCH] || '').trim().replace(/^LMS\s*(\d)/i, 'LMS-$1');
    const ts = r[0] instanceof Date ? r[0] : new Date();

    const row = new Array(HIR_COL.MD_INTERVIEW_AT).fill('');
    row[HIR_COL.TIMESTAMP - 1] = ts;
    row[HIR_COL.NAME - 1] = name;
    row[HIR_COL.PHONE - 1] = rawPhone;
    const roleLabel = roleCol === -1 ? '' : String(r[roleCol] || '').trim();
    const roleHit = HIR_FORM_ROLES.filter(function (x) { return x.label === roleLabel; })[0];
    row[HIR_COL.SUBJECTS - 1] = [roleHit && roleHit.token, String(r[HIR_IR_COL.SUBJECT] || '').trim()].filter(Boolean).join(', ');
    row[HIR_COL.BRANCHES - 1] = branchTag;
    row[HIR_COL.NOTES - 1] = 'Walk-in interviewee -- backfilled from Interview Reports ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd') +
      (dupRow ? ' | same name as T-' + String(dupRow).padStart(4, '0') + ' under a different phone -- check it is not the same person' : '');
    // They WERE interviewed -- use the report's own timestamp as the
    // Interview Scheduled date too, so the ladder correctly derives
    // past that rung instead of showing zero progress for someone who
    // walked straight into an interview with no separate "scheduled"
    // step of their own.
    row[HIR_COL.INTERVIEW_AT - 1] = ts;
    newRows.push(row);
    if (normPhone) existingPhones[normPhone] = true; // guard duplicate IR rows for the same walk-in within this same run
  }

  if (newRows.length) {
    appSheet.getRange(appSheet.getLastRow() + 1, 1, newRows.length, HIR_COL.MD_INTERVIEW_AT).setValues(newRows);
  }
  Logger.log('hirBackfillWalkInApplicants_: added ' + newRows.length + ' walk-in applicant(s), skipped ' + skippedComplicated + ' complicated entr(ies)');
  return { added: newRows.length, skippedComplicated: skippedComplicated };
}

// 2026-10-03, per Uday (Preeti Sood, LMS 4, English -- interview report
// submitted that day, never showed up on the dashboard): the backfill
// above was only ever a one-time manual run, so every walk-in
// interviewed AFTER Sep 25 was invisible. Now hiringApplicants_ calls
// this on each load, so a new walk-in appears the next time anyone
// opens the dashboard -- no trigger or manual run needed.
//
// Cheap when nothing's new: one getLastRow() on the Interview Reports
// tab compared against the last row count we already swept (kept in
// Script Properties), so an idle load costs a single small call, not
// two full-sheet reads. The count is stored from BEFORE the sweep, so a
// report that lands mid-sweep gets picked up next time instead of lost.
// A script lock keeps two simultaneous dashboard loads from both
// appending the same walk-in; whoever loses the lock just skips (the
// winner is already doing the work). Any failure here is swallowed --
// a backfill hiccup must never stop the dashboard itself from loading.
function hirAutoBackfillWalkIns_() {
  try {
    const props = PropertiesService.getScriptProperties();
    const irRows = hirIrSheet_().getLastRow();
    if (String(irRows) === props.getProperty('HIR_BACKFILL_IR_ROWS')) return;
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(8000)) return;
    try {
      if (String(irRows) === props.getProperty('HIR_BACKFILL_IR_ROWS')) return; // the lock winner before us already swept this
      hirBackfillWalkInApplicants_();
      props.setProperty('HIR_BACKFILL_IR_ROWS', String(irRows));
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    Logger.log('hirAutoBackfillWalkIns_ skipped: ' + err.message);
  }
}

// Guards against corrupted sheet cells (e.g. a Timestamp cell containing
// stray text instead of a date, seen live 2026-09-25) -- new Date(v)
// throws on .toISOString() for anything unparseable, which would
// otherwise take down hiringApplicants_ for EVERY applicant just
// because one row's data is bad.
function hirSafeISO_(v) {
  if (!v) return '';
  const d = new Date(v);
  return isNaN(d.getTime()) ? '' : d.toISOString();
}

// 2026-09-25, per Uday: LMS1/LMS2/LMS3 are one district cluster, LMS4/
// LMS5/LMS6 another -- an applicant who only ticked one campus on the
// form can end up hired at a sister campus in the same district, so a
// locked Principal now browses their WHOLE district's applicants, not
// just rows that literally mention their own campus tag. Owner/ALL is
// unaffected (already sees everything approved anywhere).
const HIR_DISTRICT_CAMPUSES = {
  LMS1: ['LMS1', 'LMS2', 'LMS3'], LMS2: ['LMS1', 'LMS2', 'LMS3'], LMS3: ['LMS1', 'LMS2', 'LMS3'],
  LMS4: ['LMS4', 'LMS5', 'LMS6'], LMS5: ['LMS4', 'LMS5', 'LMS6'], LMS6: ['LMS4', 'LMS5', 'LMS6'],
};
function hirDistrictCampuses_(campusId) { return HIR_DISTRICT_CAMPUSES[campusId] || [campusId]; }

// action=hiringapplicants -- the caller's candidates (see hirBuildApplicants_ for who is visible and how
// each status is derived). Sorted: furthest along first, then applied within the last year, then best fit.
// `gated` only when nothing is approved anywhere in scope AND nobody is in progress -- the "request a
// role first" state. statuses/rejectReasons travel with the list so the page never re-types them.
function hiringApplicants_(caller) {
  const requisitions = hirApprovedRequisitions_('New/ Backup Position');
  const visibleCampuses = hirCallerCampuses_(caller);
  hirAutoBackfillWalkIns_(); // before the read below, so a brand-new walk-in's row is in it
  const values = hirSheet_().getDataRange().getValues();
  const list = hirBuildApplicants_(values, {
    requisitions: requisitions, visibleCampuses: visibleCampuses, irRows: hirIrSheet_().getDataRange().getValues(),
    portalInterviews: hirPortalReports_(HIR_PI_TAB), portalDemos: hirPortalReports_(HIR_PD_TAB),
    decisions: hirSalaryOfferDecisions_(), nowMs: Date.now(),
  });
  // Employee codes -- after the de-dupe, so a superseded duplicate row can never get a code locked onto it.
  hirAssignEmployeeCodes_(list, values.slice(1).map(function (r) { return String(r[HIR_COL.EMP_CODE - 1] || '').trim().toUpperCase(); }).filter(Boolean));
  hirAttachAppointments_(list, apptAll_());
  const legwork = hirLegwork_(list, Date.now()); // on the FULL list: a clerk's strip below hides the reports that clear it
  list.sort(function (a, b) {
    const s = hirLadderIndex_(b.status) - hirLadderIndex_(a.status);
    if (s) return s;
    const rec = (hirIsRecent_(b.timestamp) ? 1 : 0) - (hirIsRecent_(a.timestamp) ? 1 : 0);
    if (rec) return rec;
    return (b.matchScore || 0) - (a.matchScore || 0);
  });
  const anyApproved = Object.keys(requisitions).some(function (c) { return !visibleCampuses || visibleCampuses.indexOf(c) !== -1; });
  return { success: true, statuses: HIR_STATUSES, rejectReasons: HIR_REJECT_REASONS, positions: hirOpenPositionLabelsFor_(visibleCampuses),
    applicants: hirForCaller_(caller, list), legwork: legwork, gated: !anyApproved && !list.length };
}

// Each applicant's appointments (by normalised phone): open and accepted ones, plus the latest declined per kind.
// Trimmed: no notes (an md note is the Principal's), no place.
function hirAttachAppointments_(list, all) {
  const keep = all.filter(function (a) { return a.status === 'proposed' || a.status === 'accepted'; }).concat(apptLatestDeclined_(all));
  list.forEach(function (p) {
    p.appointments = apptForPerson_(keep, p.row, p.phoneNorm).sort(function (a, b) { return hirMs_(a.start) - hirMs_(b.start); }).map(function (a) {
      return { id: a.id, kind: a.kind, start: Object.prototype.toString.call(a.start) === '[object Date]' ? a.start.toISOString() : String(a.start), status: a.status,
        proposedBy: a.proposedBy, declineNote: a.declineNote, calendarMode: a.calendarMode, reportFiled: hirReportFiled_(p, a) };
    });
  });
}

// Does a report count for this interview/demo appointment? Filed by anyone from 6 hours before its start (an earlier
// round's doesn't); a legacy interview PDF clears an interview. md never has one. Shared by reportFiled and reportsToUpload.
function hirReportFiled_(p, a) {
  if (a.kind !== 'interview' && a.kind !== 'demo') return false;
  const t = hirMs_(a.start);
  const reports = (a.kind === 'interview' ? p.interviewReports : p.demoReports) || [];
  return reports.some(function (r) { return r.submittedAtMs >= t - 6 * 36e5; }) || (a.kind === 'interview' && !!p.interviewReportPdf);
}

// The hiring legwork behind the Fee Clerk's banner and the office nav (counts). Reports filed by anyone count as
// evidence; a report counts for an appointment if it was filed from 6 hours before its start (an earlier round's doesn't).
function hirLegwork_(list, nowMs) {
  const w = { toSchedule: 0, waiting: 0, booked: 0, reportsToUpload: 0, demosToBook: 0, documents: 0 };
  // Open = proposed, or accepted and still to come or still waiting for its report (a past, reported one is history:
  // "another demo" with no time yet must be booked again). Same rule as HiringView.openAppt_.
  const open = function (p, kind) { return p.appointments.some(function (a) { return a.kind === kind && (a.status === 'proposed' || (a.status === 'accepted' && (hirMs_(a.start) > nowMs || ((kind === 'interview' || kind === 'demo') && !hirReportFiled_(p, a))))); }); };
  list.forEach(function (p) {
    p.appointments = p.appointments || [];
    if (p.status === 'Shortlisted' && !open(p, 'interview')) w.toSchedule++;
    if (p.status === 'Interview Done' && !open(p, 'demo')) w.demosToBook++;
    if (p.status === 'Hiring Approved' && (p.docsMissing || []).length) w.documents++;
    if (p.status === 'Rejected' || p.status === 'Hired') return; // a leftover past appointment is history, not legwork
    p.appointments.forEach(function (a) {
      const t = hirMs_(a.start);
      if (a.status === 'proposed') w.waiting++;
      if (a.status !== 'accepted') return;
      if (t >= nowMs && t <= nowMs + 7 * 864e5) w.booked++;
      if (t < nowMs && (a.kind === 'interview' || a.kind === 'demo') && !hirReportFiled_(p, a)) w.reportsToUpload++;
    });
  });
  return w;
}

// A Fee Clerk books slots and chases documents: no salary, notes, report contents or earlier rounds.
// 17 Dec (Uday: "no one, lower on the hierarchy sees a seniors data"): does this text (a Branches cell "LMS-1, LMS-4", an approvals
// campusId "LMS4") name one of the caller's OWN schools (not the hiring district)? campusId ALL sees every row; a row that names no
// school is hidden from a locked caller.
function hirSeesBranches_(caller, text) {
  const mine = String(caller.campusId || '').toUpperCase().split(',').map(function (c) { return c.trim(); }).filter(Boolean);
  if (mine.indexOf('ALL') !== -1) return true;
  return (String(text || '').match(/LMS[-\s]?\d/gi) || []).some(function (t) { return mine.indexOf('LMS' + t.slice(-1)) !== -1; });
}
// The same check for one applicant sheet row (action=hiringrownotes).
function hirSeesRow_(caller, row) {
  const r = parseInt(row, 10);
  if (!r || r < 2) return false;
  return hirSeesBranches_(caller, hirSheet_().getRange(r, HIR_COL.BRANCHES).getValue());
}
function hirForCaller_(caller, list) {
  if (hirElevated_(caller)) return list;
  return list.map(function (a) {
    const o = Object.assign({}, a);
    ['offerBreakdown', 'notes', 'interviewReportPdf', 'matchRemarks'].forEach(function (k) { delete o[k]; });
    o.interviewReports = []; o.demoReports = []; o.history = [];
    o.appointments = (a.appointments || []).map(function (x) { return x.kind === 'md' ? Object.assign({}, x, { declineNote: '' }) : x; });
    return o;
  });
}

// Open positions as the report forms offer them ("LMS 4 - TGT: English"), limited to the caller's campuses.
function hirOpenPositionLabelsFor_(visibleCampuses) {
  const reqs = hirApprovedRequisitions_('New/ Backup Position');
  const out = [];
  Object.keys(reqs).sort().forEach(function (c) {
    if (visibleCampuses && visibleCampuses.indexOf(c) === -1) return;
    reqs[c].forEach(function (r) { const l = hirPositionLabel_(c, r); if (out.indexOf(l) === -1) out.push(l); });
  });
  return out.concat(HIR_POSITION_NONE);
}

// ── Portal report tabs (2026-10-22): the Interview Report and the Demo Report, filled in on the Hiring
// Dashboard instead of uploading a scan. Same workbook, found by NAME, created with headers on first write.
const HIR_PI_TAB = 'Portal Interview Reports';
const HIR_PD_TAB = 'Portal Demo Reports';
const HIR_PI_HEADERS = ['Report ID', 'Applicant ID', 'Row', 'Name', 'Phone', 'Campus', 'Position', 'Interview Date', 'Confidence', 'English',
  'Capability (JSON)', 'Spouse / family occupation', 'Family support', 'Qualification remarks', 'Other skills', 'Experience (JSON)',
  'Commitment', 'Expected salary', 'Strengths', 'Weaknesses', 'Remarks', 'Recommendation', 'Submitted By', 'Submitted At', 'Scan Link', 'Entered By Role'];
const HIR_PD_HEADERS = ['Report ID', 'Applicant ID', 'Row', 'Name', 'Phone', 'Campus', 'Demo Date', 'Class', 'Subject', 'Pedagogy', 'Content',
  'Student Interaction', 'Student Response', 'Classroom Management', 'Clarity & Audibility', 'Makes Subject Relatable', 'Use of Teaching Aids',
  'Student Feedback', 'Total /45', 'Strengths', 'Areas to improve', 'Remarks', 'Recommendation', 'Submitted By', 'Submitted At', 'Scan Link',
  'Entered By Role'];

function hirPortalTab_(name, headers, create) {
  const wb = hirWorkbook_();
  let sh = wb.getSheetByName(name);
  if (!sh && create) sh = wb.insertSheet(name);
  if (sh && create) {
    // A new tab, or one written before a header was appended (hiring v2: Scan Link, Entered By Role): grow it and its
    // header row. Headers only ever grow at the end, so the last cell tells.
    if (sh.getMaxColumns() < headers.length) sh.insertColumnsAfter(sh.getMaxColumns(), headers.length - sh.getMaxColumns());
    if (String(sh.getRange(1, headers.length).getValue() || '') !== headers[headers.length - 1]) sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  }
  return sh;
}

// Every report on a tab as {header: value} objects plus phone / submittedAtMs / recommendation. [] if the tab doesn't exist yet.
function hirPortalReports_(name) {
  const sh = hirWorkbook_().getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return [];
  const v = sh.getDataRange().getValues();
  return v.slice(1).map(function (r) {
    const o = {};
    v[0].forEach(function (h, j) { o[String(h)] = r[j] instanceof Date ? r[j].toISOString() : r[j]; });
    o.phone = String(o['Phone'] || ''); o.submittedAtMs = hirMs_(o['Submitted At']);
    o.recommendation = String(o['Recommendation'] || ''); o.position = String(o['Position'] || '');
    return o;
  });
}

// action=hiringrownotes -- 2026-09-29, per Uday: the Salary Dashboard's
// loadExistingNotes_ only ever needs ONE known applicant's Notes +
// whether salaryOfferAt is already set, but was calling the full
// hiringApplicants_ for it -- a scan of the whole (900+ row) Teaching
// Applicants sheet, an Interview Reports cross-reference, and a match-
// score computation against every approved requisition, all to read two
// cells. This is the O(1) equivalent: a single getRange read by row
// number, no scoring/matching/gating logic at all. Not campus/district-
// scoped like hiringApplicants_ is -- the caller already knows this
// exact row from their own Hiring Dashboard deep link (see hirApplicantId_),
// so there's nothing to hide by row number alone the way there is by
// browsing the full applicant list.
function hiringRowNotes_(row) {
  const r = parseInt(row, 10);
  if (!r || r < 2) throw new Error('Invalid row');
  const sheet = hirSheet_();
  const notes = String(sheet.getRange(r, HIR_COL.NOTES).getValue() || '');
  const salaryOfferAt = hirSafeISO_(sheet.getRange(r, HIR_COL.SALARY_OFFER_AT).getValue());
  return { success: true, notes: notes, salaryOfferAt: salaryOfferAt };
}

// action=hiringapprovalstatus -- approval detail for the Hiring
// Dashboard's role-pills (Step 2 of the journey). Own-campus only for a
// locked caller, per Uday (2026-09-26): "New/ Backup Position" is a
// campus-specific hiring decision, not something a sister campus's
// Principal should see or act on, even though hiringApplicants_ below
// deliberately stays DISTRICT-wide for the *candidate* pool (a name
// that filled the one shared Google Form can still end up hired at a
// sister campus -- that's a different, still-valid concern). This
// stays consistent with that in practice: renderRolesList_/selectRole_
// in the frontend only ever reveal applicants for one EXPLICITLY
// clicked role-pill, and a sister campus's roles no longer appear as
// pills to click at all, so a locked Principal can never surface a
// sister-campus applicant through this screen even though the
// underlying candidate match could still exist.
function hiringApprovalStatus_(caller) {
  // Own campuses only (a Fee Clerk's cell may be a comma list); ALL = every campus.
  const own = String(caller.campusId || '').split(',').map(function (c) { return c.trim().toUpperCase(); }).filter(Boolean);
  const visibleCampuses = own.indexOf('ALL') !== -1 ? Object.keys(HIR_DISTRICT_CAMPUSES) : own;
  const newPosition = hirApprovedRequisitions_('New/ Backup Position');
  const hiringDecision = hirApprovedCampuses_('Salary Offer Approval');
  return {
    success: true,
    campuses: visibleCampuses.map(function (c) {
      const positions = (newPosition[c] || []).map(function (r) {
        return Object.assign({ roleKey: hirRoleKey_(c, r.roleLevel, r.subjects) }, r);
      });
      return { campusId: c, newPositions: positions, hiringDecisionApproved: !!hiringDecision[c] };
    }),
  };
}

// "TGT: Science, Math" (or bare "NTT") -> {roleLevel, subjectsRaw} --
// the Approvals side stores role level + subjects as one itemName
// string (no new sheet column -- see approvals.gs's aprSyncHiringItemName_
// equivalent on the frontend), this undoes that for matching/scoring,
// which only ever care about the subjects part.
function hirParseRequisitionItem_(itemName) {
  const s = String(itemName || '').trim();
  // COMPUTER/PTI and the 9 non-teaching/specialist codes below added
  // 2026-09-24 -- real EmpSalary designations distinct from the PRT/
  // TGT/PGT ladder, all confirmed to hire through this same Teaching
  // Applicants sheet (a requisition for any of them still unlocks
  // Hiring Dashboard visibility via the blank-subjects wildcard in
  // hirSubjectMatchStrength_, same as every other role here).
  // PTISR listed BEFORE PTI -- regex alternation tries left-to-right, so
  // "PTI" alone would otherwise greedily match inside "PTISR: ..." and
  // leave "SR: ..." as a bogus subjectsRaw. Longer/more-specific
  // alternative has to come first whenever one code is a prefix of another.
  const m = s.match(/^(NTT|PRT|TGT|PGT|COMPUTER|PTISR|PTI|ACTIVITY|DRAWING|LIBRARIAN|DRIVER|HELPER|SWEEPER|TECHNICIAN|GARDENER|CLERK)\s*[:—-]?\s*(.*)$/i);
  return m ? { roleLevel: m[1].toUpperCase(), subjectsRaw: m[2].trim() } : { roleLevel: '', subjectsRaw: s };
}

// campusId -> [{subjects, roleLevel, openings}] for every Approved
// requisition of this category -- 2026-09-14, per Uday: "Hiring / New
// Position" now carries WHAT was approved (itemName/quantity on the
// Approvals row, reused the same way Compensation Change reuses Item/
// Amount -- see approvals.gs's APR_ITEM_CATEGORIES), so
// hiringApplicants_ above can filter to applicants matching the
// approved subject, not just "SOME position is open at this campus."
// A blank subjects string (any requisition approved before this field
// existed, submitted without specifying subjects, or a bare NTT
// posting) means "any subject" -- wildcard, not "matches nothing" --
// see hirSubjectsMatch_. Reuses approvals.gs's aprSheet_()/APR_STATUS
// -- same Apps Script project, same global scope, no duplicate
// sheet-read logic.
function hirApprovedRequisitions_(category) {
  const values = aprValues_();
  const byCampus = {};
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (String(row[2]) !== category) continue;
    if (String(row[13]) !== APR_STATUS.APPROVED) continue;
    const campusId = String(row[1]).trim();
    const parsed = hirParseRequisitionItem_(row[7]);
    if (!byCampus[campusId]) byCampus[campusId] = [];
    byCampus[campusId].push({ subjects: parsed.subjectsRaw, matchSubjects: parsed.subjectsRaw || HIR_ROLE_DEFAULT_SUBJECTS[parsed.roleLevel] || '', roleLevel: parsed.roleLevel, openings: row[8] === '' ? null : Number(row[8]) });
  }
  return byCampus;
}

// campusId -> true for every campus with an Approved requisition of this
// category -- kept as a plain yes/no wrapper for hirApprovalApproved_,
// which never needs subject matching: a "Salary Offer Approval" is
// already about one specific named candidate, not a subject filter.
function hirApprovedCampuses_(category) {
  const reqs = hirApprovedRequisitions_(category);
  const set = {};
  Object.keys(reqs).forEach(function (c) { set[c] = true; });
  return set;
}

// ── Subject canonicalization ──────────────────────────────────────
// 2026-09-14, confirmed by reading real rows in the Teaching Applicants
// sheet (not assumed): staff records (EmpAcademic/add-employee.html)
// and real applicant submissions use DIFFERENT words for the same
// subject -- "Math" (staff) vs "Mathematics" (applicants), "Social
// Science" vs "Social Sciences", "P.Ed" vs "Physical Education",
// "Information Technology" vs "Computer"/"Computer Sciences". Every
// variant maps to one canonical key so a requisition (staff wording)
// and an applicant (their own wording) actually find each other
// instead of silently missing -- and so "Political Science" no longer
// false-positives against a plain "Science" requirement the way a
// naive shared-word check would (both contain the word "science").
const HIR_SUBJECT_CANON = {
  math: ['Math', 'Maths', 'Mathematics'],
  science: ['Science', 'Sciences'],
  socialscience: ['Social Science', 'Social Sciences'],
  ped: ['P.Ed', 'PEd', 'Physical Education'],
  infotech: ['Information Technology', 'Computer', 'Computer Science', 'Computer Sciences'],
  english: ['English'], hindi: ['Hindi'], sanskrit: ['Sanskrit'],
  history: ['History'], geography: ['Geography'],
  polsci: ['Political Science', 'Civics'],
  economics: ['Economics'], accountancy: ['Accountancy'],
  bstudies: ['Business Studies', 'Commerce'],
  physics: ['Physics'], chemistry: ['Chemistry'], biology: ['Biology'],
  evs: ['E.V.S.', 'EVS'], gk: ['GK', 'General Knowledge'],
  cogact: ['Cognitive Activities'],
  // 2026-10-13 (Mapping Audit): the Interview Report / applicant forms offer role-style "subjects"
  // the Approvals form has no equivalent for -- each is folded into the role it really means, and
  // HIR_ROLE_DEFAULT_SUBJECTS below points a subject-less requisition for that role at them.
  ntt: ['NTT', 'NTT teacher'],
  // Class 1-2 "mother teachers" (all subjects) are PRTs, per Uday 2026-10-13. The report/applicant forms'
  // "MW to C-2" (Montessori Wing to Class 2) covers both them and NTT, so it maps here AND NTT's default
  // subjects below include it. ("&" in the Approvals label is protected in hirSplitSubjects_.)
  mothertchr: ['Mother Teacher C-1 to 2', 'MW to C-2'],
  librarian: ['Librarian'], clerk: ['Clerk', 'Senior clerk'], helper: ['Helping staff'],
  drawing: ['Drawing', 'Fine Arts'],
  activity: ['Activity Teacher', 'Dance', 'Music', 'Martial Arts', 'Yoga', 'Self defence', 'Pipe band instructor'],
  driver: ['Driver', 'School driver', 'Bus driver'],
  psychology: ['Psychology'], sociology: ['Sociology'],
};
// A requisition with no subjects (NTT, Librarian, ...) used to match EVERY applicant at the campus.
// For roles with a recognisable applicant-side wording it now matches only those; Sweeper/Technician/
// Gardener have none on either form, so they stay "anyone".
// 2026-10-13: the Interview Report form's "Role interviewed for" question (hirApplyReportForm in
// hiring-form.gs builds it from this list). token = the subject word hirBackfillWalkInApplicants_
// puts on a walk-in so it matches the same requisition Approvals files for that role ('' = none
// needed: TGT/PGT/PRT 3-5 match on their real subjects; Sweeper/Technician/Gardener match anyone).
const HIR_FORM_ROLES = [
  { label: 'NTT - Montessori Wing (M-I to M-III)', token: 'NTT' },
  { label: 'PRT - Mother Teacher (Classes 1-2, all subjects)', token: 'Mother Teacher C-1 & 2' },
  { label: 'PRT - Primary subject teacher (Classes 3-5)', token: '' },
  { label: 'TGT - up to Class 10', token: '' },
  { label: 'PGT - up to Class 12', token: '' },
  { label: 'Computer Teacher', token: 'Computer' },
  { label: 'PTI / Games Teacher (incl. Classes 11-12)', token: 'Physical Education' },
  { label: 'Activity Teacher (Dance / Music / Martial Arts / Yoga)', token: 'Activity Teacher' },
  { label: 'Drawing Teacher', token: 'Drawing' },
  { label: 'Librarian', token: 'Librarian' },
  { label: 'Clerk + PRO', token: 'Clerk' },
  { label: 'Driver Cum Peon', token: 'Driver' },
  { label: 'Helper', token: 'Helping staff' },
  { label: 'Sweeper', token: '' },
  { label: 'Technician', token: '' },
  { label: 'Gardener', token: '' },
];
const HIR_ROLE_DEFAULT_SUBJECTS = {
  NTT: 'NTT, MW to C-2', LIBRARIAN: 'Librarian', CLERK: 'Clerk', HELPER: 'Helping staff', DRAWING: 'Drawing',
  ACTIVITY: 'Dance, Music, Martial Arts, Yoga', DRIVER: 'Driver',
};
function hirNormalizeSubjectPhrase_(s) {
  return String(s || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim().replace(/\s+/g, ' ');
}
const HIR_SUBJECT_LOOKUP_ = (function () {
  const map = {};
  Object.keys(HIR_SUBJECT_CANON).forEach(function (key) {
    HIR_SUBJECT_CANON[key].forEach(function (variant) { map[hirNormalizeSubjectPhrase_(variant)] = key; });
  });
  return map;
})();
// Unrecognized phrase passes through as its own (normalized) key rather
// than being dropped -- fails open (still comparable/visible) instead
// of silently vanishing if a genuinely new subject shows up.
function hirCanonicalSubjectKey_(phrase) {
  const norm = hirNormalizeSubjectPhrase_(phrase);
  return norm ? (HIR_SUBJECT_LOOKUP_[norm] || norm) : '';
}
function hirSplitSubjects_(s) {
  // "Mother Teacher C-1 & 2" contains the "&" separator -- rewrite it to "...C-1 to 2" first.
  return String(s || '').replace(/c-?\s*1\s*&\s*2/gi, 'C-1 to 2').split(/,|&|\band\b/i).map(hirCanonicalSubjectKey_).filter(Boolean);
}

// "Adjoining" subjects -- per Uday: "a Geography teacher is usually
// capable of teaching complete Social Science to younger kids." A
// specialist in a COMPONENT subject is treated as a match (weaker than
// exact) for the COMBINED subject a younger-class posting actually asks
// for, and vice versa -- built one direction then mirrored below so it
// works from either side. `ponytail:` hand-picked clusters (History/
// Geography/Political Science/Economics -> Social Science; Physics/
// Chemistry/Biology -> Science), not exhaustive -- extend if another
// real adjacency comes up.
const HIR_SUBJECT_ADJACENCY = {
  socialscience: ['history', 'geography', 'polsci', 'economics'],
  science: ['physics', 'chemistry', 'biology'],
};
(function () {
  Object.keys(HIR_SUBJECT_ADJACENCY).forEach(function (combined) {
    HIR_SUBJECT_ADJACENCY[combined].forEach(function (component) {
      if (!HIR_SUBJECT_ADJACENCY[component]) HIR_SUBJECT_ADJACENCY[component] = [];
      if (HIR_SUBJECT_ADJACENCY[component].indexOf(combined) === -1) HIR_SUBJECT_ADJACENCY[component].push(combined);
    });
  });
})();

// 1 = exact/alias match, 0.6 = adjacency-cluster match (capable but not
// a stated specialization), 0 = no match. Blank `required` = any
// subject (wildcard -- see hirApprovedRequisitions_).
function hirSubjectMatchStrength_(required, applicantSubjects) {
  const reqKeys = hirSplitSubjects_(required);
  if (!reqKeys.length) return 1;
  const appKeys = hirSplitSubjects_(applicantSubjects);
  if (!appKeys.length) return 0;
  let best = 0;
  reqKeys.forEach(function (rk) {
    if (appKeys.indexOf(rk) !== -1) { best = 1; return; }
    if (best < 1 && (HIR_SUBJECT_ADJACENCY[rk] || []).some(function (adj) { return appKeys.indexOf(adj) !== -1; })) best = Math.max(best, 0.6);
  });
  return best;
}
function hirSubjectsMatch_(required, applicantSubjects) {
  return hirSubjectMatchStrength_(required, applicantSubjects) > 0;
}

// ── HR-style match scoring (2026-09-14, per Uday) ───────────────────
// Ranks VISIBLE applicants (already subject-gated above) by fit, out of
// 100, instead of leaving them in arbitrary sheet order. Weighted the
// way an HR reviewer actually would for a teaching post in India:
// B.Ed/TET is the single strongest real signal (NCTE/RTE requirements,
// 30 pts) > subject fit (40 pts, but discounted for "hedging" -- an
// applicant who checked 6 subjects and yours happens to be one of them
// is a weaker specialist match than one who checked exactly 1-2) >
// qualification level appropriate to the role (20 pts) > recency as a
// tiebreaker (10 pts). `ponytail:` hand-tuned weights, not statistically
// derived -- revisit once real hiring outcomes show whether this
// actually orders candidates well.
function hirBedScore_(bedRaw) {
  const s = String(bedRaw || '').toLowerCase();
  // Per Uday: "Not applicable should land them a 0, with a clear
  // remark explaining why" -- not folded into the generic "No" tier.
  if (s.indexOf('not applicable') !== -1) return { score: 0, remark: 'B.Ed/TET: Not Applicable' };
  if (/tet\s*not\s*qualified/.test(s)) return { score: 20, remark: 'B.Ed, TET not qualified' };
  if (/tet\s*qualified/.test(s)) return { score: 30, remark: 'B.Ed + TET qualified' };
  if (s.indexOf('yes') !== -1) return { score: 20, remark: 'B.Ed (TET status unclear)' };
  if (s.indexOf('no') !== -1) return { score: 5, remark: 'No B.Ed' };
  return { score: 15, remark: 'B.Ed/TET status unclear' };
}

// Masters matters more the higher the role level -- PGT needs subject
// depth for senior secondary, PRT/NTT don't need it at all. Computer
// Teacher/PTI (2026-09-24) are specialist, not part of that academic
// ladder, so Bachelors is just as fine as Masters for either.
const HIR_QUALIFICATION_EXPECTATION = {
  NTT: 'either', PRT: 'either', TGT: 'masters-preferred', PGT: 'masters-preferred', COMPUTER: 'either', PTI: 'either', PTISR: 'either',
  // Non-teaching/specialist roles (2026-09-24) -- Masters is never a
  // meaningful expectation for these, same treatment as NTT.
  ACTIVITY: 'either', DRAWING: 'either', LIBRARIAN: 'either',
  DRIVER: 'either', HELPER: 'either', SWEEPER: 'either', TECHNICIAN: 'either', GARDENER: 'either', CLERK: 'either',
};
function hirQualificationScore_(qualification, roleLevel) {
  const isMasters = String(qualification || '').toLowerCase().indexOf('master') !== -1;
  const expectation = HIR_QUALIFICATION_EXPECTATION[roleLevel] || 'masters-preferred';
  if (expectation === 'either' || isMasters) return { score: 20, remark: '' };
  return { score: 12, remark: 'Bachelors only (Masters preferred for ' + (roleLevel || 'this role') + ')' };
}

// Recency BUCKET for the list-order gate in hiringApplicants_ -- a
// coarser, harder cutoff (1 year) than hirRecencyScore_'s smooth 0-180
// day taper used inside the fit score itself. A blank/unparseable
// timestamp (hirSafeISO_ already returns '' for those) counts as NOT
// recent -- an application with no readable date is not something to
// float above dated ones.
function hirIsRecent_(timestampISO) {
  if (!timestampISO) return false;
  const days = (Date.now() - new Date(timestampISO).getTime()) / 86400000;
  return days <= 365;
}

function hirRecencyScore_(timestampISO) {
  if (!timestampISO) return 5;
  const days = (Date.now() - new Date(timestampISO).getTime()) / 86400000;
  if (days <= 30) return 10;
  if (days >= 180) return 2; // floor, not zero -- a great candidate from 7 months ago is still worth a look
  return Math.round(10 - (days - 30) * 8 / 150);
}

// One applicant's fit, scored against the BEST-matching of the
// requisitions they're relevant to (an applicant can be relevant to
// more than one open role at once -- see hiringApplicants_).
function hirScoreApplicant_(applicant, relevantReqs) {
  let best = null;
  relevantReqs.forEach(function (req) {
    const reqKeys = hirSplitSubjects_(req.matchSubjects);
    const appKeys = hirSplitSubjects_(applicant.subjects);
    const evalKeys = reqKeys.length ? reqKeys : [''];
    const strengths = evalKeys.map(function (rk) { return hirSubjectMatchStrength_(rk, applicant.subjects); });
    const avgStrength = strengths.reduce(function (a, b) { return a + b; }, 0) / strengths.length;
    if (avgStrength <= 0) return; // this requisition doesn't actually apply to this applicant
    // "Hedging" discount -- narrower, more targeted subject lists score
    // higher than a long list that happens to include the match too.
    const matchedCount = evalKeys.filter(function (rk) { return hirSubjectMatchStrength_(rk, applicant.subjects) > 0; }).length;
    const specializationRatio = appKeys.length ? Math.max(0.5, matchedCount / appKeys.length) : 0.5;
    const subjectScore = Math.round(40 * avgStrength * specializationRatio);

    const bed = hirBedScore_(applicant.bed);
    const qual = hirQualificationScore_(applicant.qualification, req.roleLevel);
    const recency = hirRecencyScore_(applicant.timestamp);
    const total = subjectScore + bed.score + qual.score + recency;
    if (!best || total > best.total) {
      best = { total: total, breakdown: { subject: subjectScore, bed: bed.score, qualification: qual.score, recency: recency }, remarks: [bed.remark, qual.remark].filter(Boolean) };
    }
  });
  return best || { total: 0, breakdown: {}, remarks: [] };
}

// The text of one open position as the Interview Report form's "Position interviewed for" dropdown
// shows it, e.g. "LMS 4 - PRT: Mother Teacher C-1 & 2" -- built from the SAME approved requisition
// the dashboard's role chip comes from, so a report names a requisition exactly.
const HIR_POSITION_NONE = ['Other open role', 'Not for any open role'];
function hirPositionLabel_(campusId, req) {
  return campusId.replace(/^LMS(\d)/, 'LMS $1') + ' - ' + (req.roleLevel || 'ROLE') + (req.subjects ? ': ' + req.subjects : '');
}

// Approved-requisition check for one specific campus -- used by
// hirSalaryOfferGateCheck_ below, which always cares about one
// applicant's own campus rather than the whole set.
function hirApprovalApproved_(campusId, category) {
  return !!hirApprovedCampuses_(category)[campusId];
}

// One Approvals-sheet read -> { applicantId: 'Approved'|'Rejected' },
// for every DECIDED 'Salary Offer Approval' request -- bulk-loaded once
// per hiringApplicants_/hirRefreshTrackerCore_ call, same pattern as
// hirInterviewReportPhones_ above, instead of a per-applicant sheet
// read. Matched by applicantId (hirApplicantId_'s own 'T-0000' format)
// found inside the request's Item field -- same "match by an embedded
// identifier" convention salEpfExemptionApproved_ (salary.gs) already
// uses for EPF Exemption, except by ID here rather than by name, since
// this decision is consequential enough to want an exact match, not a
// name-substring one.
function hirSalaryOfferDecisions_() {
  const values = aprValues_();
  const map = {};
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (String(row[2]) !== 'Salary Offer Approval') continue;
    const status = String(row[13]);
    if (status !== APR_STATUS.APPROVED && status !== APR_STATUS.REJECTED) continue;
    const m = String(row[7] || '').match(/T-\d{4}/);
    if (!m) continue;
    map[m[0]] = { status: status, decidedAtMs: hirMs_(row[15]) }; // last decided row for this ID wins; decidedAt lets a revival ignore it
  }
  return map;
}

// 2026-09-28, per Uday: this used to also carry the CV/Interview
// Report/Documents hard gate -- moved back to hiringUpdateStatus_'s
// Hired-write path (see its own comment), since Hired is a real
// Principal click again. Approving a Salary Offer Approval now only
// means "the Owner signs off on hiring this candidate," a lighter-
// weight decision than "every document is actually on file" -- that's
// the Principal's own final check at the Hired click, the "win" moment
// this whole redesign is for. What's left here is just the timing
// gate: an Owner can't decide EITHER way before the MD Academics
// interview has actually happened.
function hirSalaryOfferGateCheck_(applicantId, decision) {
  const row = parseInt(String(applicantId || '').replace(/^T-0*/, ''), 10);
  if (!row) return { ok: false, error: 'Could not identify the applicant from this request’s Item field (expected a "T-0000" style ID).' };
  const mdInterviewAt = hirSheet_().getRange(row, HIR_COL.MD_INTERVIEW_AT).getValue();
  if (!mdInterviewAt) {
    return { ok: false, error: 'Can’t decide this yet -- the MD Academics interview hasn’t been recorded for this candidate on the Hiring Dashboard yet' };
  }
  return { ok: true };
}

// Read-only "has an Owner approved hiring THIS applicant" check, used
// by hiringUpdateStatus_'s Hired-write gate below -- the one place a
// single applicantId lookup (not the bulk hirSalaryOfferDecisions_ map)
// makes sense, since it's only ever called once per Hired click, not
// once per row in a list.
function hirIsHiringApproved_(applicantId) {
  const row = parseInt(String(applicantId || '').replace(/^T-0*/, ''), 10);
  if (!row) return false;
  const sheet = hirSheet_();
  if (!sheet.getRange(row, HIR_COL.MD_INTERVIEW_AT).getValue()) return false;
  const d = hirSalaryOfferDecisions_()[applicantId];
  return !!d && d.status === APR_STATUS.APPROVED && d.decidedAtMs >= hirMs_(sheet.getRange(row, HIR_COL.REVIVED_AT).getValue());
}

// ── Employee codes ───────────────────────────────────────────────────
// 2026-10-03, per Uday: once an Owner approves hiring, show the code the
// new hire will get, and make it permanent once every compulsory
// document is uploaded. The numbering rule is the Staff Portal's own
// (staff-management-api.gs's nextSeqForPrefix_/buildEmployeeCode_ --
// that file lives in the separate Roster Proxy project, so the prefix
// map and the rule are duplicated here; keep them in sync):
// PREFIX/YY/MM/SEQ, SEQ = highest number ever used for that prefix + 1.
// Until it's locked the code is only an EXPECTED one, recomputed on every
// load (two candidates at one campus can briefly show the same number);
// locking writes it to column P of the applicant's own row, after which
// it never changes. The Staff Portal's New Hire still has to be taught to
// use a locked code -- until then it assigns its own.
const HIR_ROSTER_SHEET_ID = '1OjVMUvpLM8JkdAwjmljCtZUI1VUqGLbic36cW9dm0C0'; // = STAFF_EMP_SHEET_ID
const HIR_SCHOOL_PREFIX = { LMS1: 'KUL', LMS2: 'KEL', LMS3: 'DUN', LMS4: 'NCM', LMS5: 'SAY', LMS6: 'JOG', HES: 'HES' };
const HIR_EMPCODE_RE = /^([A-Z]{3})\/(\d{2})\/(\d{2})\/(\d{3,})$/;

// Every EmployeeCode already in the Staff Portal's EmpMaster (departed
// staff included -- a number is never reused), uppercased.
function hirRosterCodes_() {
  const rows = SpreadsheetApp.openById(HIR_ROSTER_SHEET_ID).getSheetByName('EmpMaster').getDataRange().getValues();
  const col = rows[0].indexOf('EmployeeCode');
  const out = [];
  if (col === -1) return out;
  for (let i = 1; i < rows.length; i++) {
    const c = String(rows[i][col] || '').trim().toUpperCase();
    if (c) out.push(c);
  }
  return out;
}

function hirNextSeq_(prefix, codeLists) {
  let max = 0;
  codeLists.forEach(function (list) {
    list.forEach(function (c) {
      const m = c.match(HIR_EMPCODE_RE);
      if (m && m[1] === prefix) { const s = parseInt(m[4], 10); if (s > max) max = s; }
    });
  });
  return max + 1;
}

function hirParseJson_(v) {
  try { const o = JSON.parse(String(v || '')); return o && typeof o === 'object' ? o : null; } catch (e) { return null; }
}

// 'yyyy-MM-dd' text (or a Date, if Sheets converted it anyway) -> 'yyyy-MM-dd', else ''.
function hirDojStr_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const t = String(v || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : '';
}

// doj (optional 'yyyy-MM-dd') sets YY/MM, matching the Staff Portal's rule;
// without it, the current month.
function hirNewCode_(prefix, codeLists, doj) {
  const ym = doj ? [doj.slice(2, 4), doj.slice(5, 7)] : Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yy/MM').split('/');
  return prefix + '/' + ym[0] + '/' + ym[1] + '/' + String(hirNextSeq_(prefix, codeLists)).padStart(3, '0');
}

// applicantId -> the campus on the Salary Offer Approval request itself
// (col B -- the Principal who ran the offer, i.e. the campus actually
// hiring). Used instead of the applicant's own Branches tick-boxes,
// which can name several campuses and would pick a different prefix
// depending on who happened to be looking. 'ALL' (an Owner-filed
// request) is skipped so the caller falls back to the branches.
function hirSalaryOfferCampuses_() {
  const values = aprValues_();
  const map = {};
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (String(row[2]) !== 'Salary Offer Approval') continue;
    const m = String(row[7] || '').match(/T-\d{4}/);
    const campus = String(row[1] || '').trim().toUpperCase();
    if (m && campus && campus !== 'ALL') map[m[0]] = campus; // later rows win
  }
  return map;
}

function hirHiringCampus_(applicantId, branches, offerCampuses) {
  if (offerCampuses[applicantId]) return offerCampuses[applicantId];
  const m = String(branches || '').match(/LMS-(\d)/);
  return m ? 'LMS' + m[1] : '';
}

// Writes the permanent code into column P of `row`, under a script lock,
// and returns { code, note }. `preferred` is the Employee ID found on the
// candidate's own documents row (normally the expected code that form was
// prefilled with) -- used as-is when it's a well-formed code for this
// campus that nobody else holds, so the documents sheet and the roster
// agree; otherwise the next free number is used instead and `note` says
// why, so the bad documents row can be corrected. Returns null if the
// lock couldn't be taken (another request is mid-write) -- the caller
// just shows the expected code again and retries on the next load.
function hirLockEmployeeCode_(sheet, row, prefix, preferred, rosterCodes, doj) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return null;
  try {
    if (sheet.getMaxColumns() < HIR_COL.EMP_CODE) sheet.insertColumnsAfter(sheet.getMaxColumns(), HIR_COL.EMP_CODE - sheet.getMaxColumns());
    const cell = sheet.getRange(row, HIR_COL.EMP_CODE);
    const existing = String(cell.getValue() || '').trim();
    if (existing) return { code: existing, note: '' };
    const lastRow = sheet.getLastRow();
    const locked = lastRow > 1
      ? sheet.getRange(2, HIR_COL.EMP_CODE, lastRow - 1, 1).getValues().map(function (r) { return String(r[0] || '').trim().toUpperCase(); }).filter(Boolean)
      : [];
    const inUse = {};
    rosterCodes.concat(locked).forEach(function (c) { inUse[c] = true; });
    const pref = String(preferred || '').trim().toUpperCase();
    const m = pref.match(HIR_EMPCODE_RE);
    let code, note = '';
    if (m && m[1] === prefix && !inUse[pref]) {
      code = pref;
    } else {
      code = hirNewCode_(prefix, [rosterCodes, locked], doj);
      if (pref) note = 'The documents sheet lists Employee ID "' + preferred + '", which ' + (m && m[1] === prefix ? 'is already in use' : 'is not a valid ' + prefix + ' code') + ' -- locked ' + code + ' instead. Please correct that documents row.';
    }
    cell.setValue(code);
    if (!String(sheet.getRange(1, HIR_COL.EMP_CODE).getValue() || '').trim()) sheet.getRange(1, HIR_COL.EMP_CODE).setValue('Employee Code (locked)');
    return { code: code, note: note };
  } finally {
    lock.releaseLock();
  }
}

// For every applicant at 'Hiring Approved':
//  - no locked code yet: attach the code they WOULD get (expectedEmployeeCode) once the joining date is saved. The code is
//    locked by Start Hiring Process (hiringStartHire_) -- no longer when documents complete (2026-10-25).
//  - hiring process started: docsMissing is the one document the Hired gate still needs (the Bio-Data), read from the
//    Documents table by employee code; docsComplete says it is in.
// Deliberately limited to 'Hiring Approved' -- people already Hired have real codes in the roster. allLocked = every
// locked code in column P (any row), so an expected code never collides. A failure here must never stop the dashboard
// loading, so it is swallowed.
function hirAssignEmployeeCodes_(applicants, allLocked) {
  const pending = applicants.filter(function (a) { return a.status === 'Hiring Approved' && (!a.employeeCode || a.hiringStartedAt); });
  if (!pending.length) return;
  try {
    let rosterCodes = null, offerCampuses = null, docs = null;
    pending.forEach(function (a) {
      if (a.employeeCode) {
        docs = docs || hirPortalDocs_();
        const ok = hirBioDataOnFile_(a.employeeCode, docs);
        a.docsComplete = ok; a.docsMissing = ok ? [] : ['Bio-Data'];
        return;
      }
      if (!a.dateOfJoining) return; // no joining date yet -> no code (see HIR_COL.DOJ)
      rosterCodes = rosterCodes || hirRosterCodes_(); offerCampuses = offerCampuses || hirSalaryOfferCampuses_();
      const prefix = HIR_SCHOOL_PREFIX[hirHiringCampus_(a.applicantId, a.branches, offerCampuses)];
      if (prefix) a.expectedEmployeeCode = hirNewCode_(prefix, [rosterCodes, allLocked], a.dateOfJoining);
    });
  } catch (err) {
    Logger.log('hirAssignEmployeeCodes_ skipped: ' + err.message);
  }
}

// action=updatehiringstatus (doPost) -- Principal only, own DISTRICT
// re-checked server-side (defense in depth, same as the client-side
// filter). 2026-09-28, per Uday ("the Principal must get a feeling of a
// win while being able to hire"): 'Hired' is a real Principal click
// again -- gated on hirIsHiringApproved_ (an Owner already approved
// this specific candidate's Salary Offer Approval, after their MD
// Academics interview) PLUS every compulsory document actually being
// on file, same rigor the original Hired-write gate had before this
// whole feature existed. An early, deliberate 'Rejected' stays
// available too, for a candidate a Principal already knows won't
// proceed, before ever reaching a Salary Offer -- unchanged.
function hiringUpdateStatus_(caller, body) {
  const row = parseInt(body.row, 10);
  if (!row || row < 2) throw new Error('Invalid row');
  const status = String(body.status || '').trim();
  // 2026-09-25, per Uday ("not by my clicking"): every rung up to
  // 'Hiring Approved' is derived live from evidence (see
  // hirEffectiveStatus_), not written here at all. A blank status (or
  // any other value, including a stale derived one the client happened
  // to still be holding) means "just save Notes/dates, don't touch
  // Status" -- not an error, since that's the normal case every time
  // someone enters an interview date without also deciding Hired/
  // Rejected in the same click.
  if (status && status !== 'Hired' && status !== 'Rejected') {
    throw new Error('Invalid status');
  }
  // Hiring v2: interview / demo / MD times are Appointments now (hiring-appointments.gs). Only an Owner may
  // still send mdInterviewAt -- it becomes their md booking (direct if they are an MD acceptor).
  const isOwner = (caller.roles || []).indexOf('Owner') !== -1;
  if (body.interviewAt || body.demoAt || (body.mdInterviewAt && !isOwner)) throw new Error('Book it through Appointments');

  const sheet = hirSheet_();
  // allowHired: a Hired candidate's Notes can still be saved, but Hired/Rejected can't be written again (below).
  const branches = hirScopedRow_(caller, sheet, row, true).branches;
  if (status && String(sheet.getRange(row, HIR_COL.STATUS).getValue() || '').trim() === 'Hired') throw new Error('This candidate is already Hired.');

  // Rejected is a terminal exit, not a ladder rung (see HIR_LADDER). 2026-10-22: it needs a reason from
  // HIR_REJECT_REASONS (column S) -- checked here, before anything is written; the note is optional
  // except for "Other". See hirRejectRow_.
  if (status === 'Rejected') hirCheckRejectArgs_(body.rejectReason, body.rejectNote);

  // The campus actually doing the hiring is the CALLER's own campus, not necessarily whichever campus the applicant listed first --
  // a locked Principal browsing their district can act on a candidate who only ticked a sister campus. Owner/ALL has no single
  // campus of their own, so it keeps the branches-parse fallback (first campus mentioned).
  const branchMatch = branches.match(/LMS-(\d)/);
  const applicantCampus = caller.campusId !== 'ALL' ? caller.campusId : (branchMatch ? 'LMS' + branchMatch[1] : caller.campusId);

  if (status === 'Hired') {
    const phone = String(sheet.getRange(row, HIR_COL.PHONE).getValue() || '').trim();
    const missing = [];
    if (!hirIsHiringApproved_(hirApplicantId_(row))) missing.push('an Owner\'s approval of this candidate\'s Salary Offer (after their MD Academics interview)');
    // Still a hard requirement (Uday, 2026-10-25: "do not drop the requisition check"): the campus needs an APPROVED "New/ Backup
    // Position". The message says what to do, because a Principal closing a position can strand an Owner-approved hire (review #5).
    if (!hirApprovalApproved_(applicantCampus, 'New/ Backup Position')) missing.push('an approved "New/ Backup Position" for ' + applicantCampus + ' -- the position may have been closed; ask the Owner to approve a new one (Approvals), then try again');
    if (!hirDojStr_(sheet.getRange(row, HIR_COL.DOJ).getValue())) missing.push('the Date of Joining');
    // 2026-10-22: a report filed in the portal counts as well as the old Google Form; a "done, report later"
    // mark does not -- the paperwork has to catch up before the hire.
    const ev = hirRowEvidence_(sheet, row, phone);
    if (!ev.ir.length && !ev.interviewReports.some(function (r) { return r.submittedAtMs >= ev.since; })) missing.push('the Interview Report');
    if (!ev.ir.length && !ev.demoReports.some(function (r) { return r.submittedAtMs >= ev.since && r.recommendation === 'proceed'; })) missing.push('the Demo Report');
    // 2026-10-25, per Uday: the paperwork gate is the BIO-DATA only, read from the Staff Portal's Documents table by
    // employee code (the Hired gate used to need all 8 documents from the Google-Form sheets, by typed name). The hire
    // must have been through Start Hiring Process: a locked code that is now in the Employee Master. Every other
    // document is the 30-day checklist in the Documents matrix.
    const lockedCode = String(sheet.getRange(row, HIR_COL.EMP_CODE).getValue() || '').trim().toUpperCase();
    if (!lockedCode || hirRosterCodes_().indexOf(lockedCode) === -1) missing.push('Start Hiring Process (adds them to the Employee Master so documents can be uploaded)');
    else if (!hirBioDataOnFile_(lockedCode)) missing.push('the Bio-Data (upload it on the Documents page)');
    if (missing.length) {
      throw new Error('Can\'t mark Hired yet -- still waiting on ' + missing.join('; and ') + '.');
    }
  }

  // Only ever writes for a deliberate Hired/Rejected click -- see the
  // comment above. Everything before that stays derived, so the Status
  // cell itself stays blank until one of those two decisions is made.
  // One lock around the writes; the Hired gate above (hirLockEmployeeCode_ locks itself) stays outside it.
  hirWithLock_(function () {
    // Notes only when the page sent them (a Reject from the Today list doesn't), so they're never blanked by accident.
    if (body.notes !== undefined) sheet.getRange(row, HIR_COL.NOTES).setValue(String(body.notes || ''));
    if (status === 'Hired') sheet.getRange(row, HIR_COL.STATUS).setValue(status);
    if (status === 'Rejected') hirRejectRowCore_(caller, sheet, row, body.rejectReason, body.rejectNote);
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(body.dateOfJoining || ''))) {
      if (sheet.getMaxColumns() < HIR_COL.DOJ) sheet.insertColumnsAfter(sheet.getMaxColumns(), HIR_COL.DOJ - sheet.getMaxColumns());
      // Text format so Sheets keeps 'yyyy-MM-dd' as typed (no date coercion / timezone shift).
      sheet.getRange(row, HIR_COL.DOJ).setNumberFormat('@').setValue(body.dateOfJoining);
      if (!String(sheet.getRange(1, HIR_COL.DOJ).getValue() || '').trim()) sheet.getRange(1, HIR_COL.DOJ).setValue('Date of Joining');
    }
    if (body.offerBreakdown) {
      const j = String(body.offerBreakdown);
      if (hirParseJson_(j) && j.length < 2000) {
        if (sheet.getMaxColumns() < HIR_COL.OFFER_BREAKDOWN) sheet.insertColumnsAfter(sheet.getMaxColumns(), HIR_COL.OFFER_BREAKDOWN - sheet.getMaxColumns());
        sheet.getRange(row, HIR_COL.OFFER_BREAKDOWN).setValue(j);
        if (!String(sheet.getRange(1, HIR_COL.OFFER_BREAKDOWN).getValue() || '').trim()) sheet.getRange(1, HIR_COL.OFFER_BREAKDOWN).setValue('Offer Breakdown (JSON)');
      }
    }
    // Written by the Salary Dashboard module (salary/index.html's "Record
    // as Salary Offer"), same optional-write pattern as the two dates
    // above -- this is what gives 'Salary Offer' the evidence source noted
    // as missing in hirDerivedLadderStage_'s history/comment.
    if (body.salaryOfferAt) {
      const d = new Date(body.salaryOfferAt);
      if (!isNaN(d.getTime())) sheet.getRange(row, HIR_COL.SALARY_OFFER_AT).setValue(d);
    }
    // An Owner's MD time (last, after any Salary Offer above): booked directly if they are an MD acceptor.
    if (body.mdInterviewAt) apptProposeCore_(caller, sheet, { row: row, kind: 'md', start: body.mdInterviewAt });
  });
  return hiringApplicants_(caller);
}

// One row's evidence since its last revival (the Hired gate and the write actions use it).
function hirRowEvidence_(sheet, row, phone) {
  const since = hirMs_(sheet.getRange(row, HIR_COL.REVIVED_AT).getValue());
  const src = { ir: hirIrIndex_(hirIrSheet_().getDataRange().getValues()), interviews: hirByPhone_(hirPortalReports_(HIR_PI_TAB)), demos: hirByPhone_(hirPortalReports_(HIR_PD_TAB)) };
  const ev = hirEvidence_(hirNormalizePhone_(phone), since, src, hirJson_(sheet.getRange(row, HIR_COL.STAGE_MARKS).getValue(), {}));
  ev.since = since;
  return ev;
}

// action=hiringcheckinterviewreport -- looks up the "Interview Reports"
// tab by phone number (the one reliable shared key -- that sheet has no
// applicant-name normalization to trust). Read-only, warns, never blocks.
function hirIrSheet_() {
  const sheet = hirWorkbook_().getSheets().find(function (s) { return s.getSheetId() === HIR_IR_SHEET_GID; });
  if (!sheet) throw new Error('Interview Reports sheet tab not found');
  return sheet;
}
function hiringCheckInterviewReport_(phone, caller) {
  const target = hirNormalizePhone_(phone);
  if (!target) return { found: false };
  const values = hirIrSheet_().getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (caller && !hirSeesBranches_(caller, r[HIR_IR_COL.BRANCH])) continue; // 17 Dec: only the caller's schools' reports
    if (hirNormalizePhone_(r[HIR_IR_COL.PHONE]) === target) {
      return { found: true, remarks: String(r[HIR_IR_COL.REMARKS] || '').trim(), pdf: String(r[HIR_IR_COL.PDF] || '').trim() };
    }
  }
  return { found: false };
}


function hirTrackerSheet_() {
  const sheet = hirWorkbook_().getSheets().find(function (s) { return s.getSheetId() === HIR_TRACKER_SHEET_GID; });
  if (!sheet) throw new Error('Applicant Live Status sheet tab not found');
  return sheet;
}

// action=hiringrefreshtracker (doPost) -- Owner only (manual "Refresh
// Tracker" button in the dashboard, for an instant refresh right after
// approving something). hirRefreshTrackerCore_ below does the real work
// and is ALSO the target of a time-driven trigger (set up directly in
// the Apps Script editor's Triggers page, e.g. every 15 min) so the
// tab stays live for anyone reading the Sheet directly, not just
// whoever last remembered to click the button in the dashboard. A
// trigger invocation has no signed-in caller at all, so the Owner-check
// has to live in this thin wrapper, not in the core function itself.
function hiringRefreshTracker_(caller) {
  if (!callerHasRole_(caller, 'Owner')) throw new Error('Only the Owner can refresh the tracker');
  return hirRefreshTrackerCore_();
}

// Recomputes the "Applicant Live Status" tab from scratch: one row per
// unique applicant (deduped by phone, same rule as hiringApplicants_),
// covering EVERY applicant network-wide regardless of district or
// whether any campus currently has an approved requisition --
// deliberately the UNGATED management view, distinct from the gated
// per-Principal dashboard. Rewrites the whole tab every run rather than
// an incremental upsert -- it's a derived view, not a source of truth,
// so correctness from a clean recompute matters more than preserving
// row identity across runs. Doesn't check documents (HIR_DOC_SHEET_IDS)
// -- that's a per-candidate, on-demand check in the dashboard (6
// separate sheets), too slow to re-run for every applicant on every
// refresh.
function hirRefreshTrackerCore_() {
  const requisitions = hirApprovedRequisitions_('New/ Backup Position');
  const hiringDecisionCampuses = hirApprovedCampuses_('Salary Offer Approval');
  const src = { ir: hirIrIndex_(hirIrSheet_().getDataRange().getValues()), interviews: hirByPhone_(hirPortalReports_(HIR_PI_TAB)),
    demos: hirByPhone_(hirPortalReports_(HIR_PD_TAB)), decisions: hirSalaryOfferDecisions_() };

  const values = hirSheet_().getDataRange().getValues();
  const byPhone = {};
  const order = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (!r[HIR_COL.NAME - 1]) continue;
    const branches = String(r[HIR_COL.BRANCHES - 1] || '').trim();
    const subjects = String(r[HIR_COL.SUBJECTS - 1] || '').trim();
    const phone = hirNormalizePhone_(r[HIR_COL.PHONE - 1]);

    // Every approved requisition (ANY campus, no district/gate limit --
    // this is the network-wide management view) this applicant's
    // branches touch.
    const relevantReqs = [];
    let matchedCampus = '';
    Object.keys(requisitions).forEach(function (c) {
      const campusTag = 'LMS-' + c.replace(/[^0-9]/g, '');
      if (branches.indexOf(campusTag) === -1) return;
      requisitions[c].forEach(function (req) {
        if (hirSubjectsMatch_(req.matchSubjects, subjects)) { relevantReqs.push(req); matchedCampus = c; }
      });
    });

    // Same derivation as hiringApplicants_ -- see hirRowApplicant_.
    const applicant = Object.assign(hirRowApplicant_(r, i, src), { bestRole: '', matchScore: null, matchedCampus: '' });
    if (relevantReqs.length) {
      const scored = hirScoreApplicant_(applicant, relevantReqs);
      applicant.matchScore = scored.total;
      applicant.bestRole = relevantReqs[0].roleLevel + (relevantReqs[0].subjects ? ': ' + relevantReqs[0].subjects : '');
      applicant.matchedCampus = matchedCampus;
    }

    const key = phone || ('row' + applicant.row);
    if (!byPhone[key]) { byPhone[key] = applicant; order.push(key); }
    else { byPhone[key] = hirPreferRow_(applicant, byPhone[key]); } // same one-per-phone rule as the dashboard (hirBuildApplicants_)
  }

  // Approved-requisition matches float to the top (best match score
  // first within that group) -- a sort, not a filter, since "every
  // applicant" stays true either way, just ordered by what's actually
  // actionable right now instead of raw sheet-row order.
  const applicantsSorted = order.map(function (k) { return byPhone[k]; }).sort(function (a, b) {
    const aOk = a.matchedCampus ? 1 : 0;
    const bOk = b.matchedCampus ? 1 : 0;
    if (aOk !== bOk) return bOk - aOk;
    return (b.matchScore || 0) - (a.matchScore || 0);
  });
  const rows = applicantsSorted.map(function (a) {
    return [
      a.applicantId, a.name, a.phone, a.age, a.subjects, a.branches, a.status,
      a.bestRole || '—', a.matchScore != null ? a.matchScore : '—',
      a.matchedCampus ? 'Yes' : 'No',
      a.matchedCampus && hiringDecisionCampuses[a.matchedCampus] ? 'Yes' : 'No',
      // 2026-09-26, per Uday: the actual PDF link, not just Yes/No --
      // irPhones[phone] is now an { pdf, remarks } object (see
      // hirInterviewReportPhones_'s own comment), so this is directly
      // clickable from the tracker sheet instead of requiring a second
      // trip through the Interview Reports tab.
      a.interviewReportPdf,
      a.cv, a.timestamp, new Date().toISOString(),
    ];
  });

  const sheet = hirTrackerSheet_();
  const neededRows = rows.length + 1; // +1 for the header
  if (sheet.getMaxRows() < neededRows) sheet.insertRowsAfter(sheet.getMaxRows(), neededRows - sheet.getMaxRows());
  const clearRows = sheet.getMaxRows() - 1;
  if (clearRows > 0) sheet.getRange(2, 1, clearRows, HIR_TRACKER_HEADERS.length).clearContent();
  if (rows.length) sheet.getRange(2, 1, rows.length, HIR_TRACKER_HEADERS.length).setValues(rows);
  return { success: true, count: rows.length };
}

// ── Documents, read from the portal (2026-10-25, per Uday) ───────────────────────────────────────────────
// The Hired gate no longer reads the six Google-Form sheets by typed NAME. Documents live in the Staff Portal's
// "Documents" table (staff-documents.gs: one row per file -- Uploaded On | Employee Code | Employee Name | School |
// Document Type | Drive Link | ...), so they are read by EMPLOYEE CODE. Only the Bio-Data gates Hired; every other
// document is the 30-day checklist in the Documents matrix (one definition of "compulsory": its per-designation rules).
const HIR_DOC_WORKBOOK_ID = '1PJ2acPOHopbHzzwGes8X4YPWSDBdXnd0zl46zvFCvIg'; // = staff-management-api.gs RESPONSE_WORKBOOK_ID_
const HIR_DOC_TABLE_TAB = 'Documents';
const HIR_BIODATA_TYPE = 'BIODATA + PROFICIENCY'; // = staff-documents.gs DT_.bio
function hirNormCode_(c) { // KUL/13/04/28 and kul/13/04/028 are one code (same rule as sdocNormCode_)
  const p = String(c || '').toUpperCase().replace(/\s+/g, '').split('/');
  if (p.length === 4 && /^\d+$/.test(p[3])) p[3] = ('000' + p[3]).slice(-Math.max(3, p[3].length));
  return p.join('/');
}
// {codeNorm: {docTypeUpper: true}} for every row with a Drive link -- one read, reused for a whole list.
function hirPortalDocs_() {
  const tab = SpreadsheetApp.openById(HIR_DOC_WORKBOOK_ID).getSheetByName(HIR_DOC_TABLE_TAB);
  const out = {};
  if (!tab) return out;
  const rows = tab.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    const code = hirNormCode_(rows[i][1]), type = String(rows[i][4] || '').trim().toUpperCase(), link = String(rows[i][5] || '').trim();
    if (code && type && link) (out[code] = out[code] || {})[type] = true;
  }
  return out;
}
function hirBioDataOnFile_(code, docs) {
  return !!(((docs || hirPortalDocs_())[hirNormCode_(code)] || {})[HIR_BIODATA_TYPE]);
}

// ═══════════════════════════════════════════════════════════════════
// The Principal's day (2026-10-22, per Uday): add an applicant, book interview/demo slots, mark a
// stage done, file the Interview and Demo Reports, reject with a reason, revive. The Fee Clerk does
// the legwork (add, schedule -- main.gs limits them to those two); every decision is the Principal's.
// ═══════════════════════════════════════════════════════════════════
const HIR_SOURCES = ['Walk-in', 'Referral', 'Paper CV', 'Phone call', 'Other'];

function hirElevated_(caller) {
  return (caller.roles || []).some(function (r) { return r === 'Principal' || r === 'Coordinator' || r === 'Owner'; });
}
function hirNeedElevated_(caller) {
  if (!hirElevated_(caller)) throw new Error('Only a Principal, Coordinator or the Owner can do this');
}

// A row the caller may act on: it must name one of the caller's schools. Returns its key cells.
function hirScopedRow_(caller, sheet, rowRaw, allowHired) {
  const row = parseInt(rowRaw, 10);
  if (!row || row < 2 || row > sheet.getLastRow()) throw new Error('Invalid row');
  const branches = String(sheet.getRange(row, HIR_COL.BRANCHES).getValue() || '');
  const vis = hirCallerCampuses_(caller);
  const tags = (branches.match(/LMS-\d/g) || []).map(function (t) { return 'LMS' + t.slice(4); });
  if (vis && !tags.some(function (c) { return vis.indexOf(c) !== -1; })) throw new Error('This applicant did not apply to your school');
  // 2026-10-24: Hired is final -- nothing (booking, shortlisting, reports, rejecting...) may act on a hired candidate.
  if (!allowHired && String(sheet.getRange(row, HIR_COL.STATUS).getValue() || '').trim() === 'Hired') throw new Error('This candidate is already Hired.');
  return { row: row, branches: branches, campus: tags.filter(function (c) { return !vis || vis.indexOf(c) !== -1; })[0] || tags[0] || '',
    name: String(sheet.getRange(row, HIR_COL.NAME).getValue() || '').trim(), phone: hirNormalizePhone_(sheet.getRange(row, HIR_COL.PHONE).getValue()) };
}

function hirGrow_(sheet) {
  if (sheet.getMaxColumns() < HIR_COL.SHORTLISTED_BY) sheet.insertColumnsAfter(sheet.getMaxColumns(), HIR_COL.SHORTLISTED_BY - sheet.getMaxColumns());
}
function hirDateOrThrow_(v, label) {
  const d = new Date(v);
  if (!v || isNaN(d.getTime())) throw new Error('Enter a valid ' + label);
  return d;
}
function hirScoreOrThrow_(v, label) {
  const n = Number(v);
  if (!(n >= 1 && n <= 5 && Math.round(n) === n)) throw new Error(label + ' must be a score from 1 to 5');
  return n;
}
function hirText_(v, max) { return String(v === undefined || v === null ? '' : v).trim().slice(0, max || 1000); }
function hirWithLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// action=hiringaddapplicant -- an applicant who never filled the online form (walk-in, referral, paper CV).
// The phone is the identity: one already on file returns that person instead of adding a second row.
function hiringAddApplicant_(caller, body) {
  const name = hirText_(body.name, 120).replace(/\s+/g, ' ');
  if (!name) throw new Error('Enter the applicant\'s name');
  const phone = hirNormalizePhone_(body.phone);
  if (phone.length !== 10) throw new Error('Enter a 10-digit mobile number');
  const campus = String(body.campusId || '').toUpperCase();
  const vis = hirCallerCampuses_(caller);
  if (!/^LMS[1-6]$/.test(campus) || (vis && vis.indexOf(campus) === -1)) throw new Error('Pick one of your schools');
  if (HIR_SOURCES.indexOf(body.source) === -1) throw new Error('Pick where this applicant came from (source)');
  const sheet = hirSheet_();
  const res = hirWithLock_(function () {
    const values = sheet.getDataRange().getValues();
    for (let i = 1; i < values.length; i++) {
      if (hirNormalizePhone_(values[i][HIR_COL.PHONE - 1]) === phone) {
        // 2026-10-24: only name the existing record (its T-ID) when it is inside the caller's schools -- otherwise an
        // out-of-scope duplicate would leak that a person exists at another school, and which row.
        const tags = (String(values[i][HIR_COL.BRANCHES - 1] || '').match(/LMS-\d/g) || []).map(function (t) { return 'LMS' + t.slice(4); });
        const mine = !vis || tags.some(function (c) { return vis.indexOf(c) !== -1; });
        return { duplicate: true, applicantId: mine ? hirApplicantId_(i + 1) : '' };
      }
    }
    hirGrow_(sheet);
    const r = new Array(HIR_COL.DEMO_AT).fill('');
    r[HIR_COL.TIMESTAMP - 1] = new Date();
    r[HIR_COL.NAME - 1] = name;
    r[HIR_COL.PHONE - 1] = phone;
    r[HIR_COL.AGE - 1] = hirText_(body.age, 10);
    r[HIR_COL.SUBJECTS - 1] = hirText_(body.subjects, 300);
    r[HIR_COL.BRANCHES - 1] = 'LMS-' + campus.slice(3);
    r[HIR_COL.QUALIFICATION - 1] = hirText_(body.qualification, 200);
    r[HIR_COL.BED - 1] = hirText_(body.bed, 100);
    r[HIR_COL.GENDER - 1] = hirText_(body.gender, 20);
    r[HIR_COL.CV - 1] = hirText_(body.cv, 500);
    r[HIR_COL.NOTES - 1] = hirText_(body.notes, 500);
    r[HIR_COL.SOURCE - 1] = body.source;
    r[HIR_COL.ADDED_BY - 1] = caller.email;
    const at = sheet.getLastRow() + 1;
    sheet.getRange(at, 1, 1, r.length).setValues([r]);
    return { duplicate: false, applicantId: hirApplicantId_(at) };
  });
  return Object.assign(hiringApplicants_(caller), res);
}

// action=hiringschedule -- hiring v2: a thin wrapper over Appointments (hiring-appointments.gs). A Principal
// books directly, anyone else proposes; clear cancels that kind's open or accepted appointment. Fee Clerks
// use apptpropose instead (main.gs).
function hiringSchedule_(caller, body) {
  const sheet = hirSheet_();
  hirWithLock_(function () {
    const r = hirScopedRow_(caller, sheet, body.row);
    if (body.clear === 'interview' || body.clear === 'demo') {
      // Only the person's rows inside the caller's scope (checked up front, so an out-of-scope duplicate row
      // can't throw after some cancels were written).
      const inScope = function (a) { try { hirScopedRow_(caller, sheet, a.row); return true; } catch (e) { return false; } };
      const hits = apptForPerson_(apptAll_(), r.row, r.phone)
        .filter(function (a) { return a.kind === body.clear && (a.status === 'proposed' || (a.status === 'accepted' && hirMs_(a.start) > Date.now())) && inScope(a); }); // past accepted = history
      if (!hits.length) throw new Error('Nothing booked to clear');
      hits.forEach(function (a) { apptCancelCore_(caller, a, 'cleared'); });
    }
    if (body.interviewAt) apptProposeCore_(caller, sheet, { row: r.row, kind: 'interview', start: body.interviewAt });
    if (body.demoAt) apptProposeCore_(caller, sheet, { row: r.row, kind: 'demo', start: body.demoAt });
  });
  return hiringApplicants_(caller);
}

function hirSetMark_(sheet, row, stage, caller) {
  const marks = hirJson_(sheet.getRange(row, HIR_COL.STAGE_MARKS).getValue(), {});
  marks[stage] = { at: new Date().toISOString(), by: caller.email };
  sheet.getRange(row, HIR_COL.STAGE_MARKS).setValue(JSON.stringify(marks));
}

// action=hiringmarkstage -- "interview done / demo done, report later". The rung moves now; the row
// shows "report pending" until the report is filed (and Hired waits for it).
function hiringMarkStage_(caller, body) {
  hirNeedElevated_(caller);
  const sheet = hirSheet_();
  const r = hirScopedRow_(caller, sheet, body.row);
  if (body.stage !== 'interview' && body.stage !== 'demo') throw new Error('Invalid stage');
  hirGrow_(sheet);
  if (body.stage === 'interview') {
    if (!sheet.getRange(r.row, HIR_COL.INTERVIEW_AT).getValue()) sheet.getRange(r.row, HIR_COL.INTERVIEW_AT).setValue(new Date());
  } else if (!hirRowEvidence_(sheet, r.row, r.phone).interview) {
    throw new Error('Mark the interview done (or file its report) before the demo');
  }
  hirSetMark_(sheet, r.row, body.stage, caller);
  return hiringApplicants_(caller);
}

// ── Walk-through extras (Uday, 31 Oct; "yes" 2 Nov) ─────────────────
// (b) the candidate details a form-less applicant often lacks, and their columns.
const HIR_DETAIL_KEYS = ['qualification', 'bed', 'age', 'gender', 'cv'];
const HIR_DETAIL_COL = { qualification: HIR_COL.QUALIFICATION, bed: HIR_COL.BED, age: HIR_COL.AGE, gender: HIR_COL.GENDER, cv: HIR_COL.CV };
// a typed value as a cell: trimmed, capped, and never read as a formula
function hirCellText_(v, max) { return hirText_(v, max).replace(/^([=+\-@])/, "'$1"); }

// action=hiringupdatedetails {row, qualification?, bed?, age?, gender?, cv?} -- elevated, own district. Writes only the
// fields sent non-empty; the CV must be a link.
function hiringUpdateDetails_(caller, body) {
  hirNeedElevated_(caller);
  const sheet = hirSheet_();
  const r = hirScopedRow_(caller, sheet, body.row, true);
  const vals = {};
  HIR_DETAIL_KEYS.forEach(function (k) { const v = hirCellText_(body[k], k === 'qualification' ? 200 : k === 'cv' ? 500 : 40); if (v) vals[k] = v; });
  if (vals.cv && !/^https?:\/\//i.test(vals.cv)) throw new Error('The CV must be a link (https://...)');
  if (!Object.keys(vals).length) throw new Error('Fill in at least one detail');
  hirWithLock_(function () { Object.keys(vals).forEach(function (k) { sheet.getRange(r.row, HIR_DETAIL_COL[k]).setValue(vals[k]); }); });
  return hiringApplicants_(caller);
}

// (c) a possible duplicate: same name, different phone. Names compare as letters only, any case or spacing.
function hirNameKey_(name) { return String(name || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim(); }

// action=hiringdupsettle {row, otherRow, same} -- elevated, both rows in the caller's district.
//   same=false: "not the same person", remembered on both rows (stage marks notDup) so the flag stops.
//   same=true:  keep `row`; it takes any detail it lacks from the other, and the other is filed as Rejected
//               "Duplicate entry", with its open appointments cancelled like any reject. Revive brings it back as a new
//               round (progress reset), so the page offers to keep the one further along. Refused if the other is
//               already Rejected (its reason stays) or shares the phone.
function hiringDupSettle_(caller, body) {
  hirNeedElevated_(caller);
  const sheet = hirSheet_();
  const keep = hirScopedRow_(caller, sheet, body.row, true), other = hirScopedRow_(caller, sheet, body.otherRow, !body.same);
  if (keep.row === other.row || (keep.phone && keep.phone === other.phone)) throw new Error('Pick two different candidates');
  if (hirNameKey_(keep.name) !== hirNameKey_(other.name)) throw new Error('These two candidates do not share a name');
  // an already-Rejected row keeps its own reason: nothing to file (review, 2 Nov)
  if (body.same && String(sheet.getRange(other.row, HIR_COL.STATUS).getValue() || '').trim() === 'Rejected') throw new Error(hirApplicantId_(other.row) + ' is already Rejected; there is nothing to file');
  hirWithLock_(function () {
    hirGrow_(sheet);
    if (!body.same) {
      [[keep.row, other.row], [other.row, keep.row]].forEach(function (p) {
        const marks = hirJson_(sheet.getRange(p[0], HIR_COL.STAGE_MARKS).getValue(), {});
        const list = Array.isArray(marks.notDup) ? marks.notDup : [];
        if (list.indexOf(hirApplicantId_(p[1])) === -1) list.push(hirApplicantId_(p[1]));
        marks.notDup = list;
        sheet.getRange(p[0], HIR_COL.STAGE_MARKS).setValue(JSON.stringify(marks));
      });
      return;
    }
    HIR_DETAIL_KEYS.forEach(function (k) {
      const c = HIR_DETAIL_COL[k], v = sheet.getRange(other.row, c).getValue();
      // copied as text: a cell reading "=..." must not come back as a live formula
      if (!String(sheet.getRange(keep.row, c).getValue() || '').trim() && String(v || '').trim()) sheet.getRange(keep.row, c).setValue(typeof v === 'string' ? hirCellText_(v, 500) : v);
    });
    hirRejectRowCore_(caller, sheet, other.row, 'Duplicate entry', 'same person as ' + hirApplicantId_(keep.row), true);
  });
  return hiringApplicants_(caller);
}

// Throws unless reason is one of HIR_REJECT_REASONS (and "Other" has a note). Run BEFORE anything is
// written, so a refused reject never leaves a half-saved report behind.
function hirCheckRejectArgs_(reason, note, allowDuplicate) {
  const hit = HIR_REJECT_REASONS.filter(function (x) { return x.label === reason && (x.group !== 'duplicate' || allowDuplicate); })[0];
  if (!hit) throw new Error('Pick a reason for rejecting this candidate');
  if (hit.group === 'other' && !hirText_(note, 500)) throw new Error('Add a note saying why (reason: Other)');
  return hit;
}

// Every row for the same person (same phone) as `row` -- a decision applies to all of them, since the
// dashboard shows one row per phone and the reports are shared by phone. Always includes `row` itself.
function hirSamePhoneRows_(sheet, row) {
  const phone = hirNormalizePhone_(sheet.getRange(row, HIR_COL.PHONE).getValue());
  if (!phone) return [row];
  const v = sheet.getDataRange().getValues(), out = [];
  for (let i = 1; i < v.length; i++) if (i + 1 === row || hirNormalizePhone_(v[i][HIR_COL.PHONE - 1]) === phone) out.push(i + 1);
  return out;
}

// Reject with one of HIR_REJECT_REASONS on every row of this person (Hired rows excepted); the note
// goes into this row's Notes (required for "Other").
// Lock-free core (call it from inside an entry point's lock); hirRejectRow_ is the locking wrapper.
function hirRejectRow_(caller, sheet, row, reason, note) {
  hirWithLock_(function () { hirRejectRowCore_(caller, sheet, row, reason, note); });
}
function hirRejectRowCore_(caller, sheet, row, reason, note, allowDuplicate) {
  hirCheckRejectArgs_(reason, note, allowDuplicate);
  note = hirText_(note, 500);
  hirGrow_(sheet);
  hirSamePhoneRows_(sheet, row).forEach(function (r) {
    if (r !== row && String(sheet.getRange(r, HIR_COL.STATUS).getValue()) === 'Hired') return;
    sheet.getRange(r, HIR_COL.STATUS).setValue('Rejected');
    sheet.getRange(r, HIR_COL.REJECT_REASON).setValue(reason);
  });
  if (note) {
    const prev = String(sheet.getRange(row, HIR_COL.NOTES).getValue() || '');
    sheet.getRange(row, HIR_COL.NOTES).setValue((prev ? prev + ' | ' : '') + 'Rejected: ' + note);
  }
  apptCancelForRejectCore_(sheet, row); // open proposals and future accepted appointments
}

function hirAppendReport_(tab, headers, obj) {
  hirWithLock_(function () { hirAppendReportCore_(tab, headers, obj); });
}
function hirAppendReportCore_(tab, headers, obj) {
  const sh = hirPortalTab_(tab, headers, true);
  sh.appendRow(headers.map(function (h) { return obj.hasOwnProperty(h) ? obj[h] : ''; }));
}
function hirReportBase_(caller, sheet, r) {
  return { 'Report ID': 'rep-' + new Date().getTime() + '-' + Math.floor(Math.random() * 1000), 'Applicant ID': hirApplicantId_(r.row),
    'Row': r.row, 'Name': r.name, 'Phone': r.phone, 'Campus': r.campus, 'Submitted By': caller.email, 'Submitted At': new Date(),
    'Entered By Role': hirElevated_(caller) ? 'principal' : 'clerk' }; // spec: principal|clerk
}

// The "Teacher Interview Report" page of the paper form, validated into a report row (no writes). Confidence and
// English (1-5) and at least one capability score are required (the paper's marks were usually left blank).
// Shared by hiringsubmitinterview and hiringuploadreport. Returns {report, at}.
function hirInterviewRecord_(caller, sheet, r, body) {
  const date = hirDateOrThrow_(body.interviewDate, 'interview date');
  const confidence = hirScoreOrThrow_(body.confidence, 'Confidence');
  const english = hirScoreOrThrow_(body.english, 'English');
  const cap = {};
  let scored = 0;
  Object.keys(body.capability || {}).slice(0, 5).forEach(function (subject) {
    const row = body.capability[subject] || {};
    Object.keys(row).forEach(function (cls) {
      if (row[cls] === '' || row[cls] === null || row[cls] === undefined) return;
      (cap[hirText_(subject, 60)] = cap[hirText_(subject, 60)] || {})[hirText_(cls, 5)] = hirScoreOrThrow_(row[cls], subject + ' ' + cls);
      scored++;
    });
  });
  if (!scored) throw new Error('Give at least one capability score (subject x class, 1 to 5)');
  if (['proceed', 'reject'].indexOf(body.recommendation) === -1) throw new Error('Pick a recommendation');
  if (body.recommendation === 'reject') hirCheckRejectArgs_(body.rejectReason, body.rejectNote);
  const e = body.experience || {};
  const report = Object.assign(hirReportBase_(caller, sheet, r), {
    'Position': hirText_(body.position, 120), 'Interview Date': date, 'Confidence': confidence, 'English': english,
    'Capability (JSON)': JSON.stringify(cap), 'Spouse / family occupation': hirText_(body.spouseOccupation), 'Family support': hirText_(body.familySupport),
    'Qualification remarks': hirText_(body.qualificationRemarks), 'Other skills': hirText_(body.otherSkills),
    'Experience (JSON)': JSON.stringify({ school: hirText_(e.school, 120), periods: hirText_(e.periods, 20), timing: hirText_(e.timing, 60),
      extraWork: hirText_(e.extraWork, 200), classes: hirText_(e.classes, 120), subjects: hirText_(e.subjects, 120), lastSalary: hirText_(e.lastSalary, 30) }),
    'Commitment': hirText_(body.commitment, 60), 'Expected salary': hirText_(body.expectedSalary, 30),
    'Strengths': hirText_(body.strengths), 'Weaknesses': hirText_(body.weaknesses), 'Remarks': hirText_(body.remarks), 'Recommendation': body.recommendation,
  });
  return { report: report, at: date, next: null };
}
// Interview evidence only (a walk-in seen on the spot); never shows on Today, which reads accepted appointments.
function hirStampInterviewAtCore_(sheet, row, date) {
  hirGrow_(sheet);
  if (!sheet.getRange(row, HIR_COL.INTERVIEW_AT).getValue()) sheet.getRange(row, HIR_COL.INTERVIEW_AT).setValue(date);
}

// action=hiringsubmitinterview
function hiringSubmitInterview_(caller, body) {
  hirNeedElevated_(caller);
  const sheet = hirSheet_();
  const r = hirScopedRow_(caller, sheet, body.row);
  const rec = hirInterviewRecord_(caller, sheet, r, body);
  hirWithLock_(function () {
    hirAppendReportCore_(HIR_PI_TAB, HIR_PI_HEADERS, rec.report);
    hirStampInterviewAtCore_(sheet, r.row, rec.at);
    if (body.recommendation === 'reject') hirRejectRowCore_(caller, sheet, r.row, body.rejectReason, body.rejectNote);
  });
  return hiringApplicants_(caller);
}

// The "Demo Classes" page: 8 scores + Student Feedback, all 1-5, total /45, validated into a report row (no
// writes). 'proceed' moves to Demo Done; 'another' keeps them at Interview Done, with an optional next demo
// time (`next`). Shared by hiringsubmitdemo and hiringuploadreport. Returns {report, at, next}.
const HIR_DEMO_SCORES = [['pedagogy', 'Pedagogy'], ['content', 'Content'], ['interaction', 'Student Interaction'], ['response', 'Student Response'],
  ['management', 'Classroom Management'], ['clarity', 'Clarity & Audibility'], ['relatable', 'Makes Subject Relatable'], ['aids', 'Use of Teaching Aids']];
function hirDemoRecord_(caller, sheet, r, body) {
  const date = hirDateOrThrow_(body.demoDate, 'demo date');
  const obj = hirReportBase_(caller, sheet, r);
  let total = 0;
  HIR_DEMO_SCORES.forEach(function (k) { obj[k[1]] = hirScoreOrThrow_((body.scores || {})[k[0]], k[1]); total += obj[k[1]]; });
  obj['Student Feedback'] = hirScoreOrThrow_(body.studentFeedback, 'Student Feedback');
  total += obj['Student Feedback'];
  if (['proceed', 'another', 'reject'].indexOf(body.recommendation) === -1) throw new Error('Pick a recommendation');
  if (body.recommendation === 'reject') hirCheckRejectArgs_(body.rejectReason, body.rejectNote);
  const next = body.recommendation === 'another' && body.nextDemoAt ? hirDateOrThrow_(body.nextDemoAt, 'next demo date') : null;
  Object.assign(obj, { 'Demo Date': date, 'Class': hirText_(body.class, 20), 'Subject': hirText_(body.subject, 60), 'Total /45': total,
    'Strengths': hirText_(body.strengths), 'Areas to improve': hirText_(body.improve), 'Remarks': hirText_(body.remarks), 'Recommendation': body.recommendation });
  return { report: obj, at: date, next: next };
}

// action=hiringsubmitdemo
function hiringSubmitDemo_(caller, body) {
  hirNeedElevated_(caller);
  const sheet = hirSheet_();
  const r = hirScopedRow_(caller, sheet, body.row);
  const rec = hirDemoRecord_(caller, sheet, r, body);
  hirWithLock_(function () {
    // The next demo goes through Appointments (a Principal books it, anyone else proposes) -- first, so a
    // refused booking leaves no half-saved report.
    if (rec.next) apptProposeCore_(caller, sheet, { row: r.row, kind: 'demo', start: rec.next });
    hirAppendReportCore_(HIR_PD_TAB, HIR_PD_HEADERS, rec.report);
    if (body.recommendation === 'reject') hirRejectRowCore_(caller, sheet, r.row, body.rejectReason, body.rejectNote);
  });
  return hiringApplicants_(caller);
}

// ── Scanned reports (hiring v2): the Fee Clerk (or anyone elevated) uploads a scan of the handwritten Interview /
// Demo Report and types its contents in -- the same fields and checks as the portal forms. The scan goes to the
// Drive folder in Script Property HIR_SCAN_FOLDER_ID (see hirSetupScans), one subfolder per campus.
const HIR_SCAN_MAX_BYTES = 7 * 1024 * 1024;
const HIR_SCAN_TYPES = [ // magic bytes, unsigned
  { ext: 'pdf', mime: 'application/pdf', magic: [0x25, 0x50, 0x44, 0x46] },
  { ext: 'jpg', mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  { ext: 'png', mime: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
];
// The decoded scan and its type, or throws. Utilities.base64Decode returns SIGNED bytes, hence b & 0xff.
function hirScanFile_(file) {
  const b64 = String((file && file.base64) || '').replace(/^data:[^,]*,/, '');
  let bytes = [];
  try { if (b64) bytes = Utilities.base64Decode(b64); } catch (e) { bytes = []; }
  const type = HIR_SCAN_TYPES.filter(function (t) { return t.magic.every(function (m, i) { return bytes.length > i && (bytes[i] & 0xff) === m; }); })[0];
  if (!type) throw new Error('The scan must be a PDF, JPG or PNG file');
  if (bytes.length > HIR_SCAN_MAX_BYTES) throw new Error('The scan is larger than 7 MB -- scan at a lower resolution, or as a PDF');
  return { bytes: bytes, type: type };
}
// Save the scan as "<T-id> <Name> <kind> <yyyy-mm-dd>.<ext>" in the campus subfolder, viewable by anyone at the
// domain with the link (Principals and Owners open it from the portal). Returns the Drive file.
function hirSaveScan_(scan, r, kind, date) {
  const rootId = PropertiesService.getScriptProperties().getProperty('HIR_SCAN_FOLDER_ID');
  if (!rootId) throw new Error('The hiring scans folder is not set up yet -- ask the admin to run hirSetupScans');
  const root = DriveApp.getFolderById(rootId);
  const sub = String(r.campus || 'Other');
  const it = root.getFoldersByName(sub);
  const folder = it.hasNext() ? it.next() : root.createFolder(sub);
  const name = [hirApplicantId_(r.row), r.name, kind, Utilities.formatDate(date, Session.getScriptTimeZone(), 'yyyy-MM-dd')].join(' ') + '.' + scan.type.ext;
  const file = folder.createFile(Utilities.newBlob(scan.bytes, scan.type.mime, name));
  try { file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { hirTrashScan_(file); throw e; }
  return file;
}
function hirTrashScan_(file) {
  try { file.setTrashed(true); } catch (e) { Logger.log('hiring scan trash: ' + e.message); }
}

// action=hiringuploadreport {row, kind:'interview'|'demo', file:{name, mime, base64}, ...the submit form's fields}.
// Elevated: exactly what the submit action does. A Fee Clerk never decides: 'reject' only sets
// rejectPending in the Stage Marks (a Principal confirms it, hiringconfirmreject), and 'another' + nextDemoAt
// only proposes. No shortlist check: a walk-in can be interviewed on the spot.
function hiringUploadReport_(caller, body) {
  const kind = String(body.kind || '');
  if (kind !== 'interview' && kind !== 'demo') throw new Error('Pick interview or demo for the report');
  const sheet = hirSheet_();
  const r = hirScopedRow_(caller, sheet, body.row);
  const rec = (kind === 'interview' ? hirInterviewRecord_ : hirDemoRecord_)(caller, sheet, r, body);
  const scan = hirScanFile_(body.file);
  const elevated = hirElevated_(caller);
  const reject = body.recommendation === 'reject';
  // The Drive write (up to 7 MB) happens before the lock, and before anything is written: if it fails, nothing is.
  // If anything under the lock throws, the saved file is trashed, so no orphan scan is left behind.
  const file = hirSaveScan_(scan, r, kind, rec.at);
  rec.report['Scan Link'] = file.getUrl();
  try {
    hirWithLock_(function () {
      if (rec.next) apptProposeCore_(caller, sheet, { row: r.row, kind: 'demo', start: rec.next }); // first: a refusal writes nothing
      if (kind === 'interview') {
        hirAppendReportCore_(HIR_PI_TAB, HIR_PI_HEADERS, rec.report);
        hirStampInterviewAtCore_(sheet, r.row, rec.at);
      } else {
        hirAppendReportCore_(HIR_PD_TAB, HIR_PD_HEADERS, rec.report);
      }
      if (reject && elevated) hirRejectRowCore_(caller, sheet, r.row, body.rejectReason, body.rejectNote);
      else if (reject) {
        hirGrow_(sheet);
        const marks = hirJson_(sheet.getRange(r.row, HIR_COL.STAGE_MARKS).getValue(), {});
        marks.rejectPending = { reason: body.rejectReason, note: hirText_(body.rejectNote, 500), kind: kind, reportId: rec.report['Report ID'],
          by: caller.email, at: new Date().toISOString() };
        sheet.getRange(r.row, HIR_COL.STAGE_MARKS).setValue(JSON.stringify(marks));
      }
    });
  } catch (e) { hirTrashScan_(file); throw e; }
  return hiringApplicants_(caller);
}

// action=hiringconfirmreject {row, confirm} -- a Principal settles a Fee Clerk's "reject": confirm rejects with the
// clerk's reason and note; otherwise the pending flag is just dropped. Either way it's cleared.
function hiringConfirmReject_(caller, body) {
  hirNeedElevated_(caller);
  const sheet = hirSheet_();
  const r = hirScopedRow_(caller, sheet, body.row);
  hirWithLock_(function () {
    hirGrow_(sheet);
    const marks = hirJson_(sheet.getRange(r.row, HIR_COL.STAGE_MARKS).getValue(), {});
    const p = marks.rejectPending;
    if (!p) throw new Error('No rejection is pending for this applicant');
    if (body.confirm) hirRejectRowCore_(caller, sheet, r.row, p.reason, p.note);
    delete marks.rejectPending;
    sheet.getRange(r.row, HIR_COL.STAGE_MARKS).setValue(JSON.stringify(marks));
  });
  return hiringApplicants_(caller);
}

// "LMCS Employee Roster Proxy" web app (apps-script/staff-management-api.gs) -- the same URL payroll.gs uses.
const HIR_ROSTER_WEB_URL = 'https://script.google.com/macros/s/AKfycbyHiaZY_iWK2VTKKFJcCsBNnIbUndJYUSjnPkxvJ-dYavaihiul2xBJuJohPRsP9Spf/exec';

// action=hiringstarthire {row, role} -- 2026-10-23, per Uday: at Joining & Documents the Principal presses "Start Hiring
// Process". It locks the employee code (from the saved Date of Joining), adds the hire to the Employee Master through the Roster
// Proxy's 'starthire' (so the Staff Portal's Documents page lists them for the Fee Clerk), and stamps the start time. Safe to
// repeat: the code lock and the roster add are both idempotent. Needs the Owner's approval and a saved joining date.
function hiringStartHire_(caller, body) {
  hirNeedElevated_(caller);
  const sheet = hirSheet_();
  const r = hirScopedRow_(caller, sheet, body.row);
  const applicantId = hirApplicantId_(r.row);
  if (!hirIsHiringApproved_(applicantId)) throw new Error('The Owner has not approved hiring this candidate yet.');
  const doj = hirDojStr_(sheet.getRange(r.row, HIR_COL.DOJ).getValue());
  if (!doj) throw new Error('Save the Date of Joining first.');
  const campus = hirHiringCampus_(applicantId, r.branches, hirSalaryOfferCampuses_());
  const prefix = HIR_SCHOOL_PREFIX[campus];
  if (!prefix) throw new Error('Could not work out which school is hiring this candidate.');
  const locked = hirLockEmployeeCode_(sheet, r.row, prefix, '', hirRosterCodes_(), doj);
  if (!locked) throw new Error('Another save is in progress -- try again in a moment.');
  const url = HIR_ROSTER_WEB_URL + '?action=starthire&idToken=' + encodeURIComponent(body.idToken || '') +
    '&data=' + encodeURIComponent(JSON.stringify({ applicantId: applicantId, school: campus, role: String(body.role || '').slice(0, 120) }));
  let res;
  try { res = JSON.parse(UrlFetchApp.fetch(url, { muteHttpExceptions: true }).getContentText()); }
  catch (err) { throw new Error('Could not reach the Staff Roster to add the employee -- try again.'); }
  if (!res || !res.success) throw new Error('Could not add the employee to the Staff Roster: ' + ((res && res.error) || 'unknown error'));
  if (sheet.getMaxColumns() < HIR_COL.HIRING_STARTED_AT) sheet.insertColumnsAfter(sheet.getMaxColumns(), HIR_COL.HIRING_STARTED_AT - sheet.getMaxColumns());
  const cell = sheet.getRange(r.row, HIR_COL.HIRING_STARTED_AT);
  if (!cell.getValue()) cell.setValue(new Date());
  if (!String(sheet.getRange(1, HIR_COL.HIRING_STARTED_AT).getValue() || '').trim()) sheet.getRange(1, HIR_COL.HIRING_STARTED_AT).setValue('Hiring Process Started At');
  const out = hiringApplicants_(caller);
  out.employeeCode = res.employeeCode || locked.code;
  return out;
}

// Editor-run, once: creates the "Hiring scans" Drive folder and stores its id in HIR_SCAN_FOLDER_ID (kept if set).
function hirSetupScans() {
  const props = PropertiesService.getScriptProperties();
  const have = props.getProperty('HIR_SCAN_FOLDER_ID');
  if (have) { Logger.log('HIR_SCAN_FOLDER_ID already set: ' + have); return have; }
  const id = DriveApp.createFolder('Hiring scans').getId();
  props.setProperty('HIR_SCAN_FOLDER_ID', id);
  Logger.log('Created "Hiring scans" (' + id + ') and set HIR_SCAN_FOLDER_ID');
  return id;
}

// action=hiringrevive -- bring back a rejected candidate as a fresh interview. Everything from the old
// round goes into History; anything dated before Revived At stops counting (see hirEvidence_).
function hiringRevive_(caller, body) {
  hirNeedElevated_(caller);
  const note = hirText_(body.note, 500);
  const sheet = hirSheet_();
  const r = hirScopedRow_(caller, sheet, body.row);
  hirWithLock_(function () {
    const get = function (col) { return sheet.getRange(r.row, col).getValue(); };
    const applicantId = hirApplicantId_(r.row);
    // Rejected = stored by a Principal, or derived: the Owner declined the Salary Offer Approval after the MD interview.
    const dec = get(HIR_COL.MD_INTERVIEW_AT) ? hirSalaryOfferDecisions_()[applicantId] : null;
    const ownerDeclined = !!dec && dec.status === APR_STATUS.REJECTED && dec.decidedAtMs >= hirMs_(get(HIR_COL.REVIVED_AT));
    if (String(get(HIR_COL.STATUS)) !== 'Rejected' && !ownerDeclined) throw new Error('Only a Rejected candidate can be revived');
    if (!note) throw new Error('Add a note saying why they are being revived');
    const history = hirJson_(get(HIR_COL.HISTORY), []);
    const iso = function (col) { return hirSafeISO_(get(col)); };
    history.push({ round: history.length + 1, interviewAt: iso(HIR_COL.INTERVIEW_AT), demoAt: iso(HIR_COL.DEMO_AT), mdInterviewAt: iso(HIR_COL.MD_INTERVIEW_AT),
      salaryOfferAt: iso(HIR_COL.SALARY_OFFER_AT), rejectReason: String(get(HIR_COL.REJECT_REASON) || '') || (ownerDeclined ? 'Salary offer not approved' : ''),
      notes: String(get(HIR_COL.NOTES) || ''), revivedBy: caller.email, revivedAt: new Date().toISOString(), reviveNote: note });
    hirGrow_(sheet);
    const now = new Date();
    // Every row of this person starts the new round together (see hirSamePhoneRows_), or a duplicate row
    // would carry the old round's evidence and outrank the revived one.
    hirSamePhoneRows_(sheet, r.row).forEach(function (row) {
      if (row !== r.row && String(sheet.getRange(row, HIR_COL.STATUS).getValue()) === 'Hired') return;
      [HIR_COL.STATUS, HIR_COL.REJECT_REASON, HIR_COL.INTERVIEW_AT, HIR_COL.MD_INTERVIEW_AT, HIR_COL.SALARY_OFFER_AT, HIR_COL.DOJ,
        HIR_COL.OFFER_BREAKDOWN, HIR_COL.STAGE_MARKS, HIR_COL.DEMO_AT, HIR_COL.SHORTLISTED_AT, HIR_COL.SHORTLISTED_BY].forEach(function (col) { sheet.getRange(row, col).setValue(''); });
      sheet.getRange(row, HIR_COL.HISTORY).setValue(JSON.stringify(history));
      sheet.getRange(row, HIR_COL.REVIVED_AT).setValue(now);
    });
    sheet.getRange(r.row, HIR_COL.NOTES).setValue('Revived (round ' + (history.length + 1) + '): ' + note);
    apptCancelAllForCore_(sheet, r.row, 'revived');
  });
  // Outside the lock: building the list takes the script lock itself (walk-in backfill, employee codes).
  return hiringApplicants_(caller);
}

// Write (or clear, caller null) the shortlist stamp, labelling columns Z/AA on first use. Lock-free.
function hirStampShortlist_(sheet, row, caller) {
  hirGrow_(sheet);
  if (!String(sheet.getRange(1, HIR_COL.SHORTLISTED_AT).getValue() || '').trim()) sheet.getRange(1, HIR_COL.SHORTLISTED_AT).setValue('Shortlisted At');
  if (!String(sheet.getRange(1, HIR_COL.SHORTLISTED_BY).getValue() || '').trim()) sheet.getRange(1, HIR_COL.SHORTLISTED_BY).setValue('Shortlisted By');
  sheet.getRange(row, HIR_COL.SHORTLISTED_AT).setValue(caller ? new Date() : '');
  sheet.getRange(row, HIR_COL.SHORTLISTED_BY).setValue(caller ? caller.email : '');
}

// action=hiringshortlist -- the Principal's call to take a CV forward ({row, on}). Off clears the stamp: refused
// while an appointment is accepted, and it cancels the person's open proposals.
function hiringShortlist_(caller, body) {
  hirNeedElevated_(caller);
  const sheet = hirSheet_();
  const r = hirScopedRow_(caller, sheet, body.row);
  hirWithLock_(function () {
    if (!body.on) {
      const mine = apptForPerson_(apptAll_(), r.row, r.phone);
      if (mine.some(function (a) { return a.status === 'accepted'; })) throw new Error('This applicant is already scheduled -- cancel the appointment first');
      mine.filter(function (a) { return a.status === 'proposed'; }).forEach(function (a) { apptEnd_(a, caller.email, 'un-shortlisted', sheet); });
    }
    hirStampShortlist_(sheet, r.row, body.on ? caller : null);
  });
  // Outside the lock: building the list takes the script lock itself.
  return hiringApplicants_(caller);
}
