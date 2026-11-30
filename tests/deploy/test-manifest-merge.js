// node tests/deploy/test-manifest-merge.js -- deploy.mjs merges a project's declared scopes/services into the REMOTE appsscript.json: add only, never remove, conflicts refused.
const assert = require('assert'), fs = require('fs'), path = require('path');
(async () => {
  const { manifestProblems, mergeManifest, manifestHas, superset, manifestDiffLines, pushArgs } = await import('../../apps-script/manifest-merge.mjs');
  const A = 'https://www.googleapis.com/auth/admin.directory.group.readonly', B = 'https://www.googleapis.com/auth/admin.directory.group.member.readonly';
  const add = { oauthScopes: [A, B], enabledAdvancedServices: [{ userSymbol: 'AdminDirectory', serviceId: 'admin', version: 'directory_v1' }] };
  const remote = { timeZone: 'Asia/Kolkata', oauthScopes: ['https://www.googleapis.com/auth/drive', A], webapp: { access: 'ANYONE_ANONYMOUS' } };
  const m = mergeManifest(remote, add);
  assert.deepStrictEqual(m.manifest.oauthScopes, ['https://www.googleapis.com/auth/drive', A, B], 'existing order kept, only the missing scope appended');
  assert.deepStrictEqual(m.scopes, [B]); assert.deepStrictEqual(m.services, ['AdminDirectory']);
  assert.strictEqual(m.manifest.webapp.access, 'ANYONE_ANONYMOUS', 'everything else in the remote manifest is kept');
  assert.deepStrictEqual(remote.oauthScopes.length, 2, 'the input is not mutated');
  assert.ok(manifestHas(m.manifest, add) && !manifestHas(remote, add));
  const again = mergeManifest(m.manifest, add); assert.deepStrictEqual([again.scopes, again.services], [[], []], 'a second run adds nothing (idempotent)');
  assert.deepStrictEqual(mergeManifest(remote, undefined).manifest, remote);
  assert.throws(() => mergeManifest({ oauthScopes: [], dependencies: { enabledAdvancedServices: [{ userSymbol: 'AdminDirectory', serviceId: 'admin', version: 'directory_v0' }] } }, add), /already has AdminDirectory/);
  // every manifest block in projects.json (none required) is valid
  const pj = JSON.parse(fs.readFileSync(path.join(__dirname, '../../apps-script/projects.json'), 'utf8'));
  for (const [k, p] of Object.entries(pj)) if (p && p.files) assert.deepStrictEqual(manifestProblems(p.manifest), [], k);
  for (const bad of [{ oauthScopes: ['drive'] }, { oauthScopes: ['http://www.googleapis.com/auth/x'] }, { foo: 1 }, { enabledAdvancedServices: [{ userSymbol: 'x y', serviceId: 'a', version: 'b' }] }, []]) assert.ok(manifestProblems(bad).length, JSON.stringify(bad));
  // NEVER DROP (review bar): whatever the live manifest has -- send_mail and every other scope, services, libraries, webapp, unknown/future keys -- is still there, deeply, after the merge
  const LIVE = { timeZone: 'Asia/Kolkata', exceptionLogging: 'STACKDRIVER', runtimeVersion: 'V8', webapp: { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' }, executionApi: { access: 'MYSELF' },
    oauthScopes: ['https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/script.send_mail', 'https://www.googleapis.com/auth/script.external_request', 'https://www.googleapis.com/auth/userinfo.email'],
    dependencies: { enabledAdvancedServices: [{ userSymbol: 'Drive', serviceId: 'drive', version: 'v3' }], libraries: [{ userSymbol: 'Lib', libraryId: '1abc', version: '7', developmentMode: false }] }, someFutureKey: { nested: [1, 2, { x: true }] } };
  const live = mergeManifest(LIVE, add);
  assert.ok(superset(LIVE, live.manifest), 'nothing the live manifest had is gone');
  for (const s of LIVE.oauthScopes) assert.ok(live.manifest.oauthScopes.includes(s), 'scope kept: ' + s);
  assert.ok(live.manifest.oauthScopes.includes('https://www.googleapis.com/auth/script.send_mail'), 'send_mail kept');
  assert.deepStrictEqual(live.manifest.dependencies.libraries, LIVE.dependencies.libraries); assert.deepStrictEqual(live.manifest.someFutureKey, LIVE.someFutureKey); assert.deepStrictEqual(live.manifest.webapp, LIVE.webapp);
  assert.deepStrictEqual(live.manifest.dependencies.enabledAdvancedServices.map((x) => x.userSymbol), ['Drive', 'AdminDirectory'], 'the existing Drive service stays, ours is appended');
  assert.strictEqual(live.manifest.oauthScopes.length, LIVE.oauthScopes.length + 2);
  // G2 repro: a live manifest with NO oauthScopes (scopes inferred from the code) must not get a list holding only ours; refused with a plain reason
  assert.throws(() => mergeManifest({ timeZone: 'Asia/Kolkata', runtimeVersion: 'V8' }, { oauthScopes: [A] }), /lists no oauthScopes[\s\S]*FULL current scopes/);
  assert.throws(() => mergeManifest({ oauthScopes: 'x' }, { oauthScopes: [A] }), /lists no oauthScopes/);
  assert.deepStrictEqual(mergeManifest({ oauthScopes: [] }, { oauthScopes: [A] }).manifest.oauthScopes, [A], 'an explicit (even empty) list is the project\'s own: ours is appended');
  const svcOnly = mergeManifest({ timeZone: 'Asia/Kolkata' }, { enabledAdvancedServices: add.enabledAdvancedServices }); assert.ok(!('oauthScopes' in svcOnly.manifest), 'services only: no scope list is invented');
  assert.deepStrictEqual(mergeManifest({ timeZone: 'x' }, { oauthScopes: [] }).manifest, { timeZone: 'x' }, 'declaring no scopes touches nothing');
  // random live manifests and random adds: the merged one always contains the live one, the result is the union, and a second merge changes nothing
  let seed = 12345; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const POOL = ['spreadsheets', 'drive', 'forms', 'calendar', 'script.external_request', 'script.scriptapp', 'script.send_mail', 'userinfo.email', 'admin.directory.group.readonly', 'admin.directory.group.member.readonly', 'gmail.send', 'documents'].map((x) => 'https://www.googleapis.com/auth/' + x);
  for (let i = 0; i < 300; i++) {
    const pick = () => POOL.filter(() => rnd(3) === 0);
    const remote = { oauthScopes: pick(), webapp: rnd(2) ? { access: 'ANYONE_ANONYMOUS' } : undefined, dependencies: rnd(2) ? { enabledAdvancedServices: rnd(2) ? [{ userSymbol: 'Drive', serviceId: 'drive', version: 'v3' }] : [], libraries: [{ userSymbol: 'L' + i, libraryId: 'x', version: '1' }] } : undefined, extra: { k: i } };
    if (!remote.webapp) delete remote.webapp; if (!remote.dependencies) delete remote.dependencies; if (!remote.oauthScopes.length) delete remote.oauthScopes;
    const a2 = { oauthScopes: pick(), enabledAdvancedServices: rnd(2) ? [{ userSymbol: 'AdminDirectory', serviceId: 'admin', version: 'directory_v1' }] : [] };
    if (a2.oauthScopes.length && !remote.oauthScopes) { assert.throws(() => mergeManifest(remote, a2), /lists no oauthScopes/, 'random ' + i + ': no list, refused'); continue; }
    const r1 = mergeManifest(remote, a2);
    assert.ok(superset(remote, r1.manifest), 'random ' + i + ': nothing dropped');
    assert.deepStrictEqual([...new Set([...(remote.oauthScopes ?? []), ...a2.oauthScopes])].sort(), [...(r1.manifest.oauthScopes ?? [])].sort(), 'random ' + i + ': the union');
    const r2 = mergeManifest(r1.manifest, a2); assert.deepStrictEqual([r2.scopes, r2.services, r2.manifest], [[], [], r1.manifest], 'random ' + i + ': idempotent');
  }
  // the guard itself: superset is false the moment anything is missing or changed
  assert.ok(superset({ a: [1, { b: 2 }] }, { a: [{ b: 2, c: 3 }, 1], z: 1 }) && !superset({ a: [1, 2] }, { a: [1] }) && !superset({ a: 1 }, { a: 2 }) && !superset({ a: { b: 1 } }, { a: {} }) && !superset({ a: 1 }, {}));
  // the dry diff prints every change before any push
  assert.deepStrictEqual(manifestDiffLines(live), ['  + scope    ' + A + '   <- read-only: list the domain\'s Google Groups', '  + scope    ' + B + '   <- read-only: list the members of Google Groups', '  + service  AdminDirectory', '  (nothing is removed or changed in the remote manifest; the owner clicks Allow once)']);
  assert.deepStrictEqual(manifestDiffLines(mergeManifest(live.manifest, add)), ['  no change to the remote manifest']);
  const dsrc = fs.readFileSync(path.join(__dirname, '../../apps-script/deploy.mjs'), 'utf8');
  assert.ok(dsrc.indexOf('manifestDiffLines(m)') > -1 && dsrc.indexOf('manifestDiffLines(m)') < dsrc.indexOf("if (!push) return console.log('dry run"), 'the manifest diff is printed before the dry-run exit and before any push');
  // the user-alias WRITE scope is named plainly, and so is send-only mail
  const AL = 'https://www.googleapis.com/auth/admin.directory.user.alias', GS = 'https://www.googleapis.com/auth/gmail.send';
  const dl = manifestDiffLines(mergeManifest({ oauthScopes: [] }, { oauthScopes: [AL, GS, 'https://www.googleapis.com/auth/script.scriptapp'] }));
  assert.ok(dl[0].includes(AL) && /WRITE: can add and remove email aliases on ANY user/.test(dl[0]), dl[0]); assert.ok(/send only; cannot read/.test(dl[1])); assert.strictEqual(dl[2], '  + scope    https://www.googleapis.com/auth/script.scriptapp', 'an unlisted scope prints bare');
  // clasp push gets --force exactly when the merged manifest changed (clasp 3.4.1 would otherwise skip the whole unattended push at its manifest prompt)
  assert.deepStrictEqual(pushArgs(true), ['push', '--force']); assert.deepStrictEqual(pushArgs(false), ['push']);
  assert.deepStrictEqual(pushArgs(mergeManifest(LIVE, add).scopes.length > 0), ['push', '--force'], 'the merge added scopes: force');
  assert.deepStrictEqual(pushArgs(mergeManifest(live.manifest, add).scopes.length > 0 || mergeManifest(live.manifest, add).services.length > 0), ['push'], 'nothing to add: no force');
  assert.deepStrictEqual(pushArgs(mergeManifest(LIVE, { enabledAdvancedServices: add.enabledAdvancedServices }).services.length > 0), ['push', '--force'], 'a new service alone changes the manifest too');
  // deploy.mjs wiring: the push uses pushArgs(manifestChanged), manifestChanged is set ONLY where the merge changed the staged manifest, a declined prompt is an error, and the after-push check pulls the project afresh
  const dsrc2 = fs.readFileSync(path.join(__dirname, '../../apps-script/deploy.mjs'), 'utf8');
  assert.ok(/clasp\(stage, \.\.\.pushArgs\(manifestChanged\)\)/.test(dsrc2) && !/clasp\(stage, 'push'/.test(dsrc2), 'the only push goes through pushArgs');
  assert.strictEqual((dsrc2.match(/manifestChanged = true/g) || []).length, 1); assert.ok(/m\.scopes\.length \|\| m\.services\.length\) \{[^}]*manifestChanged = true/.test(dsrc2), 'set only when the merge added something');
  assert.ok(/skipping push/i.test(dsrc2), 'a skipped push is an error, never "pushed"');
  assert.ok(/pullTo\(head\);[\s\S]*manifestHas\(JSON\.parse\(read\(join\(head, 'appsscript\.json'\)\)\), p\.manifest\)/.test(dsrc2) && /const head = mkdtempSync\(/.test(dsrc2), 'the after-push check pulls the project into a NEW temp dir and reads its manifest (not the staged copy)');
  console.log('manifest-merge: ok');
})().catch((e) => { console.error(e); process.exit(1); });
