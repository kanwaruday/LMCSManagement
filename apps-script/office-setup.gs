// ═══════════════════════════════════════════════════════════════════
// One-time setup for the LMCS Office Backend. Run officeSetup() once from the Apps Script editor
// (Run > officeSetup). The first run asks for permission; that is what lets the web app act as you.
// Safe to run again: anything already set up is kept, only what is missing is created.
//
// Creates, in the running account's Drive: the Office Config spreadsheet, one campus spreadsheet per
// campus for the current financial year, the Office files folder and the Backups folder; stores their
// ids in Script Properties (never in this public repo); installs the nightly backup trigger.
// ═══════════════════════════════════════════════════════════════════

// Same public values as payroll.gs (PAY_GOOGLE_CLIENT_ID / PAY_ALLOWLIST_SHEET_ID): the portal's sign-in
// client and the shared "LMCS Principal Allowlist" every portal signs in against.
var OFFICE_SETUP_DEFAULTS = {
  OFFICE_GOOGLE_CLIENT_ID: '697999989724-mvi85iobr20g4mm8a8nrjd1rms2o8tf6.apps.googleusercontent.com',
  OFFICE_ALLOWLIST_SHEET_ID: '1NZu0ElismFytG395Nxjz29vAz7OfkmJtZhs70bOwT58',
};

function officeSetup() {
  const props = PropertiesService.getScriptProperties();
  const has = function (k) { return !!props.getProperty(k); };
  const done = [];
  Object.keys(OFFICE_SETUP_DEFAULTS).forEach(function (k) {
    if (!has(k)) { props.setProperty(k, OFFICE_SETUP_DEFAULTS[k]); done.push(k); }
  });
  if (!has('OFFICE_ALERT_EMAIL')) { props.setProperty('OFFICE_ALERT_EMAIL', Session.getEffectiveUser().getEmail()); done.push('OFFICE_ALERT_EMAIL'); }
  if (!has('OFFICE_DRIVE_ROOT')) { props.setProperty('OFFICE_DRIVE_ROOT', DriveApp.createFolder('LMCS Office Files').getId()); done.push('OFFICE_DRIVE_ROOT'); }
  if (!has('OFFICE_BACKUP_FOLDER')) { props.setProperty('OFFICE_BACKUP_FOLDER', DriveApp.createFolder('LMCS Office Backups').getId()); done.push('OFFICE_BACKUP_FOLDER'); }
  if (!has('OFFICE_CONFIG_SS')) { props.setProperty('OFFICE_CONFIG_SS', SpreadsheetApp.create('LMCS Office Config').getId()); done.push('OFFICE_CONFIG_SS'); }
  officeConfigBook_(); // seeds Categories and Limits
  const fy = officeFy_(officeToday_());
  OFFICE_CAMPUSES.forEach(function (campus) {
    const key = officeBookKey_(campus, fy);
    if (has(key)) return;
    props.setProperty(key, SpreadsheetApp.create(campus + ' Office ' + fy).getId());
    officeOpen_(campus, fy); // creates every tab with its header
    done.push(key);
  });
  // Money tabs: only the account that runs the office app may type in them (the app appends; a fix is a reversal row, never an edit)
  Object.keys(props.getProperties()).filter(function (k) { return /^OFFICE_SS_/.test(k); }).forEach(function (k) {
    if (officeProtectMoneyTabs_(SpreadsheetApp.openById(props.getProperty(k)))) done.push('protected ' + k.slice(10));
  });
  officeInstallTriggers();
  const msg = done.length ? 'Set up: ' + done.join(', ') : 'Already set up; nothing changed.';
  Logger.log(msg);
  return msg;
}

// Rule 3 (Uday, 12 Dec 2026): money rows are never edited or deleted by hand. Each money tab gets a sheet protection whose only
// editor is the running account (the web app runs as it, so its appends still work). Safe to re-run: it keeps the one protection
// and drops any editor added since. Returns how many tabs it changed (0 = already protected).
var OFFICE_MONEY_TABS = ['DayBook', 'CashCounts', 'Closes', 'Reopens'];
var OFFICE_MONEY_PROTECTION = 'LMCS money: the office app writes here; fix a mistake with a reversal, never an edit';
function officeProtectMoneyTabs_(ss) {
  const me = Session.getEffectiveUser();
  let changed = 0;
  OFFICE_MONEY_TABS.forEach(function (tab) {
    const sh = ss.getSheetByName(tab);
    if (!sh) return;
    let p = sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).filter(function (x) { return x.getDescription() === OFFICE_MONEY_PROTECTION; })[0];
    let did = false;
    if (!p) { p = sh.protect().setDescription(OFFICE_MONEY_PROTECTION); p.addEditor(me); did = true; }
    const others = p.getEditors().filter(function (u) { return u.getEmail() !== me.getEmail(); });
    if (others.length) { p.removeEditors(others); did = true; }
    if (p.canDomainEdit()) { p.setDomainEdit(false); did = true; }
    if (did) changed++;
  });
  return changed;
}
