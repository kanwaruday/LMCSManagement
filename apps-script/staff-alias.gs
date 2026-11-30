// staff-alias.gs (Roster project): every staff member below Principal gets their EMPLOYEE CODE as an extra email address on their own Google account
// (Uday via Jarvis, 30 Nov: "add employee codes as email aliases ... everyone below the principals ... something like kel25_05_123").
//   code KEL/25/05/123  ->  kel25_05_123@lms.org.in      (lower case, the first "/" dropped, every other "/" an underscore: always TWO underscores;
//                                                         student ids such as kel2794_26 have ONE, so the two can never collide)
// Why the Roster and not a one-off script: the Roster already runs as the Workspace super-admin with the AdminDirectory service, so there is no service account, no
// domain-wide delegation and no new secret; the call is key-gated exactly like af-video / staff-logins (ROSTER_GAME_KEY in the body, afvKeyOk_).
// WHO is in: Jarvis's private rows file (never committed) decides; this action only receives employee codes (at most 200 a call) and resolves each to its active
// staff row and sign-in email through gameStaffLogins_ (EmpMaster Status + EmpPersonal AuthEmail). A code with no active row or no email is counted, never guessed.
// DRY BY DEFAULT: { action:'gameStaffAliases', key, codes:[...], mode?:'dry'|'live' }. Anything but mode:'live' changes nothing. The reply is COUNTS ONLY:
//   { asked, resolved, no_login, refused_pattern, duplicate_user, would_add, already_present, conflict, unchecked, added, failed }
//   already_present = the alias is already an alias of THAT user (idempotent re-runs land here)
//   duplicate_user  = this account already has an employee-code alias (a different one, from an earlier run or an earlier code in this call): never a second
//   conflict        = the address already exists as a user, a group, or an alias of someone else (never touched)
//   unchecked       = the Directory could not be asked (quota or error): not added, retry later
// LIVE adds only would_add rows, one alias per user, and refuses any alias that does not match the pattern. Logs and replies carry no name, code or address.
// Scopes (projects.json roster.manifest; the owner clicks Allow once). Every Directory call here and the scope that lets it run (a test fails if a call has no scope):
//   AdminDirectory.Users.Aliases.list    admin.directory.user.alias            (read this user's aliases: is it already there?)
//   AdminDirectory.Users.get             admin.directory.user.readonly         ("see staff account details, read-only": does the address already exist as a user or someone's alias?)
//   AdminDirectory.Groups.get            admin.directory.group.readonly        (does the address already exist as a group?)
//   AdminDirectory.Users.Aliases.insert  admin.directory.user.alias            (WRITE: add the alias, live mode only)
// House rule: shared globals are `var X = X || ...`, never const/let at top level.

var GSA_MAX_CODES = GSA_MAX_CODES || 200;   // each code costs up to four Directory calls: a call must finish inside Apps Script's six minutes
var GSA_ALIAS_RE = GSA_ALIAS_RE || /^[a-z]{2,5}\d{2}_\d{2}_\d{1,5}$/;   // staff aliases: two underscores. Students (kel2794_26) have one.

/** the alias local part for an employee code, or '' when the code does not have the staff shape (KEL/25/05/123) */
function gsaLocal_(code) {
  const m = /^([A-Z]{2,5})\/(\d{2})\/(\d{2})\/(\d{1,5})$/.exec(String(code == null ? '' : code).trim().toUpperCase());
  if (!m) return '';
  const local = (m[1] + m[2] + '_' + m[3] + '_' + m[4]).toLowerCase();
  return GSA_ALIAS_RE.test(local) ? local : '';
}

/** the alias address on the SAME domain as the user's own address, or '' */
function gsaAlias_(code, email) {
  const local = gsaLocal_(code), at = String(email || '').lastIndexOf('@');
  return local && at > 0 ? local + email.slice(at).toLowerCase() : '';
}

/** 'present' (already this user's alias) | 'has_other' (the user already has a DIFFERENT staff-shaped alias) | 'conflict' (the address exists as something else) | 'free' | 'unchecked' (the Directory could not be asked) */
function gsaState_(alias, email) {
  const is404 = function (err) { return /not found|resource not found|invalid resource id|404/i.test(String(err && err.message || err)); };
  try {
    const mine = AdminDirectory.Users.Aliases.list(email).aliases || [];
    const names = mine.map(function (a) { return String(a.alias || '').toLowerCase(); });
    if (names.indexOf(alias) !== -1) return 'present';
    if (names.some(function (n) { return GSA_ALIAS_RE.test(n.split('@')[0]); })) return 'has_other';   // ONE staff alias per user across runs: this account already has a different employee-code alias
  } catch (err) { return 'unchecked'; }
  try { AdminDirectory.Users.get(alias); return 'conflict'; } catch (err) { if (!is404(err)) return 'unchecked'; }       // a user, or an alias of any user
  try { AdminDirectory.Groups.get(alias); return 'conflict'; } catch (err2) { if (!is404(err2)) return 'unchecked'; }     // a group (or a group's alias)
  return 'free';
}

function gameStaffAliases_(b) {
  if (!b || !afvKeyOk_(b.key)) return { success: false, error: 'not_authorized' };
  if (Object.keys(b).some(function (k) { return k !== 'action' && k !== 'key' && k !== 'codes' && k !== 'mode'; })) return { success: false, error: 'bad_input' };   // an unknown field is refused, never ignored (a typo must not turn a dry run into something else)
  if (b.mode !== undefined && b.mode !== 'dry' && b.mode !== 'live') return { success: false, error: 'bad_input' };
  const live = b.mode === 'live';
  const codes = Array.isArray(b.codes) ? b.codes.map(function (c) { return String(c == null ? '' : c).trim().toUpperCase(); }) : [];
  if (!codes.length || codes.length > GSA_MAX_CODES || codes.some(function (c) { return !/^[A-Z0-9_\/-]{1,20}$/.test(c); })) return { success: false, error: 'bad_input' };
  const got = gameStaffLogins_({ key: b.key, codes: codes });
  if (!got || !got.success) return { success: false, error: (got && got.error) || 'sheet_shape' };
  const out = { asked: codes.length, resolved: got.staff.length, no_login: codes.length - got.staff.length, refused_pattern: 0, duplicate_user: 0, would_add: 0, already_present: 0, conflict: 0, unchecked: 0, added: 0, failed: 0 };
  const seen = {}, seenUser = {};
  got.staff.forEach(function (s) {
    const alias = gsaAlias_(s.code, s.email);
    if (!alias || !GSA_ALIAS_RE.test(alias.split('@')[0]) || seen[alias]) { out.refused_pattern++; return; }   // not the staff shape, or two codes mapping to one address
    const uk = String(s.email).toLowerCase();
    if (seenUser[uk]) { out.duplicate_user++; return; }   // ONE alias per user: a second code for the same account (any letter case) is counted, never added
    seen[alias] = true; seenUser[uk] = true;
    const st = gsaState_(alias, s.email);
    if (st === 'present') { out.already_present++; return; }
    if (st === 'has_other') { out.duplicate_user++; return; }   // counted like a second code in the same call, never a second alias
    if (st === 'conflict') { out.conflict++; return; }
    if (st === 'unchecked') { out.unchecked++; return; }
    out.would_add++;
    if (!live) return;
    try { AdminDirectory.Users.Aliases.insert({ alias: alias }, s.email); out.added++; } catch (err) { out.failed++; }
  });
  try { Logger.log('[staff-alias] ' + (live ? 'live ' : 'dry ') + JSON.stringify(out)); } catch (e) { /* never breaks the call */ }
  out.success = true; out.mode = live ? 'live' : 'dry';
  return out;
}
