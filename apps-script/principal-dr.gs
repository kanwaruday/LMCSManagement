// ═══════════════════════════════════════════════════════════════════
// Principal DR — the principal's own daily operational report (the
// "Principal DR" tab). One concern-specific file inside the single
// "LMCS Principal's Daily Reporting Backend" project -- see main.gs's
// header for the full project layout and naming convention. doGet AND
// doPost (and the shared auth/JSON helpers) live in main.gs; this file
// only implements what's specific to Principal DR, called from there.
// Reads go through doGet (?action=...); writes (Submit, Planned
// Activities CRUD) go through doPost as a JSON body, since Apps Script
// Web Apps don't implement doOptions and a JSON-Content-Type POST would
// trigger a CORS preflight that fails -- see the frontend's pdrPost_()
// comment for the full reasoning.
//
// ── INCIDENT (2026-09-02): a real submission got silently corrupted ──
// Uday submitted a real Daily Report for LMS2, 1 Sept 2026 (typed as
// "01/09/26", dd/mm/yy, matching every other date field on this page).
// The next working day, the "Tasks for Tomorrow" suggestions from that
// report never appeared. Root cause: the Sheet's Timestamp column
// proved its locale/default date format is US-style (month-first) --
// a plain string like "01/09/26" that LOOKS like a date is exactly the
// kind of value Google Sheets auto-converts into a real Date cell on
// write, and under a month-first locale it reads "01/09/26" as
// 9 Jan 2026, not 1 Sept 2026 -- silently wrong data, not a crash.
// Even where that mis-parse doesn't occur, the resulting cell becomes
// an actual Date object instead of the plain string this code wrote,
// so a naive `String(cell) === dateStr` comparison breaks anyway (a
// Date's String() is a verbose timestamp, never "dd/mm/yy").
//
// Fix, both layers: (1) every date this file stores switched from
// "dd/mm/yy" to ISO "yyyy-mm-dd" (pdrParseISO_/pdrFormatISO_) --
// unambiguous under ANY locale even if a cell still gets auto-
// converted; (2) every date READ goes through pdrCellDateToISO_(),
// which normalizes whichever type ended up in the cell (string or
// Date) to a canonical ISO string before comparing -- never a raw
// String(cell) comparison again; (3) every date WRITE forces the
// target cell's number format to Plain Text ('@') right before
// setValue, so Sheets stops auto-converting it at all going forward.
// Run pdrEnsureDateColumnsPlainText() once after deploying this to
// also fix the columns' default format for future manual edits.
// The one real corrupted row from this incident needs deleting/
// resubmitting by hand -- it can't be un-corrupted from here.
//
// Implemented so far: Month Activities (School's OFFICIAL Calendar,
// merged with still-open Planned Activities due the same month, tagged
// "School Specific"), Support Session count (Principal's PERSONAL
// Calendar, simple "SS"-tag count, not yet cross-referenced against
// Teacher SS submissions), Daily Reports persistence (Morning Assembly
// marking, Tasks Completed, Tasks for Tomorrow, Registers Crosschecked,
// Important Message -- one upserted row per campus per day in the
// "Daily Reports" tab; list-valued cells are comma-joined, not
// newline-joined, per Uday 2026-09-02, for readability directly in
// Sheets -- NOTE: an item containing a literal comma will incorrectly
// split into two on read-back, a known tradeoff of that choice), the
// Tasks Completed suggestion lookup (nearest prior day with an actual
// submitted, non-empty Tasks for Tomorrow -- no longer gated on
// Sunday/2nd Saturday/GH Calendar holiday status, see
// pdrFindPriorWorkingDayTasksForTomorrow_'s own comment), reading back
// an existing day's report so a past submission can be
// reviewed (action=dailyreport, powers the frontend's date-field
// refresh/reload), and Planned Activities CRUD (its own "Planned
// Activities" tab, soft-deleted via Status, never row-removed). This
// stays ONE file per Uday, no further splitting even as more gets
// added.
// ═══════════════════════════════════════════════════════════════════

// School's OFFICIAL Calendar per campus (2026-09-02, confirmed
// live/working -- same IDs already proven in ChapterTracker.gs's
// CHAPTER_CALENDAR_IDS and in WhatsApp Hub's hub-config.json, just
// re-keyed to this portal's 'LMS1'..'LMS6' convention instead of
// ChapterTracker's 1..6). LMS2 and LMS3 deliberately share one
// calendar (separate one "coming 2027" per hub-config.json's note).
const PDR_SCHOOL_CALENDAR_IDS = {
  LMS1: 'c_88402c40e6c9a435cbed4810bfae632d781ac9e7ca167b5435e4a9586bda7595@group.calendar.google.com',
  LMS2: 'c_25n5qbggh7u9s5o6vq31iho4vc@group.calendar.google.com',
  LMS3: 'c_25n5qbggh7u9s5o6vq31iho4vc@group.calendar.google.com', // shared with LMS2
  LMS4: 'lms.org.in_snflpd3f357jv8l380s8sc4ju0@group.calendar.google.com',
  LMS5: 'c_d367ca2cb9bbab4f6a5b6864d6e03c28fbfccf02b5212621e89daf2f9f3f8523@group.calendar.google.com',
  LMS6: 'c_3db6cb2edb78d889cf166771c426f0fe3ba78b04cf9ca8e566329c888d023635@group.calendar.google.com',
};

// Each Principal's OWN PERSONAL Calendar (their email doubles as the
// Calendar id) -- confirmed 2026-09-02 for LMS1-4. LMS5/LMS6 added
// 2026-09-07: their calendars now exist and are accessible (Priyanka
// Sharma's has real, current events; Nikita Sen's exists but is still
// empty) -- verified via a separate Calendar tool, not yet re-confirmed
// from THIS Apps Script project's own execution identity. Run
// testCalendarAccess() after deploying to get that direct confirmation;
// if either somehow isn't reachable from here, pdrReadSupportSessionsForDate_
// already fails safe (getCalendarById returns null -> [] -> 0), so this
// is safe to ship either way. Support Sessions are logged here, tagged
// "SS" per the tag convention (MA/DISP/SS/NBK/MEET).
const PDR_PRINCIPAL_PERSONAL_CALENDARS = {
  LMS1: 'nidhi.kant@lms.org.in',
  LMS2: 'arti.sharma@lms.org.in',
  LMS3: 'suresh.prasher@lms.org.in',
  LMS4: 'nisha.lms@lms.org.in',
  LMS5: 'priyanka.sharma@lms.org.in',
  LMS6: 'nikita.sen@lms.org.in',
};

// "LMCS Principal DR — Daily Reports" Sheet (2026-09-02, created by
// Uday to match the schema agreed in chat -- see
// project_principals_daily_reporting.md for the full design writeup).
// Two tabs, both used below.
const PDR_DAILY_REPORTS_SHEET_ID = '1GzGdakmjjkou0GGgljY6ugXvOM21MLkyeyc85Ke3i1Y';
const PDR_DAILY_REPORTS_TAB = 'Daily Reports';
const PDR_PLANNED_ACTIVITIES_TAB = 'Planned Activities';

// Daily Reports column layout (0-indexed, matches the tab's header row
// exactly): Timestamp, Date, CampusId, PrincipalEmail, MA_ClassOrHouse,
// MA_Score, TasksCompleted, TasksForTomorrow, RegistersCrosschecked,
// ImportantMessage. Date is ISO "yyyy-mm-dd" (see the INCIDENT note
// above -- was dd/mm/yy, changed 2026-09-02). List-valued cells
// (TasksCompleted, TasksForTomorrow, RegistersCrosschecked,
// ImportantMessage) are comma-joined, human-readable directly in
// Sheets for management, not JSON.

// Planned Activities column layout (0-indexed): Id, CampusId, Title,
// DueDate, Assignee, CreatedAt, CreatedBy, Status, CompletedAt.
// DueDate is ISO "yyyy-mm-dd", same reasoning as above. Status is
// 'Active' / 'Completed' / 'Deleted' -- three values, not two: the UI
// has a separate checkbox (complete) and trash icon (delete), and
// 'Deleted' is a SOFT delete, the row is never removed.

function pdrDailyReportsSheet_() {
  return SpreadsheetApp.openById(PDR_DAILY_REPORTS_SHEET_ID).getSheetByName(PDR_DAILY_REPORTS_TAB);
}

function pdrPlannedActivitiesSheet_() {
  return SpreadsheetApp.openById(PDR_DAILY_REPORTS_SHEET_ID).getSheetByName(PDR_PLANNED_ACTIVITIES_TAB);
}

// "yyyy-mm-dd" -> Date at local midnight, or null if unparseable.
// Mirrors the frontend's parseISODate() exactly -- keep the two in
// sync. This is what native <input type="date"> fields produce, so no
// custom typing/format enforcement is needed client-side any more.
function pdrParseISO_(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  var d = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
  d.setHours(0, 0, 0, 0);
  return isNaN(d.getTime()) ? null : d;
}

function pdrFormatISO_(d) {
  var yyyy = d.getFullYear();
  var mm = String(d.getMonth() + 1).padStart(2, '0');
  var dd = String(d.getDate()).padStart(2, '0');
  return yyyy + '-' + mm + '-' + dd;
}

/** Normalizes a raw Daily-Reports/Planned-Activities date CELL to a
 *  canonical "yyyy-mm-dd" string, regardless of whether Sheets stored
 *  it as the plain string this code wrote OR silently auto-converted
 *  it into a real Date object -- see the INCIDENT note at the top of
 *  this file. Every date comparison in this file goes through this
 *  instead of a raw String(cell) call. */
function pdrCellDateToISO_(cellValue) {
  if (cellValue instanceof Date) return pdrFormatISO_(cellValue);
  var parsed = pdrParseISO_(cellValue);
  return parsed ? pdrFormatISO_(parsed) : String(cellValue || '').trim();
}

function pdrJoinList_(arr) {
  return (arr || []).map(function (s) { return String(s || '').trim(); }).filter(Boolean).join(', ');
}

/** Splits a comma-joined cell back into an array. NOTE: an item whose
 *  own text contains a literal comma will incorrectly split into two
 *  entries here -- accepted tradeoff for readability in the Sheet UI,
 *  per Uday 2026-09-02. */
function pdrSplitList_(cellValue) {
  return String(cellValue || '').split(/,\s*/).map(function (s) { return s.trim(); }).filter(Boolean);
}

// ── Month Activities (School's OFFICIAL Calendar + Planned Activities) ──

/** Called from main.gs's doGet for action=monthactivities. `caller` is
 *  the already-verified {email, campusId, role} from main.gs. */
function principalDrMonthActivities_(caller, campusIdParam) {
  const campusId = String(campusIdParam || '').trim().toUpperCase();
  if (caller.campusId !== 'ALL' && campusId !== caller.campusId) {
    return { success: false, error: 'Not authorized for that campus' };
  }
  return { success: true, activities: pdrReadMergedMonthActivities_(campusId) };
}

// Flat forward-looking window, not tied to calendar-month boundaries --
// simplified 2026-09-10 (was "rest of this month + all of next month",
// a length that varied 28-62 days depending where in the month "today"
// fell) per Uday: just make it a flat 60 days, and decoupled from the
// per-date bundle entirely (see principalDrLoadBundle_'s comment) since
// this content doesn't depend on which report date is selected -- no
// need to recompute it on every date click.
const PDR_MONTH_ACTIVITIES_WINDOW_DAYS = 60;
function pdrNextMonthRange_() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return { start: start, end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + PDR_MONTH_ACTIVITIES_WINDOW_DAYS) };
}

/** campusId's official-Calendar events within [start, end). Small shared
 *  helper -- resolve campusId -> Calendar -> events -- reused by
 *  pdrReadMergedMonthActivities_ below, pdrDayLabel_ further down, and
 *  myUpcomingEvents_ (Teacher Portal, below). */
function pdrSchoolCalendarEvents_(campusId, start, end) {
  const calId = PDR_SCHOOL_CALENDAR_IDS[campusId];
  const cal = calId ? CalendarApp.getCalendarById(calId) : null;
  return cal ? cal.getEvents(start, end) : [];
}

// Teacher Portal (2026-09-19), action=myupcomingevents -- the caller's
// campus official Calendar, next PDR_TEACHER_EVENTS_WINDOW_DAYS days.
// Reuses pdrSchoolCalendarEvents_ verbatim (same source Month
// Activities already reads) -- deliberately NOT merged with Planned
// Activities like pdrReadMergedMonthActivities_ does, since those are
// a Principal-authored construct with no meaning to a Teacher session.
const PDR_TEACHER_EVENTS_WINDOW_DAYS = 14;
function myUpcomingEvents_(caller) {
  const start = new Date();
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + PDR_TEACHER_EVENTS_WINDOW_DAYS);
  const events = pdrSchoolCalendarEvents_(caller.campusId, start, end);
  return {
    success: true,
    campusId: caller.campusId,
    events: events.map(function (e) {
      return { title: e.getTitle(), start: e.getStartTime().toISOString(), end: e.getEndTime().toISOString(), allDay: e.isAllDayEvent() };
    }),
  };
}

/** Next PDR_MONTH_ACTIVITIES_WINDOW_DAYS days of official-Calendar
 *  events MERGED with still-open Planned Activities due in that same
 *  window, sorted together chronologically. Planned Activities entries
 *  carry tag:"School Specific" so the frontend can badge them
 *  differently -- confirmed scope per Uday 2026-09-02: same window as
 *  the official Calendar, not a separate "due soon" window. Called
 *  ONLY on school-select (action=monthactivities), not per date change
 *  -- see principalDrLoadBundle_'s comment. */
// `plannedValues` (optional) is a pre-fetched Planned Activities
// getDataRange().getValues() -- pass it when the caller already has it,
// so this doesn't re-read the whole sheet on top of whatever else read
// it in the same request.
function pdrReadMergedMonthActivities_(campusId, plannedValues) {
  const range = pdrNextMonthRange_();
  const items = [];

  pdrSchoolCalendarEvents_(campusId, range.start, range.end).forEach(function (ev) {
    items.push({ sortKey: ev.getStartTime(), text: pdrFormatEventDate_(ev) + ' — ' + ev.getTitle(), tag: null });
  });

  pdrReadPlannedActivities_(campusId, plannedValues).forEach(function (a) {
    if (a.completed) return; // only still-open planned activities show here
    const due = pdrParseISO_(a.date);
    if (!due || due < range.start || due >= range.end) return;
    items.push({
      sortKey: due,
      text: pdrOrdinal_(due.getDate()) + ' ' + pdrMonthAbbrev_(due.getMonth()) + ' — ' + a.activity,
      tag: 'School Specific',
    });
  });

  items.sort(function (a, b) { return a.sortKey - b.sortKey; });
  return items.map(function (i) { return { text: i.text, tag: i.tag }; });
}

/** e.g. "18th Oct" for a single-day event, "18th–20th Oct" for a
 *  multi-day event within one month, or "29th Sep – 2nd Oct" when it
 *  spans a month boundary. All-day events store an EXCLUSIVE end (a
 *  1-day all-day event's getEndTime() is already the next day), so
 *  that's pulled back a day before comparing against the start. */
function pdrFormatEventDate_(ev) {
  const start = ev.getStartTime();
  const end = ev.isAllDayEvent() ? new Date(ev.getEndTime().getTime() - 1) : ev.getEndTime();

  const sameDay = start.getFullYear() === end.getFullYear()
    && start.getMonth() === end.getMonth()
    && start.getDate() === end.getDate();
  if (sameDay) {
    return pdrOrdinal_(start.getDate()) + ' ' + pdrMonthAbbrev_(start.getMonth());
  }

  const sameMonth = start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth();
  if (sameMonth) {
    return pdrOrdinal_(start.getDate()) + '–' + pdrOrdinal_(end.getDate()) + ' ' + pdrMonthAbbrev_(start.getMonth());
  }

  return pdrOrdinal_(start.getDate()) + ' ' + pdrMonthAbbrev_(start.getMonth())
    + ' – ' + pdrOrdinal_(end.getDate()) + ' ' + pdrMonthAbbrev_(end.getMonth());
}

function pdrMonthAbbrev_(monthIndex0) {
  return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul',
    'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][monthIndex0];
}

function pdrOrdinal_(day) {
  if (day >= 11 && day <= 13) return day + 'th';
  var lastDigit = day % 10;
  if (lastDigit === 1) return day + 'st';
  if (lastDigit === 2) return day + 'nd';
  if (lastDigit === 3) return day + 'rd';
  return day + 'th';
}

// ── Support Sessions (Principal's PERSONAL Calendar) ────────────────

/** Called from main.gs's doGet for action=supportsessionstoday. Simple
 *  count (and titles) of Calendar events tagged "SS" on the Principal's
 *  own PERSONAL calendar, for `dateParam` if given (defaults to real
 *  "today" if absent/unparseable) -- date-parameterized as of
 *  2026-09-02 so viewing a past report via loadReportForDate() shows
 *  THAT day's SS count, not always today's (per Uday: "Can this fetch
 *  the data based on the date selected on the top right"). NOT yet
 *  cross-referenced against "LMCS Teacher SS 2026 (Responses)" (that's
 *  still blocked on the Class/Subject/Teacher naming convention Uday is
 *  defining -- see project_principals_daily_reporting.md). This is
 *  intentionally the simpler first cut: count real "SS"-tagged
 *  Calendar entries, nothing parsed out of them yet. */
function principalDrSupportSessionsToday_(caller, campusIdParam, dateParam) {
  const campusId = String(campusIdParam || '').trim().toUpperCase();
  if (caller.campusId !== 'ALL' && campusId !== caller.campusId) {
    return { success: false, error: 'Not authorized for that campus' };
  }
  const refDate = pdrParseISO_(dateParam) || new Date();
  return { success: true, sessions: pdrReadSupportSessionsForDate_(campusId, refDate) };
}

/** refDate's events on campusId's Principal's PERSONAL Calendar whose
 *  title contains the "SS" tag as its own token (e.g. "SS - C8
 *  English - Sushma ma'am") -- word-boundary match so it doesn't false-
 *  positive on something like "ASSEMBLY". Returns their titles. */
function pdrReadSupportSessionsForDate_(campusId, refDate) {
  const email = PDR_PRINCIPAL_PERSONAL_CALENDARS[campusId];
  if (!email) return []; // this campus's principal hasn't shared their calendar yet
  const cal = CalendarApp.getCalendarById(email);
  if (!cal) return [];

  const dayStart = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());
  const dayEnd = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate() + 1); // exclusive

  const ssTag = /\bSS\b/;
  return cal.getEvents(dayStart, dayEnd)
    .filter(function (ev) { return ssTag.test(ev.getTitle()); })
    .map(function (ev) { return ev.getTitle(); });
}

// ── Combined page-load bundle (2026-09-10, speed fix) ────────────────
// The frontend's loadReportForDate() used to fire 5 SEPARATE requests
// (dailyreport, supportsessionstoday, monthactivities, plannedactivities,
// yesterdaystasks) every time a Principal opened the tab, switched
// school, or changed the date -- "it feels like it's doing all the
// computation each time" (Uday 2026-09-10) was literal: main.gs's
// verifyCallerToken_ (a live call to Google's tokeninfo endpoint PLUS a
// full read of the Allowlist sheet) ran 5 TIMES per load instead of
// once, and the Daily Reports sheet got fully read twice (dailyreport +
// yesterdaystasks) and the Planned Activities sheet got fully read
// twice (monthactivities + plannedactivities) within that same single
// page load. One request now does the auth check once and reads each
// sheet once, passing the already-fetched values into the functions
// above/below instead of letting each re-read its own sheet.
//
// Month Activities and Planned Activities are DELIBERATELY NOT part of
// this bundle (removed 2026-09-10, Uday: "can it be a static block that
// doesn't need repopulation for each day" / "can we speed this up
// further") -- neither depends on which report date is selected, only
// on the campus, so re-fetching either (Month Activities also
// re-querying the school Calendar) on every single date click was pure
// waste. The frontend fetches both once per school-select via their
// existing standalone actions (monthactivities, plannedactivities) and
// caches them client-side; loadReportForDate() (driven by date clicks)
// no longer touches either. Planned Activities CRUD (add/complete/
// delete) already updated the frontend's array in place without
// re-fetching, so decoupling it here didn't need any frontend
// synchronization changes beyond where it's first loaded.
// After this, principalDrLoadBundle_ reads only ONE sheet
// (Daily Reports) per date click, not two.
function principalDrLoadBundle_(caller, campusIdParam, dateParam) {
  const campusId = String(campusIdParam || '').trim().toUpperCase();
  if (caller.campusId !== 'ALL' && campusId !== caller.campusId) {
    return { success: false, error: 'Not authorized for that campus' };
  }
  const dateISO = String(dateParam || '').trim();
  const refDate = pdrParseISO_(dateISO);
  if (!refDate) {
    return { success: false, error: 'Invalid date: "' + dateISO + '" (expected yyyy-mm-dd)' };
  }

  const dailyValues = pdrDailyReportsSheet_().getDataRange().getValues();

  return {
    success: true,
    report: pdrGetDailyReportFromValues_(dailyValues, campusId, dateISO),
    sessions: pdrReadSupportSessionsForDate_(campusId, refDate),
    yesterdaysTasks: pdrFindPriorWorkingDayTasksForTomorrow_(campusId, refDate, dailyValues),
    dayLabel: pdrDayLabel_(refDate, campusId),
  };
}

// ── Home tab (2026-10-13) ────────────────────────────────────────────
// action=principaldrhome: everything the Home tab's "Today" and "My track record" cards need, in ONE request (one auth check, one Daily Reports
// read, two Calendar range queries). Read-only. Window = the last PDR_HOME_DAYS_BACK days up to today, plus PDR_HOME_DAYS_AHEAD days of school events.
//   filedDates  ISO dates in the window with a Daily Reports row for this campus (any row counts as filed, same as the compliance report)
//   nonWorking  { iso: label } for Sundays, 2nd Saturdays and school-Calendar events titled "GH..." -- the same working-day rule as pdrDayLabel_
//   ssByDay     { iso: n } SS-tagged events on the Principal's PERSONAL calendar for this month so far; null if that calendar isn't shared
//   upcoming    [{ iso, endIso, title }] school-Calendar events from today to today + PDR_HOME_DAYS_AHEAD (GH holidays included)
const PDR_HOME_DAYS_BACK = 45;
const PDR_HOME_DAYS_AHEAD = 14;
function principalDrHome_(caller, campusIdParam) {
  const campusId = String(campusIdParam || '').trim().toUpperCase();
  if (caller.campusId !== 'ALL' && campusId !== caller.campusId) return { success: false, error: 'Not authorized for that campus' };
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const addDays = function (d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); };
  const winStart = addDays(today, -PDR_HOME_DAYS_BACK), tomorrow = addDays(today, 1), winEnd = addDays(today, PDR_HOME_DAYS_AHEAD);

  const filed = {};
  const values = pdrDailyReportsSheet_().getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][2]).trim() !== campusId) continue;
    const iso = pdrCellDateToISO_(values[i][1]);
    if (iso >= pdrFormatISO_(winStart) && iso < pdrFormatISO_(tomorrow)) filed[iso] = true;
  }

  const events = pdrSchoolCalendarEvents_(campusId, winStart, winEnd);
  const gh = events.filter(function (ev) { return ev.getTitle().indexOf('GH') === 0; });
  const nonWorking = {};
  for (let d = winStart; d < tomorrow; d = addDays(d, 1)) {
    let label = null;
    if (d.getDay() === 0) label = 'Sunday';
    else if (d.getDay() === 6 && Math.ceil(d.getDate() / 7) === 2) label = '2nd Saturday';
    else {
      const next = addDays(d, 1);
      const hit = gh.filter(function (ev) { return ev.getStartTime() < next && ev.getEndTime() > d; })[0];
      if (hit) label = hit.getTitle();
    }
    if (label) nonWorking[pdrFormatISO_(d)] = label;
  }

  let ssByDay = null;
  const personal = PDR_PRINCIPAL_PERSONAL_CALENDARS[campusId];
  const cal = personal ? CalendarApp.getCalendarById(personal) : null;
  if (cal) {
    ssByDay = {};
    const ssTag = /\bSS\b/;
    cal.getEvents(new Date(now.getFullYear(), now.getMonth(), 1), tomorrow).forEach(function (ev) {
      if (!ssTag.test(ev.getTitle())) return;
      const iso = pdrFormatISO_(ev.getStartTime());
      ssByDay[iso] = (ssByDay[iso] || 0) + 1;
    });
  }

  const upcoming = events.filter(function (ev) { return ev.getEndTime() > today; }).map(function (ev) {
    const end = ev.isAllDayEvent() ? new Date(ev.getEndTime().getTime() - 1) : ev.getEndTime(); // all-day end is exclusive
    return { iso: pdrFormatISO_(ev.getStartTime() < today ? today : ev.getStartTime()), endIso: pdrFormatISO_(end), title: ev.getTitle() };
  }).sort(function (a, b) { return a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0; });

  return { success: true, today: pdrFormatISO_(today), filedDates: Object.keys(filed).sort(), nonWorking: nonWorking, ssByDay: ssByDay, upcoming: upcoming };
}

/** null for an ordinary working day, else a short label for why the
 *  SELECTED report date is a holiday: "Sunday", "2nd Saturday", or the
 *  GH Calendar event's own title (e.g. "GH-Janmashtami"). Purely
 *  informational -- shown on the Daily Report form so a day like
 *  04/09/2026 doesn't look like an ordinary day (Uday 2026-09-10: "some
 *  sort of indication to tell the principal" about holidays). This does
 *  NOT gate or skip anything -- that coupling (skipping a holiday's
 *  data unconditionally in the suggestion walk) was the bug fixed
 *  earlier the same day; this is a separate, display-only check, and
 *  only ONE Calendar query for the ONE selected date, not a range walk. */
// CACHED (2026-09-10, speed): a holiday label for a given (campus, date)
// doesn't change once set -- GH Calendar entries aren't edited mid-day
// -- but browsing back and forth with the Date field's prev/next arrows
// re-requests the SAME date repeatedly, and each one used to re-query
// the school Calendar. Cached 30 min per (campus, date); '' is the
// cached sentinel for "no holiday" since CacheService can't store null
// and a get() of null unambiguously means "not cached yet".
const PDR_DAY_LABEL_CACHE_SECONDS = 1800;
function pdrDayLabel_(date, campusId) {
  if (date.getDay() === 0) return 'Sunday';
  if (date.getDay() === 6 && Math.ceil(date.getDate() / 7) === 2) return '2nd Saturday';

  const cache = CacheService.getScriptCache();
  const cacheKey = 'pdrdaylabel_' + campusId + '_' + pdrFormatISO_(date);
  const cached = cache.get(cacheKey);
  if (cached !== null) return cached || null;

  const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayEnd = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  const ghEvent = pdrSchoolCalendarEvents_(campusId, dayStart, dayEnd).find(function (ev) { return ev.getTitle().indexOf('GH') === 0; });
  const label = ghEvent ? ghEvent.getTitle() : null;
  cache.put(cacheKey, label || '', PDR_DAY_LABEL_CACHE_SECONDS);
  return label;
}

// ── Daily Reports: save (upsert), read-back, + the Tasks Completed suggestion lookup ──

/** Called from main.gs's doPost for action=savedailyreport. Upserts
 *  (not always-appends) the row for (campusId, body.date) -- Timestamp
 *  is always overwritten to "now", so it reflects last-updated time,
 *  not first-submitted time. Support Session count is deliberately NOT
 *  persisted here -- it's Calendar-derived and recomputed live on every
 *  load, not something the Principal edits/submits. Forces the Date
 *  cell to Plain Text before writing -- see the INCIDENT note.
 *
 *  LOCKED (2026-09-10, pre-launch QA): the find-row-then-write below is
 *  a check-then-act -- without a lock, two genuinely concurrent calls
 *  for the SAME (campusId, dateISO) (e.g. the same report open in two
 *  browser tabs, or a double-click that slipped past the frontend's own
 *  guard -- see submitReport()'s comment) could both see "no existing
 *  row yet" and each append their own row, leaving TWO rows for one
 *  day. The Tasks Completed suggestion lookup and every other reader
 *  here assume at most one row per (campus, date); a duplicate breaks
 *  that silently (which one wins is just whichever a linear scan hits
 *  first) rather than erroring. The lock makes the whole
 *  check-then-write atomic against every OTHER call to this same
 *  function, portal-wide, not just this one campus/date -- serial
 *  rather than one-lock-per-key, which is fine given how rarely two
 *  Daily Report saves land in the same instant across the whole portal. */
function principalDrSaveDailyReport_(caller, body) {
  const campusId = String(body.campusId || '').trim().toUpperCase();
  if (caller.campusId !== 'ALL' && campusId !== caller.campusId) {
    return { success: false, error: 'Not authorized for that campus' };
  }
  const dateISO = String(body.date || '').trim();
  if (!pdrParseISO_(dateISO)) {
    return { success: false, error: 'Invalid date: "' + dateISO + '" (expected yyyy-mm-dd)' };
  }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
  } catch (e) {
    return { success: false, error: 'Another save is already in progress -- please try again in a moment.' };
  }
  try {
    const ma = body.morningAssembly || {};
    const row = [
      new Date(),
      dateISO,
      campusId,
      caller.email,
      String(ma.classHouse || ''),
      String(ma.score || ''),
      pdrJoinList_(body.tasksCompleted),
      pdrJoinList_(body.tasksTomorrow),
      pdrJoinList_(body.registersCrosschecked),
      pdrJoinList_(body.importantMessage),
    ];

    const sheet = pdrDailyReportsSheet_();
    const rowIndex = pdrFindDailyReportRowIndex_(sheet, campusId, dateISO);
    const targetRow = rowIndex > 0 ? rowIndex : sheet.getLastRow() + 1;
    sheet.getRange(targetRow, 2).setNumberFormat('@'); // Date column -- Plain Text, see INCIDENT note
    sheet.getRange(targetRow, 1, 1, row.length).setValues([row]);
    return { success: true };
  } finally {
    lock.releaseLock();
  }
}

/** 1-indexed sheet row number for (campusId, dateISO)'s Daily Reports
 *  row, or -1 if none exists yet. */
function pdrFindDailyReportRowIndex_(sheet, campusId, dateISO) {
  const values = sheet.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][2]).trim() === campusId && pdrCellDateToISO_(values[i][1]) === dateISO) {
      return i + 1;
    }
  }
  return -1;
}

/** Called from main.gs's doGet for action=dailyreport -- reads back an
 *  existing day's report so the frontend's Date-field refresh/reload
 *  can show a past submission (Uday 2026-09-02: "Is there a way I can
 *  see a past report that I have submitted?"). Returns
 *  {exists:false} rather than an error when nothing's been submitted
 *  for that day yet -- that's the normal case for most dates. */
function principalDrGetDailyReport_(caller, campusIdParam, dateParam) {
  const campusId = String(campusIdParam || '').trim().toUpperCase();
  if (caller.campusId !== 'ALL' && campusId !== caller.campusId) {
    return { success: false, error: 'Not authorized for that campus' };
  }
  const dateISO = String(dateParam || '').trim();
  if (!pdrParseISO_(dateISO)) {
    return { success: false, error: 'Invalid date: "' + dateISO + '" (expected yyyy-mm-dd)' };
  }

  return { success: true, report: pdrGetDailyReportFromValues_(pdrDailyReportsSheet_().getDataRange().getValues(), campusId, dateISO) };
}

/** Pulled out of principalDrGetDailyReport_ so principalDrLoadBundle_
 *  can reuse an already-fetched Daily Reports `values` instead of
 *  reading the sheet a second time in the same request. */
function pdrGetDailyReportFromValues_(values, campusId, dateISO) {
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][2]).trim() !== campusId) continue;
    if (pdrCellDateToISO_(values[i][1]) !== dateISO) continue;
    return {
      exists: true,
      maClassOrHouse: String(values[i][4] || ''),
      maScore: String(values[i][5] || ''),
      tasksCompleted: pdrSplitList_(values[i][6]),
      tasksForTomorrow: pdrSplitList_(values[i][7]),
      registersCrosschecked: pdrSplitList_(values[i][8]),
      importantMessage: pdrSplitList_(values[i][9]),
    };
  }
  return { exists: false };
}

/** Called from main.gs's doGet for action=yesterdaystasks. `dateParam`
 *  is the report's OWN date field (a Principal can edit it, so this is
 *  NOT necessarily "today") -- the lookback starts the working day
 *  before THAT date, not before the server's real today. */
function principalDrYesterdaysTasks_(caller, campusIdParam, dateParam) {
  const campusId = String(campusIdParam || '').trim().toUpperCase();
  if (caller.campusId !== 'ALL' && campusId !== caller.campusId) {
    return { success: false, error: 'Not authorized for that campus' };
  }
  const refDate = pdrParseISO_(dateParam) || new Date();
  return { success: true, tasks: pdrFindPriorWorkingDayTasksForTomorrow_(campusId, refDate) };
}

// Bounds the backward walk so a campus with no submission history
// doesn't loop forever looking for a match that will never exist.
const PDR_SUGGESTION_LOOKBACK_DAYS = 10;

/** Walks backward from refDate, day by day, and returns ALL entries of
 *  the nearest prior day's Daily Reports row that has a non-empty
 *  TasksForTomorrow. A day with no row at all, or a row with an empty
 *  TasksForTomorrow, does NOT stop the search -- it keeps walking
 *  further back, per Uday's spec. Returns [] if nothing turns up within
 *  the lookback bound -- not an error. `valuesOpt` (optional) is a
 *  pre-fetched Daily Reports getDataRange().getValues() -- pass it (see
 *  principalDrLoadBundle_) to skip a second full read of the same sheet
 *  within one request.
 *
 *  Used to also skip Sundays/2nd Saturdays/GH Calendar holidays before
 *  even checking for a row on those dates -- removed 2026-09-10: LMS2's
 *  04/09/2026 is GH-Janmashtami on the official Calendar, but a REAL
 *  report was submitted for it anyway (with real TasksForTomorrow) --
 *  the off-day skip discarded that data unconditionally, so it could
 *  never surface as a suggestion on 05/09 or 06/09 (or any later date),
 *  holiday or not. A day with no submitted row already keeps the walk
 *  going on its own, whether that day was a holiday or just not
 *  submitted -- so the off-day check was never actually needed to get
 *  that behavior right, and it actively hid real data when a report
 *  existed despite the calendar flag. Deleting it also means this no
 *  longer depends on live Calendar data at all. */
function pdrFindPriorWorkingDayTasksForTomorrow_(campusId, refDate, valuesOpt) {
  const values = valuesOpt || pdrDailyReportsSheet_().getDataRange().getValues();
  const cursor = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());

  for (let i = 0; i < PDR_SUGGESTION_LOOKBACK_DAYS; i++) {
    cursor.setDate(cursor.getDate() - 1);
    const dateISO = pdrFormatISO_(cursor);

    for (let r = 1; r < values.length; r++) {
      if (String(values[r][2]).trim() !== campusId || pdrCellDateToISO_(values[r][1]) !== dateISO) continue;
      const tasksForTomorrow = pdrSplitList_(values[r][7]);
      if (tasksForTomorrow.length) return tasksForTomorrow;
      break; // found the day's row but it's empty -- stop scanning rows, keep walking back
    }
  }
  return [];
}

// ── Planned Activities: read + CRUD ──────────────────────────────────

/** Called from main.gs's doGet for action=plannedactivities. */
function principalDrPlannedActivities_(caller, campusIdParam) {
  const campusId = String(campusIdParam || '').trim().toUpperCase();
  if (caller.campusId !== 'ALL' && campusId !== caller.campusId) {
    return { success: false, error: 'Not authorized for that campus' };
  }
  return { success: true, activities: pdrReadPlannedActivities_(campusId) };
}

/** All non-Deleted rows (Active + Completed) for a campus, shaped for
 *  the frontend's renderPlannedActivities(). `date` is normalized to
 *  ISO via pdrCellDateToISO_ regardless of the raw cell's type -- see
 *  the INCIDENT note. Reused by the Month Activities merge (which
 *  filters out completed ones itself) and by the Tasks Completed
 *  suggestion logic on the frontend. `valuesOpt` (optional) is a
 *  pre-fetched getDataRange().getValues() -- pass it when the caller
 *  already read the sheet (see principalDrLoadBundle_) to avoid a
 *  second full read of the same sheet within one request. */
function pdrReadPlannedActivities_(campusId, valuesOpt) {
  const values = valuesOpt || pdrPlannedActivitiesSheet_().getDataRange().getValues();
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (String(row[1]).trim() !== campusId) continue;
    const status = String(row[7] || '').trim();
    if (status === 'Deleted') continue;
    out.push({
      id: String(row[0]),
      date: pdrCellDateToISO_(row[3]),
      activity: String(row[2]),
      assignee: String(row[4] || ''),
      completed: status === 'Completed',
    });
  }
  return out;
}

/** Called from main.gs's doPost for action=addplannedactivity. Rejects
 *  a non-ISO dueDate outright (mirrors principalDrSaveDailyReport_'s
 *  guard -- was missing here, meaning a non-native-date-input caller
 *  could write an unparseable DueDate that would then silently vanish
 *  from every date-window filter that reads it, e.g. pdrReadMergedMonthActivities_).
 *  Forces the DueDate cell to Plain Text after writing -- see INCIDENT note. */
function principalDrAddPlannedActivity_(caller, body) {
  const campusId = String(body.campusId || '').trim().toUpperCase();
  if (caller.campusId !== 'ALL' && campusId !== caller.campusId) {
    return { success: false, error: 'Not authorized for that campus' };
  }
  const title = String(body.title || '').trim();
  if (!title) return { success: false, error: 'Activity name required' };
  const dueDate = String(body.dueDate || '').trim();
  if (dueDate && !pdrParseISO_(dueDate)) {
    return { success: false, error: 'Invalid due date: "' + dueDate + '" (expected yyyy-mm-dd)' };
  }
  const assignee = String(body.assignee || '').trim();
  const id = 'pa-' + new Date().getTime() + '-' + Math.floor(Math.random() * 1000);

  const sheet = pdrPlannedActivitiesSheet_();
  sheet.appendRow([id, campusId, title, dueDate, assignee, new Date(), caller.email, 'Active', '']);
  sheet.getRange(sheet.getLastRow(), 4).setNumberFormat('@').setValue(dueDate); // re-enforce Plain Text + re-write, in case appendRow's own write got auto-converted
  return { success: true, activity: { id: id, date: dueDate, activity: title, assignee: assignee, completed: false } };
}

/** Called from main.gs's doPost for action=setplannedactivitycompleted. */
function principalDrSetPlannedActivityCompleted_(caller, body) {
  const campusId = String(body.campusId || '').trim().toUpperCase();
  if (caller.campusId !== 'ALL' && campusId !== caller.campusId) {
    return { success: false, error: 'Not authorized for that campus' };
  }
  const sheet = pdrPlannedActivitiesSheet_();
  const rowIndex = pdrFindPlannedActivityRow_(sheet, campusId, body.id);
  if (rowIndex < 0) return { success: false, error: 'Activity not found' };

  const completed = !!body.completed;
  sheet.getRange(rowIndex, 8).setValue(completed ? 'Completed' : 'Active'); // Status
  sheet.getRange(rowIndex, 9).setValue(completed ? new Date() : ''); // CompletedAt
  return { success: true };
}

/** Called from main.gs's doPost for action=deleteplannedactivity.
 *  Soft-delete only -- the row is never removed, just marked Deleted
 *  and excluded from every read above. */
function principalDrDeletePlannedActivity_(caller, body) {
  const campusId = String(body.campusId || '').trim().toUpperCase();
  if (caller.campusId !== 'ALL' && campusId !== caller.campusId) {
    return { success: false, error: 'Not authorized for that campus' };
  }
  const sheet = pdrPlannedActivitiesSheet_();
  const rowIndex = pdrFindPlannedActivityRow_(sheet, campusId, body.id);
  if (rowIndex < 0) return { success: false, error: 'Activity not found' };

  sheet.getRange(rowIndex, 8).setValue('Deleted');
  return { success: true };
}

/** 1-indexed sheet row number for a Planned Activity Id within one
 *  campus, or -1 if not found. Campus-scoped so one campus can't
 *  reference/mutate another's activity by guessing an id. */
function pdrFindPlannedActivityRow_(sheet, campusId, id) {
  const values = sheet.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(id) && String(values[i][1]).trim() === campusId) return i + 1;
  }
  return -1;
}

// ── One-time setup ────────────────────────────────────────────────

/** Run ONCE after deploying this file: sets the Date column (Daily
 *  Reports, col B) and DueDate column (Planned Activities, col D) to
 *  Plain Text format for their full length, so Sheets stops auto-
 *  detecting/converting date-looking strings typed into them -- by
 *  code OR by a human editing the Sheet directly. The code also
 *  re-applies '@' per-cell on every write as a second line of defense
 *  (e.g. in case someone resets the column format later), but this
 *  fixes the column-wide default too. See the INCIDENT note up top. */
function pdrEnsureDateColumnsPlainText() {
  pdrDailyReportsSheet_().getRange('B2:B').setNumberFormat('@');
  pdrPlannedActivitiesSheet_().getRange('D2:D').setNumberFormat('@');
  Logger.log('Date columns set to Plain Text. The 2026-09-02 corrupted test row still needs deleting/resubmitting by hand -- this only prevents it happening again.');
}

// ── Diagnostics -- safe to keep here indefinitely, or delete once
//    you're confident everything above is working. Read-only (except
//    pdrEnsureDateColumnsPlainText above, which only changes
//    formatting, never values); none of these write real data, so
//    they're safe to run anytime without polluting anything. ────────

function testCalendarAccess() {
  Object.values(PDR_PRINCIPAL_PERSONAL_CALENDARS).forEach(function (email) {
    var cal = CalendarApp.getCalendarById(email);
    Logger.log(email + ' -> ' + (cal ? 'ACCESSIBLE (' + cal.getName() + ')' : 'NOT ACCESSIBLE'));
  });
}

function testMonthActivities() {
  Logger.log(JSON.stringify(pdrReadMergedMonthActivities_('LMS3'), null, 2));
}

function testSupportSessionsToday() {
  Object.keys(PDR_PRINCIPAL_PERSONAL_CALENDARS).forEach(function (campusId) {
    Logger.log(campusId + ' -> ' + JSON.stringify(pdrReadSupportSessionsForDate_(campusId, new Date())));
  });
}

function testPlannedActivities() {
  Logger.log(JSON.stringify(pdrReadPlannedActivities_('LMS2'), null, 2));
}

function testYesterdaysTasks() {
  Logger.log(JSON.stringify(pdrFindPriorWorkingDayTasksForTomorrow_('LMS2', new Date()), null, 2));
}

function testGetDailyReport() {
  Logger.log(JSON.stringify(principalDrGetDailyReport_({ campusId: 'ALL' }, 'LMS2', pdrFormatISO_(new Date())), null, 2));
}

/** Run this FIRST when diagnosing any date-matching issue -- shows
 *  exactly what type each Daily Reports row's Date cell really holds
 *  (string vs Date object) and what it normalizes to, confirming (or
 *  ruling out) the class of bug described in the INCIDENT note. */
function testDailyReportsRawCellTypes() {
  const values = pdrDailyReportsSheet_().getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    Logger.log('Row ' + (i + 1) + ': raw=' + values[i][1] + ' | typeof=' + typeof values[i][1]
      + ' | isDateObject=' + (values[i][1] instanceof Date) + ' | normalizedISO=' + pdrCellDateToISO_(values[i][1]));
  }
}

// ── lms-game's native screens (Wave 1, 12 Nov 2026) ──────────────────
// lms-game's `classic` proxy calls these server to server (lms-game classic-proxy-contract.md):
//   POST {action: 'gamePdr…' | 'gameSs…', key, role: 'principal' | 'owner', campus: 'LMS1', email, params: {k: string}}
// The proxy has already checked the caller's game role and school; email is the verified caller on writes (null on reads). key =
// Script property GAME_KEY of THIS project, compared in constant time; unset or wrong: {success: false, error: 'not_authorized'}.
// Answers {success: true, data}; a business refusal is {success: true, data: {ok: false, code}} (busy, not_found, not_a_choice,
// bad_input). Each action reuses the old page's own function for that one campus, so the data and its rules stay the same.
// Writes need role principal and an email. Never log key or email.
//   gamePdrLoad {date}   gamePdrSave {date, maClass, maScore, done1.., next1.., reg1.., msg1..}   gamePdrAddPlanned {title, dueDate, assignee}
//   gamePdrSetPlanned {id, completed}   gamePdrDelPlanned {id}   gameSsMeta {role}   gameSsSubmit {role, employeeId, scores: '5,6,…'}
//   gameSsDashboard {}  (this month's SS per role for the school: names + counts, no emails; pdrGameSsDashboard_ below)
const PDR_GAME_ROUTES_ = {
  gamepdrload: { run: function (c, p) {
    const out = principalDrLoadBundle_(c, c.campusId, p.date);
    if (!out.success) return out;
    const planned = pdrPlannedActivitiesSheet_().getDataRange().getValues();
    return { success: true, data: { report: out.report, sessions: out.sessions, yesterdaysTasks: out.yesterdaysTasks, dayLabel: out.dayLabel,
      planned: pdrReadPlannedActivities_(c.campusId, planned), month: pdrReadMergedMonthActivities_(c.campusId, planned) } };
  } },
  gamepdrsave: { writes: true, run: function (c, p) {
    return principalDrSaveDailyReport_(c, { campusId: c.campusId, date: p.date, morningAssembly: { classHouse: p.maClass || '', score: p.maScore || '' },
      tasksCompleted: pdrGameList_(p, 'done'), tasksTomorrow: pdrGameList_(p, 'next'), registersCrosschecked: pdrGameList_(p, 'reg'), importantMessage: pdrGameList_(p, 'msg') });
  } },
  gamepdraddplanned: { writes: true, run: function (c, p) {
    const out = principalDrAddPlannedActivity_(c, { campusId: c.campusId, title: p.title, dueDate: p.dueDate, assignee: p.assignee });
    return out.success ? { success: true, data: out.activity } : out;
  } },
  gamepdrsetplanned: { writes: true, run: function (c, p) { return principalDrSetPlannedActivityCompleted_(c, { campusId: c.campusId, id: p.id, completed: p.completed === 'true' }); } },
  gamepdrdelplanned: { writes: true, run: function (c, p) { return principalDrDeletePlannedActivity_(c, { campusId: c.campusId, id: p.id }); } },
  gamessmeta: { run: function (c, p) { return tssGameMeta_(c, p); } },
  gamesssubmit: { writes: true, run: function (c, p) { return tssGameSubmit_(c, p); } },
  gamessdashboard: { run: function (c) { return { success: true, data: pdrGameSsDashboard_(c.campusId) }; } },
  // N2, 14 Nov (game-teacher-me.gs): a teacher's own "My week" cards; teacher-only, and gameSsMine needs the verified email
  gamessmine: { roles: ['teacher'], actor: true, run: function (c) { return pdrGameMySs_(c); } },
  gamepdrmyevents: { roles: ['teacher'], run: function (c) { return pdrGameMyEvents_(c); } },
  // B6 (27 Nov): the history export for lms-game's db/import/pdr-export.mjs. Owner only, one school per call; the two tabs' rows exactly as the sheet shows them
  // (header first), so the CSV is the same as File > Download. Read only. The sheet's PrincipalEmail / CreatedBy stay in: the importer maps them to people.
  gamepdrexport: { roles: ['owner'], run: function (c) { return { success: true, data: pdrGameExport_(c.campusId) }; } },
  // round BW (29 Nov): the approved leave days for lms-game's db/import/leave-sync.mjs (the substitutions planner). Owner only, one school, read only.
  gamepdrleavedays: { roles: ['owner'], run: function (c, p) { return pdrGameLeaveDays_(c.campusId, p); } },
};

/** The approved leave days of one school between params.from and params.to (YYYY-MM-DD): the same read the approvals room's approvedleave gives, as
 *  {code, date, type, half}. half = 'am' | 'pm' | null from the leave type's own config (APR_LV_TYPES[type].half), never guessed from the name; no type has
 *  one yet, so it is null until the form asks which half. complete:true only when the whole read worked and every day has an employee code: a school
 *  that cannot say who is away must not look like "nobody is" to a sync that removes absences. A bad window or a read failure is a refusal (counts only). */
function pdrGameLeaveDays_(campusId, p) {
  const from = String(p.from || '').trim(), to = String(p.to || '').trim();
  if (!aprLvParseISO_(from) || !aprLvParseISO_(to) || to < from || aprLvDaysBetween_(from, to) + 1 > APR_LV_MAX_QUERY_DAYS) return { success: false, error: 'bad_input' };
  let days;
  try { days = aprLvAttachCodes_(aprLvApprovedDays_(aprValues_(), { from: from, to: to, email: '', campusId: campusId }, aprLvHolidays_)); }
  catch (err) { Logger.log('gamePdrLeaveDays: read failed'); return { success: false, error: 'unavailable' }; }
  const out = days.map(function (d) { const t = APR_LV_TYPES[d.type]; return { code: d.employeeCode, date: d.date, type: d.type, half: (t && t.half) || null }; });
  const complete = out.every(function (d) { return d.code; });
  Logger.log('gamePdrLeaveDays: ' + campusId + ' ' + out.length + ' days, complete=' + complete);
  return { success: true, data: { ok: true, complete: complete, days: out } };
}

/** the header and this school's rows of the Daily Reports tab (CampusId is column 3) and the Planned Activities tab (CampusId is column 2), as displayed */
function pdrGameExport_(campusId) {
  const tab = function (sheet, col) {
    const v = sheet.getDataRange().getDisplayValues();
    return v.slice(0, 1).concat(v.slice(1).filter(function (r) { return String(r[col] || '').trim().toUpperCase() === campusId; }));
  };
  return { ok: true, daily: tab(pdrDailyReportsSheet_(), 2), planned: tab(pdrPlannedActivitiesSheet_(), 1) };
}

// gameSsDashboard {} (N4, 14 Nov): the old SS Dashboard tab (action=ssdashboard) for ONE school, staff names and counts only. No email
// leaves: an evaluator shows as their Allowlist name, else their Employee Master name, else 'An evaluator'. No per-SS history or
// per-line scores. Rubber-stamp flags are worked out from this school's SS only, so another school's evaluators never show.
function pdrGameSsDashboard_(campusId) {
  const all = ssDashboardAll_({ campusId: campusId }).roles, school = campusId.replace('LMS', 'LMS ');
  const byEmail = {}, allow = pdrAllowlistRows_(), codes = tpAuthEmailToCode_();
  for (let i = 1; i < allow.length; i++) { const e = String(allow[i][0] || '').trim().toLowerCase(), n = String(allow[i][1] || '').trim(); if (e && n) byEmail[e] = n; }
  const evaluator = function (email) { return byEmail[email] || (codes[email] && ssEmployeeNameById_(codes[email])) || 'An evaluator'; };
  const nameOnly = function (s) { const i = s.indexOf(' '); return i > 0 ? s.slice(i + 1).trim() : s; }; // "CODE Name" -> "Name"
  return { ok: true, roles: ACTIVE_SS_ROLES.filter(function (k) { return all[k]; }).map(function (k) {
    const r = all[k], rows = r.roster.filter(function (x) { return x.school === school; });
    const subs = [];
    rows.forEach(function (x) { x.history.forEach(function (h) { subs.push({ evaluatorEmail: h.evaluatorEmail, total: h.total }); }); });
    return { role: k, label: r.label, month: r.monthLabel, cycle: r.cycleLabel, quota: r.quotaPerMonth, outOf: r.rubricMax * r.rubricTitles.length,
      met: rows.filter(function (x) { return x.quotaMetThisMonth; }).length, total: rows.length,
      staff: rows.map(function (x) { return { name: nameOnly(x.employee), month: x.submissionsThisMonth, cycle: x.submissionsThisCycle,
        avg: x.avgTotal, last: x.lastSubmission ? Utilities.formatDate(new Date(x.lastSubmission), 'Asia/Kolkata', 'yyyy-MM-dd') : null }; }),
      flags: ssRubberStampFlags_(subs).map(function (f) { return { evaluator: evaluator(f.evaluatorEmail), count: f.submissionCount }; }) };
  }) };
}

/** done1, done2, … in order, up to the first gap */
function pdrGameList_(params, prefix) {
  const out = [];
  for (let i = 1; params && typeof params[prefix + i] === 'string'; i++) out.push(params[prefix + i]);
  return out;
}

function pdrGameKeyOk_(body) {
  const want = String(PropertiesService.getScriptProperties().getProperty('GAME_KEY') || '').trim();
  const got = body && typeof body.key === 'string' ? body.key.trim() : '';
  if (!want || !got) return false;
  let diff = want.length ^ got.length;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i % got.length);
  return diff === 0;
}

/** An old function's {success:false, error:'<sentence>'} as a business refusal code (contract §4); its sentence never leaves. */
function pdrGameRefusal_(error) {
  const e = String(error || '');
  const code = /in progress/i.test(e) ? 'busy' : /not found/i.test(e) ? 'not_found' : /current choice/i.test(e) ? 'not_a_choice' : 'bad_input';
  return { success: true, data: { ok: false, code: code } };
}

/** main.gs's doPost sends every gamePdr* / gameSs* action here, before (and instead of) the Google ID token check. */
function pdrGame_(body) {
  if (!pdrGameKeyOk_(body)) return { success: false, error: 'not_authorized' };
  const route = PDR_GAME_ROUTES_[String(body.action || '').toLowerCase()];
  const campusId = String(body.campus || '').trim().toUpperCase(), role = String(body.role || '');
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const roles = route && route.roles ? route.roles : ['principal', 'owner']; // a route may name its own roles (N2: the teacher's My week)
  if (!route || !/^LMS[1-6]$/.test(campusId) || roles.indexOf(role) < 0) return { success: false, error: 'not_authorized' };
  if (route.writes && (role !== 'principal' || !/^[^@\s]+@[^@\s]+$/.test(email))) return { success: false, error: 'not_authorized' };
  if (route.actor && !/^[^@\s]+@[^@\s]+$/.test(email)) return { success: false, error: 'not_authorized' };
  const params = body.params && typeof body.params === 'object' ? body.params : {};
  const out = route.run({ email: email, campusId: campusId, roles: [role === 'owner' ? 'Owner' : role === 'teacher' ? 'Teacher' : 'Principal'], game: true }, params);
  if (!out.success) return pdrGameRefusal_(out.error);
  return out.data !== undefined ? out : { success: true, data: { ok: true } };
}

// ── School calendar export for the game's native calendar (B6, 26 Nov 2026) ─────────────────────────────────────────────
// The game now keeps the school calendar in Supabase (school_calendar_events, migration 1000). Google stays where the dates are kept; this writes what the
// game needs into a "School Calendar" tab of the Daily Reports workbook: every school's official-calendar events (45 days back, 400 ahead) and the events
// tagged SS on each Principal's own calendar (45 back, 14 ahead). Run exportSchoolCalendar() from the editor (Run menu), then File > Download > CSV of that tab;
// db/import/school-calendar.mjs reads it. Re-run when dates change; the importer's --update drops what moved or went. Reads Calendar only; writes only that tab.
// Columns: Campus, Kind (official | ss), Title, Start, End (ISO dates, End inclusive), AllDay.
function exportSchoolCalendar() {
  const now = new Date(), day = 86400000, rows = [['Campus', 'Kind', 'Title', 'Start', 'End', 'AllDay']];
  const iso = function (d) { return Utilities.formatDate(d, 'Asia/Kolkata', 'yyyy-MM-dd'); };
  const add = function (campus, kind, ev) {
    const allDay = ev.isAllDayEvent(), start = ev.getStartTime(), end = allDay ? new Date(ev.getEndTime().getTime() - 1) : ev.getEndTime();   // an all-day end is exclusive
    rows.push([campus, kind, ev.getTitle(), iso(start), iso(end < start ? start : end), allDay ? 'TRUE' : 'FALSE']);
  };
  Object.keys(PDR_SCHOOL_CALENDAR_IDS).forEach(function (campus) {
    const cal = CalendarApp.getCalendarById(PDR_SCHOOL_CALENDAR_IDS[campus]);
    if (cal) cal.getEvents(new Date(now.getTime() - 45 * day), new Date(now.getTime() + 400 * day)).forEach(function (ev) { add(campus, 'official', ev); });
  });
  Object.keys(PDR_PRINCIPAL_PERSONAL_CALENDARS).forEach(function (campus) {
    const cal = CalendarApp.getCalendarById(PDR_PRINCIPAL_PERSONAL_CALENDARS[campus]);
    if (cal) cal.getEvents(new Date(now.getTime() - 45 * day), new Date(now.getTime() + 14 * day)).forEach(function (ev) { if (/\bSS\b/.test(ev.getTitle())) add(campus, 'ss', ev); });
  });
  const ss = SpreadsheetApp.openById(PDR_DAILY_REPORTS_SHEET_ID);
  const sh = ss.getSheetByName('School Calendar') || ss.insertSheet('School Calendar');
  sh.clearContents();
  sh.getRange(1, 1, rows.length, 6).setNumberFormat('@').setValues(rows);
  Logger.log('School Calendar tab written: ' + (rows.length - 1) + ' rows.');
}
