// ═══════════════════════════════════════════════════════════════════
// Payroll Backend -- attendance sheet upload from the game (N3, 8 Dec 2026; Uday: "on the Payroll portal ensure there is a space to upload
// this kind of information manually, till the time that our daily sign in for attendance is not sorted").
//
// The ERP's "AttendanceTemplate" (one row per person, one file per school) is read IN THE BROWSER; the game sends only the code and the
// nine numbers below. This file turns them into the month's leave the way the old page's template upload does: it calls payUploadLeave_,
// which calls payLeaveConvert_ (bye-laws OO-09/26: weights, charged to Comp first, then CL, then unpaid). There is NO second copy of the rule.
// Owner only (same gate as game-pay.gs: the key, then the verified email against this project's Allowlist), only for a school the proxy
// gives this Owner. Three actions, none locks, runs or pays anything:
//   gamePayLeaveStage   one part of the file (the proxy limits a parameter to 500 characters) into the script cache; nothing else.
//   gamePayLeavePreview the whole staged file -> per person: counts, leave charged, Comp/CL used, unpaid, paid days, the paid days now,
//                       and whether the pay changes; plus the codes that matched no one at this school. Read-only.
//   gamePayLeaveApply   the same file again, all or nothing, only when the Owner's confirmation matches what the file now shows.
// Remarks and names never leave the browser. 'Game Actions' gets the file name and counts, never a figure or a remark.
// ═══════════════════════════════════════════════════════════════════

const GAME_PAY_LEAVE_ACTIONS = ['gamePayLeaveStage', 'gamePayLeavePreview', 'gamePayLeaveApply'];

// THE mapping table (Uday confirms it; a change is one line). Each entry: the ERP column -> where it goes. A row is sent as
// [code, then these columns in this order]. The browser (app/src/hr/payroll/attendanceSheet.ts) lists the same columns in the same order and a test
// on each side pins it. Defaults, Uday to confirm: Leave = Single Leave; SpecialDayAbsent = Special Day with no notice; Opening = CL balance.
// Ignored on purpose: TotalDays, PresentDays (always 30), Closing, Remarks, EmpName, Designation.
const GAME_PAY_LEAVE_COLS = [['Opening', 'clBalance'], ['CL', 'casual'], ['LateLeave', 'late'], ['ShortLeave', 'short'], ['HalfDay', 'half'],
  ['Leave', 'single'], ['Absent', 'absent'], ['SpecialDayAbsent', 'sdNone'], ['CompensatoryLeave', 'comp']];
const GAME_PAY_LEAVE_COMP_BALANCE = 0; // the sheet carries no Comp balance
const GAME_PAY_LEAVE_CODE_RE = /^[A-Z]{3}\/\d{2}\/\d{2}\/\d{1,4}$/;
const GAME_PAY_LEAVE_UPLOAD_RE = /^[A-Za-z0-9]{12,32}$/;
const GAME_PAY_LEAVE_MAX_ROWS = 120, GAME_PAY_LEAVE_MAX_PARTS = 30;

function gamePayLeaveKey_(upload, part) { return 'glv_' + upload + '_' + part; }

/** one decoded row -> { code, balance, counts } or a plain refusal */
function gamePayLeaveRow_(r, n) {
  if (!Array.isArray(r) || r.length !== 1 + GAME_PAY_LEAVE_COLS.length) throw new Error('Row ' + n + ' is not in the right shape.');
  const code = String(r[0] || '').trim();
  if (!GAME_PAY_LEAVE_CODE_RE.test(code)) throw new Error('Row ' + n + ': the code is not a staff code.');
  const counts = {};
  let balance = '';
  GAME_PAY_LEAVE_COLS.forEach(function (c, i) {
    const v = r[i + 1];
    if (typeof v !== 'number' || !isFinite(v) || v < 0) throw new Error(code + ': ' + c[0] + ' is not a number.');
    if (c[1] === 'clBalance') { if (v > 366) throw new Error(code + ': ' + c[0] + ' is too large.'); balance = v; return; }
    if (v !== Math.floor(v) || v > 99) throw new Error(code + ': ' + c[0] + ' must be a whole number.');
    if (v) counts[c[1]] = v;
  });
  return { code: code, counts: counts, clBalance: balance, compBalance: GAME_PAY_LEAVE_COMP_BALANCE };
}

function gamePayLeaveStage_(p) {
  const upload = String(p.upload || ''), part = Number(p.part), parts = Number(p.parts);
  if (!GAME_PAY_LEAVE_UPLOAD_RE.test(upload) || !(parts >= 1 && parts <= GAME_PAY_LEAVE_MAX_PARTS) || !(part >= 0 && part < parts) || part !== Math.floor(part)) throw new Error('That part of the file is not valid.');
  let rows;
  try { rows = JSON.parse(String(p.rows || '')); } catch (err) { throw new Error('That part of the file is not valid.'); }
  if (!Array.isArray(rows)) throw new Error('That part of the file is not valid.');
  rows.forEach(function (r, i) { gamePayLeaveRow_(r, i + 1); });
  CacheService.getScriptCache().put(gamePayLeaveKey_(upload, part), JSON.stringify(rows), 21600);
}

/** the whole staged file, or a plain refusal when a part is missing; every row checked again; a code twice refused */
function gamePayLeaveRead_(p) {
  const upload = String(p.upload || ''), parts = Number(p.parts);
  if (!GAME_PAY_LEAVE_UPLOAD_RE.test(upload) || !(parts >= 1 && parts <= GAME_PAY_LEAVE_MAX_PARTS)) throw new Error('That file is not valid.');
  const cache = CacheService.getScriptCache();
  const all = [];
  for (let i = 0; i < parts; i++) {
    const t = cache.get(gamePayLeaveKey_(upload, i));
    if (!t) throw new Error('The file did not arrive in full. Choose it again.');
    JSON.parse(t).forEach(function (r) { all.push(r); });
  }
  if (!all.length || all.length > GAME_PAY_LEAVE_MAX_ROWS) throw new Error('The file has ' + (all.length ? 'too many rows' : 'no rows') + '.');
  const seen = {};
  return all.map(function (r, i) {
    const row = gamePayLeaveRow_(r, i + 1);
    if (seen[row.code]) throw new Error(row.code + ' is in the file twice.');
    seen[row.code] = true;
    return row;
  });
}

/** code -> school for everyone on the Salary Master in force this month (the same rule payUploadLeave_ matches by) */
function gamePayLeaveWho_(ss, ctx) {
  const best = {}, out = {};
  payRows_(ss.getSheetByName('Salary Master')).forEach(function (r) {
    const eff = payDate_(r['Effective From']), code = String(r['Employee Code']).trim();
    if (eff && eff <= ctx.monthEnd && (!best[code] || eff >= best[code])) { best[code] = eff; out[code] = payEntity_(r['Entity']); }
  });
  return out;
}

/** read-only: split the file into this school's people and the rest, run payUploadLeave_ in preview, and set it beside the paid days now */
function gamePayLeaveBuild_(ss, month, school, rows) {
  const ctx = payCheckMonth_(month);
  if (payLocks_(ss, month)[school]) throw new Error(school + ' is locked for ' + month + '. Leave goes into next month as Adjustments.');
  const who = gamePayLeaveWho_(ss, ctx);
  const mine = rows.filter(function (r) { return who[r.code] === school; });
  const unmatched = rows.filter(function (r) { return who[r.code] !== school; }).map(function (r) { return r.code; });
  const roleOf = payJobRoles_(payOpenById_(PAY_RATES_SHEET_ID));
  const designation = {}, current = {};
  payRows_(ss.getSheetByName('Salary Master')).forEach(function (r) { designation[String(r['Employee Code']).trim()] = String(r['Designation'] || ''); });
  payForMonth_(ss, 'Monthly Inputs', month).forEach(function (r) { current[String(r['Employee Code']).trim()] = r['Paid Days']; });
  const d = { month: month, vacDays: {}, rows: mine.map(function (r) { return { code: r.code, counts: r.counts, clBalance: r.clBalance, compBalance: r.compBalance, vacRule: roleOf(designation[r.code]) }; }) };
  const people = payUploadLeave_(ss, d, { email: '' }, true).map(function (o) {
    const days = o.paidDays + o.unpaidLeave + o.vacUnpaid; // the days the person was employed this month
    const now = current[o.code] === undefined || current[o.code] === '' ? days : Number(current[o.code]);
    return { code: o.code, name: o.name, counts: o.input.counts, charged: o.charged, compUsed: o.compUsed, clUsed: o.clUsed, unpaidLeave: o.unpaidLeave,
      paidDays: o.paidDays, paidDaysNow: now, changesPay: payRound2_(now) !== o.paidDays, clears: !!o.clear, notes: o.notes.slice(0, 3).map(function (t) { return String(t).slice(0, 120); }) };
  });
  const matched = {}; people.forEach(function (x) { matched[x.code] = true; });
  // a row with nothing in it and no earlier record is not an error: it simply changes nothing
  const quiet = mine.filter(function (r) { return !matched[r.code]; }).map(function (r) { return r.code; });
  return { d: d, people: people, unmatched: unmatched, quiet: quiet };
}

function gamePayLeaveRun_(body, caller, p, schools) {
  const action = String(body.action);
  if (GAME_PAY_LEAVE_ACTIONS.indexOf(action) === -1) return { success: false, error: 'unknown_action' };
  try {
    if (action === 'gamePayLeaveStage') { gamePayLeaveStage_(p); return gamePayOk_({ staged: true }); }
    const month = String(p.month || ''), school = payEntity_(p.school);
    payCheckMonth_(month);
    if (schools.indexOf(school) === -1) return gamePayNo_('not_found');
    const rows = gamePayLeaveRead_(p);
    if (action === 'gamePayLeavePreview') {
      gamePayAudit_(caller.email, 'LeavePreview', month);
      const b = gamePayLeaveBuild_(payOpen_(), month, school, rows);
      return gamePayOk_({ month: month, school: school, people: b.people, unmatched: b.unmatched, quiet: b.quiet, rows: rows.length });
    }
    // apply: nothing is written unless the Owner's confirmation is exactly what this file shows now
    const fileName = String(p.file || '').replace(/[^\w .()-]/g, '').slice(0, 80);
    let out = null;
    gamePayWrite_(month, function (ss) {
      const b = gamePayLeaveBuild_(ss, month, school, rows);
      const changed = b.people.filter(function (x) { return x.changesPay; }).length;
      if (String(p.changed) !== String(changed) || String(p.skipped) !== String(b.unmatched.length)) throw new Error('The file now shows something different from what you confirmed. Check it again.');
      payUploadLeave_(ss, b.d, caller, false);
      out = { people: b.people.length, changed: changed, skipped: b.unmatched.length };
    });
    gamePayLog_(caller.email, 'attendance sheet: ' + fileName + ' (' + out.people + ' people, ' + out.changed + ' changed, ' + out.skipped + ' skipped)', month, school);
    return gamePayOk_(out);
  } catch (err) { return gamePayNo_('refused', gamePaySay_(err)); }
}

/** Counts only, for Jarvis to run from the editor (no argument = last month): how many people are on the Salary Master in force per school, against GAME_PAY_LEAVE_MAX_ROWS.
 *  Prints nothing personal; returns { month, perSchool: {LMS1: n, ...}, biggest, limit, fits }. Read-only. */
function gamePayLeaveFit_(month) {
  const now = new Date();
  const m = month || new Date(now.getFullYear(), now.getMonth() - 1, 1).getFullYear() + '-' + String(new Date(now.getFullYear(), now.getMonth() - 1, 1).getMonth() + 1).padStart(2, '0');
  const who = gamePayLeaveWho_(payOpen_(), payCheckMonth_(m));
  const per = {};
  Object.keys(who).forEach(function (c) { per[who[c]] = (per[who[c]] || 0) + 1; });
  const biggest = Math.max.apply(null, Object.keys(per).map(function (k) { return per[k]; }).concat([0]));
  return { month: m, perSchool: per, biggest: biggest, limit: GAME_PAY_LEAVE_MAX_ROWS, fits: biggest <= GAME_PAY_LEAVE_MAX_ROWS };
}
