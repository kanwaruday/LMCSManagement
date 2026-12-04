// Deep links for the game's classic doors (lane-h, 12 Nov): each page opens the panel its #hash names, and an unknown hash
// lands on the page's home. Runs the pages' own hash lines in a sandbox with a fake location.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const line = (src, re) => { const m = src.match(re); assert.ok(m, 'missing: ' + re); return m[0]; };
const run = (code, hash, expr) => vm.runInNewContext(code + ';' + expr, { location: { hash } });

// coordinator/systems -> shared.js pdrView: every tab by id, #leave = Approvals filtered to Leave
const shared = read('coordinator/shared.js');
const sys = line(shared, /const PDR_TABS = \[[^\]]+\];/) + line(shared, /const hashTab = [^\n]+;/);
for (const t of ['today', 'digest', 'approvals', 'compliance', 'repeats', 'fees', 'admissions', 'messages', 'registers', 'assembly']) {
  assert.strictEqual(run(sys, '#' + t, 'hashTab(location.hash.slice(1))'), t, t);
  assert.ok(shared.includes("['" + t + "', "), 'tab ' + t + ' is a real tab button');
}
assert.strictEqual(run(sys, '#leave', 'hashTab(location.hash.slice(1))'), 'approvals');
assert.strictEqual(run(sys, '#nonsense', 'hashTab(location.hash.slice(1))'), 'today');
assert.strictEqual(run(sys, '', 'hashTab(location.hash.slice(1))'), 'today');
assert.ok(shared.includes("aprCat: location.hash === '#leave' ? 'Leave' : ''") && shared.includes('cat: P.aprCat'), '#leave passes the Leave category to approvals');
assert.ok(read('coordinator/approvals.js').includes("cat: CATEGORIES.indexOf(ctx.cat) !== -1 ? ctx.cat : 'All'"), 'approvals takes ctx.cat');

// hiring: #today #appts #role #actions #pool
const hiring = line(read('hiring/index.html'), /let VIEW = \(function \(\) \{[^\n]+\}\)\(\);/);
for (const v of ['today', 'appts', 'role', 'actions', 'pool']) assert.strictEqual(run(hiring, '#' + v, 'VIEW'), v, v);
assert.strictEqual(run(hiring, '#x', 'VIEW'), 'today');

// hiring ?ro=1 (game door "Earlier offers (before 3 Dec)", 4 Dec): read-only. gasPost_ is the page's only writer; its first line must refuse.
{
  const page = read('hiring/index.html');
  const guard = line(page, /function gasPost_\(action, body\) \{\n  if \(READONLY\)[^\n]+\n/);
  const ro = line(page, /const READONLY = [^\n]+;/);
  const run1 = (search) => vm.runInNewContext(ro + ';function gasPost_(a, b) {' + guard.split('\n')[1] + " return 'posted'; };gasPost_('updatehiringstatus', {})", { location: { search }, Promise });
  assert.strictEqual(typeof run1('?from=game&ro=1').then, 'function', 'ro refuses (a resolved promise)');
  assert.strictEqual(run1('?from=game'), 'posted', 'a normal visit still posts');
  assert.strictEqual(run1('?ro=10'), 'posted', 'only ro=1 counts');
  assert.strictEqual((page.match(/fetch\(PDR_BACKEND_URL, \{ method: 'POST'/g) || []).length, 1, 'gasPost_ is the only POST');
  // every [data-act] in the page is either kept (RO_ACTS) or hidden by the ro stylesheet and refused by the click handler
  const esc = line(page, /function esc_\(v\) \{\n[^\n]+\n\}\n/);
  const kept = JSON.parse(line(page, /const RO_ACTS = \[[^\]]*\]/).slice('const RO_ACTS = '.length).replace(/'/g, '"'));
  for (const a of kept) assert.ok(page.includes('data-act="' + a + '"'), 'RO_ACTS names a real action: ' + a);
  const css = line(page, /body\.ro \[data-act\]:not[^{]+/);
  for (const a of kept) assert.ok(css.includes(':not([data-act="' + a + '"])'), 'css keeps ' + a);
  assert.strictEqual((css.match(/:not\(\[data-act=/g) || []).length, kept.length, 'css and RO_ACTS agree');
  for (const id of ['pRejBlock', 'pReviveBlock']) assert.ok(page.includes('id="' + id + '"') && css.length && page.includes('body.ro #' + id), id + ' is hidden in a read-only visit');
  assert.ok(page.includes("'<textarea id=\"pNotes\"' + (READONLY ? ' readonly' : '')") || page.includes('(READONLY ? \' readonly\' : \'\')'), 'the notes box is read-only');
  assert.ok(/body\.ro #modalBody \.grid:has\(input,select,textarea\)\{display:none!important\}/.test(page) && !/,body\.ro #modalBody \.grid:has/.test(page) && !/\.grid:has\([^)]*\),/.test(page), ':has() is in its own rule (an old browser keeps the other hides), and only FORM grids hide: Details stays');
  assert.ok(page.includes("a.status === 'Hiring Approved' && !READONLY) h += '<div class=\"grid\"><label class=\"fld\">Date of Joining"), 'the joining date is text in a read-only visit (the else branch)');
  assert.ok(/Offer<\/h4>' \+ \(a\.salaryOfferAt \? '<p class="note">Offer recorded/.test(page), '"Offer recorded" sits outside the hidden foot');
  assert.ok(page.includes('(READONLY ? offerFigures_(a) : \'\')'), 'the offer figures show read-only');
  const fig = line(page, /function offerFigures_\(a\) \{[\s\S]*?\n\}\n/);
  const html = vm.runInNewContext(esc + fig + ';offerFigures_(a)', { a: { offerBreakdown: { designation: 'PRT', subjects: 'Science', basic: 20000, da: 1000, ada: 7000, cti: 29000, net: 24000, lmsExp: 2, otherExp: 1 } } });
  assert.ok(/29,000/.test(html) && /24,000/.test(html) && /PRT: Science/.test(html), 'figures render');
  assert.ok(/No figures/.test(vm.runInNewContext(esc + fig + ';offerFigures_(a)', { a: {} })), 'no breakdown says so');
  // lines that name a hidden button are skipped in ro, and the joining date reads like the offer date
  assert.ok(page.includes("(READONLY ? '' : '<p class=\"note\">The MD Academics (an Owner) accepts it"), 'the MD accepts-it line is skipped');
  assert.ok(page.includes("a.status === 'Hiring Approved' && !READONLY) h += '<div class=\"note\" style=\"margin-top:8px\">The Employee ID and Start Hiring Process appear"), 'the "appear once saved" line is skipped');
  assert.ok(page.includes("else if (!READONLY) h += '<div class=\"note\" style=\"margin-top:6px\">Press Start Hiring Process"), 'the "Press Start Hiring Process" line is skipped');
  assert.ok(page.includes("(READONLY ? 'expected' : 'expected — locked when you press Start Hiring Process')"), 'the expected-code note does not name the button');
  assert.ok(page.includes("'<div class=\"note\">Joining ' + esc_(fmtDay_(a.dateOfJoining))"), 'the joining date uses fmtDay_');
  assert.ok(page.includes('READONLY && RO_ACTS.indexOf(b.dataset.act) === -1'), 'the click handler refuses the rest');
  for (const w of ['reject', 'confirmrej', 'dupsame', 'dupnot', 'interview', 'demo', 'details', 'savenotes', 'unshortlist', 'shortlist', 'salary', 'starthire', 'hire']) assert.ok(!kept.includes(w), w + ' is a write');
  assert.ok(page.includes("READONLY && !['Principal', 'Owner']"), 'ro is for the Principal and the Owner only');
}

// owner/people.html and coordinator/hq.html are retired (batch (a), 25 Nov; tests/retired checks their stubs): their deep-link checks went
// with them.
console.log('deep links: ok');
