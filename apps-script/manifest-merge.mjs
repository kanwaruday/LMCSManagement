// The manifest (appsscript.json) of a project is the REMOTE one: deploy.mjs keeps it, so a scope or an advanced service a file needs has to be declared here, per project,
// in projects.json "manifest": { oauthScopes: [...], enabledAdvancedServices: [{ userSymbol, serviceId, version }] }. It is MERGED into the remote manifest:
// scopes are only ever added (never removed or reordered), a service is added when its userSymbol is absent, and a service already there with another serviceId or version is
// an error (never silently replaced). Pure functions, tested offline (tests/deploy/test-manifest-merge.js).
const SCOPE = /^https:\/\/www\.googleapis\.com\/auth\/[a-z0-9._-]+(\/[a-z0-9._-]+)*$/;

/** problems with a projects.json manifest block (empty = fine) */
export function manifestProblems(block) {
  const bad = [];
  if (block === undefined) return bad;
  if (!block || typeof block !== 'object' || Array.isArray(block)) return ['manifest must be an object'];
  for (const k of Object.keys(block)) if (k !== 'oauthScopes' && k !== 'enabledAdvancedServices') bad.push(`manifest: unknown key "${k}"`);
  for (const s of block.oauthScopes ?? []) if (typeof s !== 'string' || !SCOPE.test(s)) bad.push(`manifest: bad scope "${s}"`);
  if (block.oauthScopes && !Array.isArray(block.oauthScopes)) bad.push('manifest.oauthScopes must be a list');
  if (block.enabledAdvancedServices && !Array.isArray(block.enabledAdvancedServices)) bad.push('manifest.enabledAdvancedServices must be a list');
  for (const v of Array.isArray(block.enabledAdvancedServices) ? block.enabledAdvancedServices : []) {
    if (!v || typeof v.userSymbol !== 'string' || typeof v.serviceId !== 'string' || typeof v.version !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(v.userSymbol)) bad.push(`manifest: bad service ${JSON.stringify(v)}`);
  }
  return bad;
}

/** deep: everything in `a` is still in `b` (objects: every key, deeply; lists: every element present; values equal). The merge is only ever allowed to ADD. */
export function superset(a, b) {
  if (Array.isArray(a)) return Array.isArray(b) && a.every((x) => b.some((y) => superset(x, y)));
  if (a && typeof a === 'object') return !!b && typeof b === 'object' && !Array.isArray(b) && Object.keys(a).every((k) => k in b && superset(a[k], b[k]));
  return a === b;
}

/** plain words for the scopes the owner is asked to Allow, printed next to the URL in the dry diff (a scope not listed prints bare) */
export const SCOPE_NOTES = {
  'https://www.googleapis.com/auth/admin.directory.user.alias': 'WRITE: can add and remove email aliases on ANY user of the domain',
  'https://www.googleapis.com/auth/admin.directory.user.readonly': 'read-only: see staff account details (does an address already exist?)',
  'https://www.googleapis.com/auth/gmail.send': 'send email as the owner (send only; cannot read, change or delete mail)',
  'https://www.googleapis.com/auth/admin.directory.group.readonly': 'read-only: list the domain\'s Google Groups',
  'https://www.googleapis.com/auth/admin.directory.group.member.readonly': 'read-only: list the members of Google Groups',
};
/** the human diff deploy.mjs prints before any push: one line per added scope / service, and an explicit "removes nothing" */
export function manifestDiffLines(res) {
  const lines = [...res.scopes.map((s) => `  + scope    ${s}${SCOPE_NOTES[s] ? '   <- ' + SCOPE_NOTES[s] : ''}`), ...res.services.map((v) => `  + service  ${v}`)];
  return lines.length ? [...lines, '  (nothing is removed or changed in the remote manifest; the owner clicks Allow once)'] : ['  no change to the remote manifest'];
}

/** merge `add` into a copy of the remote manifest -> { manifest, scopes: [added], services: [added userSymbols] }; throws on a service conflict */
export function mergeManifest(remote, add) {
  const m = JSON.parse(JSON.stringify(remote || {})), scopes = [], services = [];
  if (!add) return { manifest: m, scopes, services };
  if ((add.oauthScopes ?? []).length && !Array.isArray(m.oauthScopes))   // no list = Apps Script works the scopes out from the code; a new list would silently REPLACE that
    throw new Error('this project\'s appsscript.json lists no oauthScopes, so Apps Script works them out from the code; adding a list now would drop every scope not in it (Sheets, Drive, mail, ...). List the project\'s FULL current scopes in the projects.json manifest first, then declare the new ones with them.');
  const have = new Set(m.oauthScopes ?? []);
  for (const s of add.oauthScopes ?? []) if (!have.has(s)) { (m.oauthScopes ??= []).push(s); have.add(s); scopes.push(s); }
  for (const v of add.enabledAdvancedServices ?? []) {
    const list = ((m.dependencies ??= {}).enabledAdvancedServices ??= []), cur = list.find((x) => x.userSymbol === v.userSymbol);
    if (!cur) { list.push({ userSymbol: v.userSymbol, serviceId: v.serviceId, version: v.version }); services.push(v.userSymbol); }
    else if (cur.serviceId !== v.serviceId || cur.version !== v.version) throw new Error(`manifest: the project already has ${v.userSymbol} as ${cur.serviceId} ${cur.version}, not ${v.serviceId} ${v.version}`);
  }
  if (!superset(remote || {}, m)) throw new Error('manifest merge would drop something the project already has; refused');   // never, by construction: a guard against a future edit
  return { manifest: m, scopes, services };
}

/** true when every scope and service of `add` is in the manifest (the after-push check) */
export function manifestHas(manifest, add) {
  const have = new Set(manifest?.oauthScopes ?? []), svc = manifest?.dependencies?.enabledAdvancedServices ?? [];
  return (add?.oauthScopes ?? []).every((s) => have.has(s)) && (add?.enabledAdvancedServices ?? []).every((v) => svc.some((x) => x.userSymbol === v.userSymbol && x.serviceId === v.serviceId && x.version === v.version));
}

/** the clasp push arguments. clasp 3.4.1 (push.js): when appsscript.json is among the changed files and --force is not given it asks "Manifest file has been updated. Do you want to
 *  push and overwrite?"; with nobody to answer (not a TTY) the answer is no and the WHOLE push is skipped ("Skipping push.", exit 0). So --force exactly when the merged manifest
 *  differs from the remote one (we only ever ADD scopes/services to it, see mergeManifest), and never otherwise. */
export function pushArgs(manifestChanged) { return manifestChanged ? ['push', '--force'] : ['push']; }
