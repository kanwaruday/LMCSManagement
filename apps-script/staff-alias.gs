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
//   unchecked       = the Directory could not be asked (quota or error): not added, retry later; error_classes says why, as counts per fixed class (not_enabled, auth, forbidden, quota, not_found, other), never a message
// LIVE adds only would_add rows, one alias per user, and refuses any alias that does not match the pattern. Logs and replies carry no name, code or address.
// Scopes (projects.json roster.manifest; the owner clicks Allow once). Every Directory call here and the scope that lets it run (a test fails if a call has no scope):
//   AdminDirectory.Users.Aliases.list    admin.directory.user.alias            (read this user's aliases: is it already there?)
//   AdminDirectory.Users.get             admin.directory.user.readonly         ("see staff account details, read-only": does the address already exist as a user or someone's alias?)
//   AdminDirectory.Groups.get            admin.directory.group.readonly        (does the address already exist as a group?)
//   AdminDirectory.Users.Aliases.insert  admin.directory.user.alias            (WRITE: add the alias, live mode only)
//   AdminDirectory.Groups.list           admin.directory.group.readonly        (gsaSelfTest only, from the editor: one group, read)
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

/** the CLASS of a Directory error, from a fixed list, so a dry run can say WHY a check failed without ever returning a message (messages can carry an address):
 *  not_enabled (the Admin SDK API or the advanced service is not switched on for this script), auth (consent not given / scope missing), forbidden (the account may not read
 *  the Directory: not a super-admin, or the domain blocks API access), quota (rate or daily limit), not_found, other */
function gsaClass_(err) {
  const m = String(err && err.message || err);
  if (/is not defined/i.test(m) && /AdminDirectory/.test(m)) return 'not_enabled';
  if (/has not been used|is disabled|accessNotConfigured|not been enabled|enable the api|service not enabled|Admin SDK API/i.test(m)) return 'not_enabled';
  if (/authorization is required|authorization required|insufficient permission|insufficient authentication|invalid_grant|unauthenticated|missing required scope|scope|do not have permission to call|required permissions?:/i.test(m)) return 'auth';
  if (/not authorized to access this resource|forbidden|\b403\b|permission denied|access denied|not an admin|admin access/i.test(m)) return 'forbidden';
  if (/quota|rate limit|ratelimit|too many|limit exceeded|\b429\b/i.test(m)) return 'quota';
  if (/not found|resource not found|invalid resource id|\b404\b/i.test(m)) return 'not_found';
  return 'other';
}

/** a SAFE fingerprint of an exception for the dry reply: its NAME (letters only), its HTTP status when it has one (digits only), and WHICH call failed (a fixed label). Never the message
 *  (messages can carry an address). e.g. 'GoogleJsonResponseException:403/users_get', 'ReferenceError:0/aliases_list'. The status comes from err.details.code (Apps Script's
 *  GoogleJsonResponseException) or a bare 3-digit 4xx/5xx in the message; 0 when none. */
function gsaDetail_(err, call) {
  const name = String(err && err.name || 'Error').replace(/[^A-Za-z]/g, '').slice(0, 40) || 'Error';
  let code = err && err.details && err.details.code != null ? String(err.details.code).replace(/\D/g, '').slice(0, 3) : '';
  if (!code) { const m = /\b([45]\d\d)\b/.exec(String(err && err.message || '')); code = m ? m[1] : '0'; }
  return name + ':' + code + '/' + call;
}
/** a FIXED token for the shape of an exception message, from a whitelist of Apps Script phrases; a message that matches none is 'unknown'. The text itself is never returned. */
function gsaShape_(err) {
  const m = String(err && err.message || err);
  const T = [['perm_required', /do not have permission to call/i], ['invalid_arg', /invalid argument/i], ['null_arg', /cannot be null|argument cannot|missing required parameter/i], ['request_failed', /request failed for/i],
    ['service_error', /service error|service .* (is|was) not|backend error/i], ['unexpected', /unexpected error/i], ['timeout', /timed out|timeout/i], ['not_defined', /is not defined/i], ['type_error', /is not a function|cannot read propert|undefined/i],
    ['domain', /domain/i], ['user_key', /userkey/i]];
  for (let i = 0; i < T.length; i++) if (T[i][1].test(m)) return T[i][0];
  return 'unknown';
}
/** the scope names this project's manifest declares (projects.json roster.manifest; a test keeps the two equal). Only these EXACT names are ever reported from a message. */
var GSA_SCOPE_NAMES = GSA_SCOPE_NAMES || ['spreadsheets', 'drive', 'script.external_request', 'script.scriptapp', 'admin.directory.user.alias', 'admin.directory.user.readonly',
  'admin.directory.group.readonly', 'admin.directory.group.member.readonly', 'gmail.send'];
/** the scope NAMES a message mentions: a captured name (https://www.googleapis.com/auth/<name>) is kept ONLY when it is EXACTLY one of GSA_SCOPE_NAMES (after trimming a trailing
 *  '.' or '-' from sentence punctuation); everything else, including text glued onto a URL (an address, a name), is dropped. At most 8, never anything but those fixed names. */
function gsaScopesIn_(err) {
  const known = {}, seen = {}, out = [], re = /https:\/\/www\.googleapis\.com\/auth\/([a-z0-9._-]{1,80})/g, m = String(err && err.message || '');
  GSA_SCOPE_NAMES.forEach(function (n) { known[n] = true; });
  let x;
  while ((x = re.exec(m)) !== null && out.length < 8) { const n = x[1].replace(/[.-]+$/, ''); if (known[n] && !seen[n]) { seen[n] = true; out.push(n); } }
  return out;
}
/** the scope NAMES (from GSA_SCOPE_NAMES only) that THIS running token really carries, read from Google's tokeninfo for the script's own OAuth token: shows what the web app is granted
 *  (the editor can hold a different grant). [] when it cannot be read. Never the token, never an address. */
function gsaTokenScopes_() {
  try {
    const r = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo', { method: 'post', payload: { access_token: ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    const have = String(JSON.parse(r.getContentText()).scope || '').split(/\s+/).map(function (u) { return u.replace('https://www.googleapis.com/auth/', ''); });
    return GSA_SCOPE_NAMES.filter(function (n) { return have.indexOf(n) !== -1; });
  } catch (e) { return []; }
}
function gsaCount_(errs, key) { errs[key] = (errs[key] || 0) + 1; }

/** 'present' (already this user's alias) | 'has_other' (the user already has a DIFFERENT staff-shaped alias) | 'conflict' (the address exists as something else) | 'free' | 'unchecked' (the Directory could not be asked;
 *  its error class is counted in errs, never its message) */
function gsaState_(alias, email, errs, detail, shape, scopes) {
  detail = detail || {}; shape = shape || {}; scopes = scopes || {};
  const miss = function (err, call) { const c = gsaClass_(err); if (c === 'not_found' && call !== 'aliases_list') return false;   /* a 404 on the address itself = it does not exist: expected, not an error */ gsaCount_(detail, gsaDetail_(err, call)); gsaCount_(shape, gsaShape_(err)); gsaScopesIn_(err).forEach(function (n) { scopes[n] = true; }); if (c === 'not_found') return false; gsaCount_(errs, c); return true; };   // true = a real failure (counted); a 404 means "does not exist"
  try {
    const mine = AdminDirectory.Users.Aliases.list(email).aliases || [];
    const names = mine.map(function (a) { return String(a.alias || '').toLowerCase(); });
    if (names.indexOf(alias) !== -1) return 'present';
    if (names.some(function (n) { return GSA_ALIAS_RE.test(n.split('@')[0]); })) return 'has_other';   // ONE staff alias per user across runs: this account already has a different employee-code alias
  } catch (err) { if (!miss(err, 'aliases_list')) gsaCount_(errs, 'not_found'); return 'unchecked'; }   // the user itself was not found: unchecked too
  try { AdminDirectory.Users.get(alias); return 'conflict'; } catch (err) { if (miss(err, 'users_get')) return 'unchecked'; }       // a user, or an alias of any user
  try { AdminDirectory.Groups.get(alias); return 'conflict'; } catch (err2) { if (miss(err2, 'groups_get')) return 'unchecked'; }     // a group (or a group's alias)
  return 'free';
}

/** Run from the script editor (not callable from outside): runs EXACTLY the helper the web path uses (gsaState_) on ONE synthetic address that does not exist, for the running
 *  admin's own account, plus one group page. Logs states, classes and the safe detail fingerprints, never an address. 'free' with no detail = the web path's lookups all work.
 *  Nothing is written. Also makes Google show the consent screen. */
function gsaSelfTest() {
  const out = { state: '', errors: {}, detail: {}, shape: {}, scopes: {}, groups: 'ok' };
  try {
    const me = String(Session.getEffectiveUser().getEmail()), at = me.lastIndexOf('@');
    out.state = gsaState_('zz00_00_0' + me.slice(at).toLowerCase(), me, out.errors, out.detail, out.shape, out.scopes);   // the same call the web path makes for a staff row; the alias cannot exist
  } catch (err) { out.state = 'threw'; gsaCount_(out.detail, gsaDetail_(err, 'selftest')); }
  try { AdminDirectory.Groups.list({ customer: 'my_customer', maxResults: 1 }); } catch (err) { out.groups = gsaClass_(err); gsaCount_(out.detail, gsaDetail_(err, 'groups_list')); }
  out.scopes = Object.keys(out.scopes); out.token_scopes = gsaTokenScopes_();
  Logger.log('[staff-alias] selftest ' + JSON.stringify(out));
  return out;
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
  const out = { asked: codes.length, resolved: got.staff.length, no_login: codes.length - got.staff.length, refused_pattern: 0, duplicate_user: 0, would_add: 0, already_present: 0, conflict: 0, unchecked: 0, added: 0, failed: 0, dotless_auth: 0 };
  const seen = {}, seenUser = {}, errs = {}, detail = {}, shape = {}, scopes = {};
  got.staff.forEach(function (s) {
    if (String(s.email).split('@')[0].indexOf('.') === -1) out.dotless_auth++;   // a count only: sign-in emails with no dot before the @ (the first.last form is the real one)
    const alias = gsaAlias_(s.code, s.email);
    if (!alias || !GSA_ALIAS_RE.test(alias.split('@')[0]) || seen[alias]) { out.refused_pattern++; return; }   // not the staff shape, or two codes mapping to one address
    const uk = String(s.email).toLowerCase();
    if (seenUser[uk]) { out.duplicate_user++; return; }   // ONE alias per user: a second code for the same account (any letter case) is counted, never added
    seen[alias] = true; seenUser[uk] = true;
    const st = gsaState_(alias, s.email, errs, detail, shape, scopes);
    if (st === 'present') { out.already_present++; return; }
    if (st === 'has_other') { out.duplicate_user++; return; }   // counted like a second code in the same call, never a second alias
    if (st === 'conflict') { out.conflict++; return; }
    if (st === 'unchecked') { out.unchecked++; return; }
    out.would_add++;
    if (!live) return;
    try { AdminDirectory.Users.Aliases.insert({ alias: alias }, s.email); out.added++; } catch (err) { out.failed++; gsaCount_(errs, gsaClass_(err)); gsaCount_(detail, gsaDetail_(err, 'aliases_insert')); gsaCount_(shape, gsaShape_(err)); gsaScopesIn_(err).forEach(function (n) { scopes[n] = true; }); }
  });
  try { Logger.log('[staff-alias] ' + (live ? 'live ' : 'dry ') + JSON.stringify(out)); } catch (e) { /* never breaks the call */ }
  out.token_scopes = gsaTokenScopes_();   // which manifest scopes this running token carries (names only)
  out.error_shape = shape;   // {token: count}: a fixed token for the message's shape (perm_required, invalid_arg, request_failed, ... or unknown), never the text
  out.error_scopes = Object.keys(scopes);   // scope NAMES a message mentioned (e.g. 'Required permissions: ...'), fixed Google URLs only
  out.error_detail = detail;   // {'Name:status/call': count}: the exception's name, HTTP status and which call, never a message
  out.error_classes = errs;   // {class: count} from the fixed list in gsaClass_; empty when every Directory call worked
  out.success = true; out.mode = live ? 'live' : 'dry';
  return out;
}
