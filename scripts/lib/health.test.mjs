import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEMO_LABEL, DRY_RUNS, ENGINE_IDLE_WARN_DAYS, SCHEDULE_IDLE_DAYS, demoGamePlanFix, evaluateEngineActivity, GAME_ANALYSIS_LIMITS, GAME_PLAN_MIN_DAYS, MINUTE_LIMITS, SIZE_LIMITS, evaluateCheckToken, evaluateDeploy, evaluateGameAnalyses, evaluateGamePlan, evaluateMinutes, evaluatePullRequest, evaluateRuns, evaluateSettings, evaluateSizes, evaluateToken, evaluateUnknownAttributes, evaluateUnknownTechniques, evaluateUntranslatedTags, formatReport, httpFailure, labelledCheck, parseExpiration, permissionsText,
} from './health.mjs';
import { PLAN_HORIZON, PLAN_RUN_INTERVAL, gameDate } from './detail-game.mjs';

// The repository of the site is named by site.repository of site.config.yaml; the exact texts for one repository.
const SITE_REPO = 'shamoh/pavla';

test('httpFailure: the reason of GitHub when it gives one, otherwise only the status', () => {
  assert.equal(httpFailure(403, '{"message":"Resource not accessible by personal access token"}'), 'HTTP 403: Resource not accessible by personal access token');
  assert.equal(httpFailure(502, '<html>Bad gateway</html>'), 'HTTP 502');
  assert.equal(httpFailure(404, '{}'), 'HTTP 404');
  assert.equal(httpFailure(500), 'HTTP 500');
});

test('httpFailure: a refused token is told the permission it lacks; other failures not', () => {
  const refused = '{"message":"Resource not accessible by personal access token"}';
  assert.equal(httpFailure(403, refused, 'plan=read'), 'HTTP 403: Resource not accessible by personal access token (tokenu chybí oprávnění Plan: Read-only)');
  assert.equal(httpFailure(403, refused, null), 'HTTP 403: Resource not accessible by personal access token');
  assert.equal(httpFailure(403, '{"message":"API rate limit exceeded for user"}', 'plan=read'), 'HTTP 403: API rate limit exceeded for user');
  assert.equal(httpFailure(500, '', 'plan=read'), 'HTTP 500');
});

test('permissionsText: as named on the page of a token; commas = all, semicolons = alternatives', () => {
  assert.equal(permissionsText('plan=read'), 'Plan: Read-only');
  assert.equal(permissionsText('repository_hooks=read'), 'Webhooks: Read-only');
  assert.equal(permissionsText('actions_variables=read'), 'Variables: Read-only');
  assert.equal(permissionsText('pull_requests=write,contents=read'), 'Pull requests: Read and write, Contents: Read-only');
  assert.equal(permissionsText('pull_requests=read,contents=read; issues=read,contents=read'), 'Pull requests: Read-only, Contents: Read-only nebo Issues: Read-only, Contents: Read-only');
  assert.equal(permissionsText('metadata=read,actions=read'), 'Actions: Read-only');
  assert.equal(permissionsText('actions=read; actions=read'), 'Actions: Read-only');
  for (const nothing of [null, undefined, '', 'metadata=read', 'nonsense']) assert.equal(permissionsText(nothing), '');
});

test('evaluateCheckToken: expiry like SITE_TOKEN, with its own codes; not set is fine', () => {
  const at = new Date('2026-12-01T10:00:00Z');
  const good = evaluateCheckToken({ status: 200, expiration: '2027-10-29 00:00:00 UTC', now: at });
  assert.equal(good.ok, true);
  assert.match(good.message, /^Token CHECK_TOKEN funguje, vyprší 2027-10-29 \(za \d+ dní\)\.$/);
  const soon = evaluateCheckToken({ status: 200, expiration: '2026-12-10 00:00:00 UTC', now: at });
  assert.equal(soon.ok, false);
  assert.match(soon.message, /vyprší 2026-12-10 \(za 8 dní\).*Regenerate token.*\[kontrolni-token-vyprsi\]$/);
  // the boundary is exclusive, as for SITE_TOKEN; --days moves it
  const exactly14 = '2026-12-15 10:00:00 UTC';
  assert.equal(evaluateCheckToken({ status: 200, expiration: exactly14, now: at }).ok, true);
  assert.equal(evaluateCheckToken({ status: 200, expiration: exactly14, now: at, warnDays: 15 }).ok, false);
  assert.match(evaluateCheckToken({ status: 200, expiration: '2026-11-01 00:00:00 UTC', now: at }).message, /za 0 dní/);
  assert.deepEqual(evaluateCheckToken({ status: 0 }), { ok: true, message: 'Token CHECK_TOKEN není nastavený.' });
  assert.equal(evaluateCheckToken({ status: 200, expiration: null }).ok, true);
  assert.match(evaluateCheckToken({ status: 401 }).message, /\[kontrolni-token-neplatny\]$/);
  assert.match(evaluateCheckToken({ status: 500 }).message, /HTTP 500.*\[kontrolni-token-nedostupny\]$/);
});

test('formatReport: a failing CHECK_TOKEN gives its code, not the renewal of SITE_TOKEN', () => {
  const report = formatReport({ ok: true, message: 'a' }, evaluateCheckToken({ status: 401 }));
  assert.deepEqual(report.codes, ['kontrolni-token-neplatny']);
  assert.doesNotMatch(report.text, /Jak token obnovit/);
});

const now = new Date('2026-09-27T10:00:00Z');
const run = (conclusion, created_at, status = 'completed') => ({ status, conclusion, created_at, html_url: `https://example.test/${created_at}` });

test('parseExpiration reads the GitHub header format', () => {
  assert.equal(parseExpiration('2026-12-31 23:59:59 UTC').toISOString(), '2026-12-31T23:59:59.000Z');
  assert.equal(parseExpiration(null), null);
  assert.equal(parseExpiration('nonsense'), null);
});

test('token: far from expiry is fine', () => {
  const r = evaluateToken({ status: 200, expiration: '2026-12-31 23:59:59 UTC', now });
  assert.equal(r.ok, true);
  assert.match(r.message, /vyprší 2026-12-31 \(za 95 dní\)/);
});

test('token: expiring within the window fails, the boundary is exclusive', () => {
  assert.equal(evaluateToken({ status: 200, expiration: '2026-10-05 00:00:00 UTC', now }).ok, false);
  const exactly14 = '2026-10-11 10:00:00 UTC';
  assert.equal(evaluateToken({ status: 200, expiration: exactly14, now }).ok, true);
  assert.equal(evaluateToken({ status: 200, expiration: exactly14, now, warnDays: 15 }).ok, false);
});

test('token: expired, invalid, missing or without access fails; no expiry is fine', () => {
  assert.match(evaluateToken({ status: 200, expiration: '2026-09-01 00:00:00 UTC', now }).message, /za 0 dní/);
  assert.equal(evaluateToken({ status: 401 }).ok, false);
  assert.match(evaluateToken({ status: 0 }).message, /není nastavený/);
  assert.match(evaluateToken({ status: 404 }).message, /HTTP 404/);
  assert.equal(evaluateToken({ status: 200, expiration: null }).ok, true);
});

test('runs: the latest finished run failed', () => {
  const r = evaluateRuns([run('failure', '2026-09-26T08:00:00Z'), run('success', '2026-09-20T08:00:00Z')], { now });
  assert.equal(r.ok, false);
  assert.match(r.message, /2026-09-26\) selhal: https:\/\/example\.test/);
});

test('runs: an old failure that was never fixed is still reported', () => {
  assert.equal(evaluateRuns([run('failure', '2026-06-01T08:00:00Z')], { now }).ok, false);
});

test('runs: a failure fixed by a later run is only mentioned', () => {
  const r = evaluateRuns([run('success', '2026-09-26T09:00:00Z'), run('failure', '2026-09-26T08:00:00Z'), run('failure', '2026-09-01T08:00:00Z')], { now });
  assert.equal(r.ok, true);
  assert.match(r.message, /selhalo 1×, ale pozdější běh už prošel/);
});

test('runs: in-progress and cancelled runs are ignored; no runs at all is fine', () => {
  const r = evaluateRuns([run(null, '2026-09-27T09:00:00Z', 'in_progress'), run('cancelled', '2026-09-27T08:00:00Z'), run('failure', '2026-09-26T08:00:00Z')], { now });
  assert.equal(r.ok, false);
  assert.equal(evaluateRuns([], { now }).ok, true);
});

test('runs: timed out and startup failures count as failures', () => {
  assert.equal(evaluateRuns([run('timed_out', '2026-09-26T08:00:00Z')], { now }).ok, false);
  assert.equal(evaluateRuns([run('startup_failure', '2026-09-26T08:00:00Z')], { now }).ok, false);
});

test('runs: the dry run on the test data has its own name and says what its failure means', () => {
  const failed = evaluateRuns([run('failure', '2026-09-27T05:00:00Z')], { now, workflow: DRY_RUNS });
  assert.equal(failed.ok, false);
  assert.match(failed.message, /^Poslední běh „Zkušební běh zpracování“ \(2026-09-27\) selhal: /);
  assert.match(failed.message, /na testovacích datech/);
  assert.match(evaluateRuns([run('success', '2026-09-27T05:00:00Z')], { now, workflow: DRY_RUNS }).message, /„Zkušební běh zpracování“ .* prošel/);
  assert.match(evaluateRuns([], { now, workflow: DRY_RUNS }).message, /zatím neproběhl/);
  assert.match(evaluateRuns([run('failure', '2026-09-27T05:00:00Z')], { now }).message, /„Zpracování obsahu“/);
});

test('formatReport combines both checks and adds renew steps only for a token problem', () => {
  const good = { ok: true, message: 'token ok' };
  const bad = { ok: false, message: 'token bad' };
  const runsOk = { ok: true, message: 'runs ok' };
  const runsBad = { ok: false, message: 'runs bad\nsecond line' };
  assert.equal(formatReport(good, runsOk).ok, true);
  assert.match(formatReport(good, runsOk).text, /^## ✓ Automatika je v pořádku/);
  const r1 = formatReport(good, runsBad);
  assert.equal(r1.ok, false);
  assert.match(r1.text, /- ✗ runs bad\n {2}second line/);
  assert.doesNotMatch(r1.text, /Jak token obnovit/);
  assert.match(formatReport(bad, runsOk).text, /Jak token obnovit/);
});

const commit = { sha: 'abc1234def', date: '2026-09-26T08:00:00Z' };
const deployRun = (head_sha, conclusion, status = 'completed') => ({ head_sha, conclusion, status, created_at: '2026-09-26T08:01:00Z', html_url: 'https://example.test/deploy' });

test('deploy: the latest commit deployed successfully', () => {
  const r = evaluateDeploy(commit, [deployRun('abc1234def', 'success'), deployRun('old', 'failure')], { now });
  assert.equal(r.ok, true);
  assert.match(r.message, /abc1234/);
});

test('deploy: a failed deploy of the latest commit is reported, an older failure is not', () => {
  assert.equal(evaluateDeploy(commit, [deployRun('abc1234def', 'failure')], { now }).ok, false);
  assert.equal(evaluateDeploy(commit, [deployRun('abc1234def', 'success'), deployRun('abc1234def', 'failure')], { now }).ok, true);
});

test('deploy: running or fresh is fine, missing deploy of an older commit is not', () => {
  assert.equal(evaluateDeploy(commit, [deployRun('abc1234def', null, 'in_progress')], { now }).ok, true);
  assert.equal(evaluateDeploy({ ...commit, date: '2026-09-27T09:30:00Z' }, [], { now }).ok, true);
  const r = evaluateDeploy(commit, [deployRun('other', 'success')], { now });
  assert.equal(r.ok, false);
  assert.match(r.message, /se na web nenasadil/);
});

test('pull request: none open, waiting shortly, stuck (auto-merge did not happen)', () => {
  assert.equal(evaluatePullRequest([], { now }).ok, true);
  const fresh = evaluatePullRequest([{ created_at: '2026-09-26T10:00:00Z', html_url: 'https://example.test/pr/1' }], { now });
  assert.equal(fresh.ok, true);
  assert.match(fresh.message, /1 dní/);
  const old = evaluatePullRequest([{ created_at: '2026-09-15T10:00:00Z', html_url: 'https://example.test/pr/1' }], { now });
  assert.equal(old.ok, false);
  assert.match(old.message, /nesloučila sama ani za 12 dní: https:\/\/example\.test\/pr\/1/);
  assert.match(old.message, /Kontrola kódu/);
});

test('pull request: exactly the limit is still fine, the limit is configurable (default one day)', () => {
  const pulls = [{ created_at: '2026-09-26T10:00:00Z', html_url: 'x' }];
  assert.equal(evaluatePullRequest(pulls, { now }).ok, true);
  assert.equal(evaluatePullRequest([{ created_at: '2026-09-25T10:00:00Z', html_url: 'x' }], { now }).ok, false);
  assert.equal(evaluatePullRequest([{ created_at: '2026-09-20T10:00:00Z', html_url: 'x' }], { now, days: 7 }).ok, true);
});

test('formatReport lists any number of checks', () => {
  const r = formatReport({ ok: true, message: 'a' }, { ok: true, message: 'b' }, { ok: false, message: 'c' }, { ok: true, message: 'd' });
  assert.equal(r.ok, false);
  assert.equal(r.text.match(/^- /gm).length, 4);
});

test('unknown attributes: listed with the file, fine when there are none or the content was not checked', () => {
  const bad = evaluateUnknownAttributes(['tvorba/rano.yaml: mockup', 'fotky/portret.yaml: popis']);
  assert.equal(bad.ok, false);
  assert.match(bad.message, /NEZNÁMÝ[\s\S]*\n- tvorba\/rano\.yaml: mockup\n- fotky\/portret\.yaml: popis\nOprav/);
  assert.equal(evaluateUnknownAttributes([]).ok, true);
  const skipped = evaluateUnknownAttributes(null);
  assert.equal(skipped.ok, true);
  assert.match(skipped.message, /nebyly zkontrolovány/);
});

test('evaluateUnknownTechniques: a technique without an art form needs a rule, nothing found is fine', () => {
  const bad = evaluateUnknownTechniques(['koláž: tvorba/a.yaml, tvorba/b.yaml']);
  assert.equal(bad.ok, false);
  assert.match(bad.message, /\n- koláž: tvorba\/a\.yaml, tvorba\/b\.yaml\nDoplň pravidlo do ARTFORMS/);
  assert.equal(evaluateUnknownTechniques([]).ok, true);
  const skipped = evaluateUnknownTechniques(null);
  assert.equal(skipped.ok, true);
  assert.match(skipped.message, /nebyly zkontrolovány/);
});

test('every failed check ends the first line of its message with its code, a fine check has none', () => {
  const now = new Date('2026-10-14T12:00:00Z');
  const first = (r) => r.message.split('\n')[0];
  const cases = [
    [evaluateToken({ status: 0 }), 'token-chybi'],
    [evaluateToken({ status: 401 }), 'token-neplatny'],
    [evaluateToken({ status: 500 }), 'token-nedostupny'],
    [evaluateToken({ status: 200, expiration: '2026-10-20 00:00:00 UTC', now }), 'token-vyprsi'],
    [evaluateRuns([{ status: 'completed', conclusion: 'failure', created_at: '2026-10-14', html_url: 'u' }], { now }), 'beh-selhal'],
    [evaluateRuns([{ status: 'completed', conclusion: 'failure', created_at: '2026-10-14', html_url: 'u' }], { now, workflow: DRY_RUNS }), 'zkusebni-beh-selhal'],
    [evaluateDeploy({ sha: 'abcdef1234', date: '2026-10-10' }, [{ head_sha: 'abcdef1234', status: 'completed', conclusion: 'failure', html_url: 'u' }], { now }), 'nasazeni-selhalo'],
    [evaluateDeploy({ sha: 'abcdef1234', date: '2026-10-10' }, [], { now }), 'nasazeni-chybi'],
    [evaluatePullRequest([{ created_at: '2026-10-01', html_url: 'u' }], { now }), 'aktualizace-ceka'],
    [evaluateUnknownAttributes(['tvorba/a.yaml: mockup']), 'neznamy-atribut'],
    [evaluateUnknownTechniques(['olej: tvorba/a.yaml']), 'nova-technika'],
  ];
  for (const [result, code] of cases) {
    assert.equal(result.ok, false, code);
    assert.ok(first(result).endsWith(`[${code}]`), `${code}: ${first(result)}`);
  }
  assert.doesNotMatch(evaluateToken({ status: 200, now }).message, /\[[a-z-]+\]/);
  assert.doesNotMatch(evaluateUnknownAttributes([]).message, /\[[a-z-]+\]/);
});

test('formatReport: the codes of the failed checks and of their listed problems, each once, none when all is fine', () => {
  const fine = { ok: true, message: 'v pořádku' };
  assert.deepEqual(formatReport(fine, fine).codes, []);
  const report = formatReport(
    evaluateToken({ status: 401 }),
    fine,
    { ok: false, message: 'Texty stránek mají 2 problémy:\n- /a/: chybí titulek [titulek-chybi]\n- /b/: chybí titulek [titulek-chybi]' },
    evaluateUnknownAttributes(['tvorba/a.yaml: mockup']),
    { ok: true, message: 'nic [beh-selhal]' },
  );
  assert.equal(report.ok, false);
  assert.deepEqual(report.codes, ['token-neplatny', 'titulek-chybi', 'neznamy-atribut']);
});

test('evaluateUntranslatedTags: a word without an English one is listed with where to add it', () => {
  const bad = evaluateUntranslatedTags(['„motýl“ (Instagram, Pinterest): tvorba/a.yaml']);
  assert.equal(bad.ok, false);
  assert.match(bad.message, /\[preklad-chybi\]\n- „motýl“ \(Instagram, Pinterest\): tvorba\/a\.yaml\nDoplň překlad do site\.config\.yaml/);
  assert.equal(evaluateUntranslatedTags([]).ok, true);
  const skipped = evaluateUntranslatedTags(null);
  assert.equal(skipped.ok, true);
  assert.match(skipped.message, /nebyly zkontrolovány/);
});

test('evaluateSizes: fine below 70 % of the limits, the sizes and shares always listed', () => {
  const r = evaluateSizes({ site: 332_300_000, content: 501_000_000, pages: 155_000_000 }, SIZE_LIMITS, { siteRepo: SITE_REPO });
  assert.equal(r.ok, true);
  assert.equal(r.message, 'Velikost: repo webu (shamoh/pavla) 332 MB (33 % z 1000 MB) · obsahové repo 501 MB (50 % z 1000 MB)'
    + ' · nasazený web (GitHub Pages) 155 MB (16 % z 1000 MB).');
});

test('evaluateSizes: from 70 % of a limit it fails with the code and names what grows', () => {
  const r = evaluateSizes({ site: 100 * 1e6, content: 0.7 * SIZE_LIMITS.repoBytes, pages: 950 * 1e6 });
  assert.equal(r.ok, false);
  assert.match(r.message, /^Blíží se limit velikosti GitHubu \(obsahové repo, nasazený web \(GitHub Pages\)\): \[blizi-se-limit\]\n/);
  assert.match(r.message, /obsahové repo 700 MB \(70 % z 1000 MB\)/);
  assert.match(r.message, /docs\/github-provoz\.md/);
});

test('evaluateSizes: a size that could not be read is listed as such and never fails the check', () => {
  const r = evaluateSizes({ site: null, content: 10 * 1e6, pages: undefined }, SIZE_LIMITS, { siteRepo: SITE_REPO });
  assert.equal(r.ok, true);
  assert.match(r.message, /repo webu \(shamoh\/pavla\) nezjištěno · obsahové repo 10 MB \(1 % z 1000 MB\) · nasazený web \(GitHub Pages\) nezjištěno/);
  assert.equal(evaluateSizes({ site: 600, content: 600, pages: 600 }, { repoBytes: 1000, siteBytes: 1000, warnShare: 0.5 }).ok, false);
});

test('evaluateSizes: the engine is listed after the site when asked for, and fails from 70 % like the others', () => {
  const r = evaluateSizes({ site: 20e6, engine: 12e6, content: 500e6, pages: 400e6 }, SIZE_LIMITS, { siteRepo: SITE_REPO, engineRepo: 'shamoh/web-tvorba-engine' });
  assert.equal(r.ok, true);
  assert.match(r.message, /repo webu \(shamoh\/pavla\) 20 MB \(2 % z 1000 MB\) · engine \(shamoh\/web-tvorba-engine\) 12 MB \(1 % z 1000 MB\) · obsahové repo/);
  assert.match(evaluateSizes({ site: 1, engine: 0.8 * SIZE_LIMITS.repoBytes, content: 1, pages: 1 }).message, /\(engine\): \[blizi-se-limit\]/);
  assert.match(evaluateSizes({ site: 1, engine: null, content: 1, pages: 1 }).message, /engine nezjištěno/);
  assert.doesNotMatch(evaluateSizes({ site: 1, content: 1, pages: 1 }).message, /engine/, 'not asked = not listed');
});

const usage = (repo, quantity, extra = {}) => ({ product: 'actions', unitType: 'Minutes', repositoryName: repo, quantity, netAmount: 0, ...extra });
const privateRepo = (repo) => repo === 'obsah';

test('evaluateMinutes: counts only Actions minutes of private repositories, per repository', () => {
  const items = [
    usage('obsah', 300), usage('obsah', 120), usage('pavla', 900),
    usage('obsah', 50, { unitType: 'GigabyteHours' }), { product: 'copilot', unitType: 'Requests', repositoryName: 'obsah', quantity: 99, netAmount: 0 },
  ];
  const r = evaluateMinutes(items, privateRepo, { now: new Date('2026-10-15T08:00:00Z') });
  assert.equal(r.ok, true);
  assert.equal(r.message, `Minuty Actions soukromých rep za tento měsíc: 420 z ${MINUTE_LIMITS.included} (21 %): obsah 420; tímto tempem 868 za celý měsíc.`);
});

test('evaluateMinutes: fails from 70 % of the free minutes, or when the pace would use them all', () => {
  const at = (day) => ({ now: new Date(`2026-10-${day}T08:00:00Z`) });
  const many = evaluateMinutes([usage('obsah', 1400)], privateRepo, at(28));
  assert.equal(many.ok, false);
  assert.match(many.message, /^Docházejí volné minuty GitHub Actions: \[dochazeji-minuty\]\n.*1400 z 2000 \(70 %\)/);
  // 700 minutes by the 10th: 2170 in a month of 31 days
  assert.equal(evaluateMinutes([usage('obsah', 700)], privateRepo, at(10)).ok, false);
  // the same pace before day 7 says little
  assert.equal(evaluateMinutes([usage('obsah', 400)], privateRepo, at('05')).ok, true);
});

test('evaluateMinutes: any amount to pay fails; without the report the check is skipped', () => {
  const paid = evaluateMinutes([usage('obsah', 10), { product: 'git_lfs', netAmount: 1.5 }], privateRepo, { now: new Date('2026-10-20T00:00:00Z') });
  assert.equal(paid.ok, false);
  assert.match(paid.message, /^GitHub účtuje platbu 1\.50 USD za tento měsíc\. \[placene-minuty\]/);
  const none = evaluateMinutes(null, privateRepo);
  assert.equal(none.ok, true);
  assert.match(none.message, /CHECK_TOKEN/);
});

test('evaluateSettings: the same settings are fine; a difference or a missing export fails with the code; not compared = fine', () => {
  assert.deepEqual(evaluateSettings([{ repo: 'shamoh/pavla', diffs: [] }, { repo: 'shamoh/obsah', diffs: [] }]), {
    ok: true, message: 'Nastavení rep odpovídá uloženému exportu (shamoh/pavla, shamoh/obsah).',
  });
  const changed = evaluateSettings([
    { repo: 'shamoh/pavla', diffs: ['general.allow_auto_merge: true → false'] }, { repo: 'shamoh/obsah', noSnapshot: true },
  ]);
  assert.equal(changed.ok, false);
  assert.match(changed.message, /^Nastavení repa se liší od uloženého exportu: \[nastaveni-se-zmenilo\]\n- shamoh\/pavla:\n {2}- general\.allow_auto_merge: true → false\n- shamoh\/obsah: uložený export chybí\n/);
  assert.match(changed.message, /node scripts\/repo-settings\.mjs/);
  const many = evaluateSettings([{ repo: 'r', diffs: Array.from({ length: 25 }, (_, i) => `x${i}: 1 → 2`) }]);
  assert.match(many.message, /- x19: 1 → 2\n {2}- … a dalších 5/);
  assert.deepEqual(evaluateSettings(null, { reason: 'jen první pondělí v měsíci' }), { ok: true, message: 'Nastavení rep nebylo porovnáno (jen první pondělí v měsíci).' });
});

test('evaluateGameAnalyses: the size of the kept analyses told every week; too big in all or on average is a problem', () => {
  assert.deepEqual(evaluateGameAnalyses(Array(85).fill(22_400)), { ok: true, message: 'Uložené rozbory obrázků hry Detail dne: 1,9 MB (85 obrazů, průměrně 22 kB).' });
  assert.deepEqual(evaluateGameAnalyses([12_000, 8_000]), { ok: true, message: 'Uložené rozbory obrázků hry Detail dne: 20 kB (2 obrazů, průměrně 10 kB).' });
  assert.equal(evaluateGameAnalyses(null).ok, true, 'not read = not checked');
  assert.match(evaluateGameAnalyses([]).message, /zatím nejsou/);
  const many = evaluateGameAnalyses(Array(1200).fill(22_000));
  assert.equal(many.ok, false);
  assert.match(many.message, /26,4 MB \(1200 obrazů, průměrně 22 kB\), celkem přes 25 MB\. \[rozbory-hry-velke\]/);
  const fat = evaluateGameAnalyses([90_000, 80_000]);
  assert.equal(fat.ok, false);
  assert.match(fat.message, /průměr přes 60 kB na obraz/);
  assert.doesNotMatch(fat.message, /celkem přes/);
  assert.equal(evaluateGameAnalyses([30_000], { ...GAME_ANALYSIS_LIMITS, maxAverage: 20_000 }).ok, false, 'limits can be given');
  assert.deepEqual(formatReport({ ok: true, message: 'token' }, many).codes, ['rozbory-hry-velke']);
});

test('evaluateGamePlan: the plan of the game on the site reaches a week ahead; no plan or a short one is a problem', () => {
  const now = new Date('2026-11-16T10:00:00Z'); // day 15 since 2026-11-01
  const game = (last) => ({ epoch: '2026-11-01', plan: { days: Object.fromEntries(Array.from({ length: last + 1 }, (_, d) => [d, {}])) } });
  assert.deepEqual(evaluateGamePlan(game(29), { now }), { ok: true, message: 'Plán dnů hry Detail dne sahá do 2026-11-30 (ještě 14 dní).' });
  assert.equal(evaluateGamePlan(game(15 + GAME_PLAN_MIN_DAYS), { now }).ok, true);
  const short = evaluateGamePlan(game(18), { now });
  assert.equal(short.ok, false);
  assert.match(short.message.split('\n')[0], /do 2026-11-19 \(ještě 3 dní, má aspoň 7\)\. \[plan-hry-dochazi\]$/);
  assert.match(evaluateGamePlan(game(10), { now }).message, /ještě 0 dní/, 'already over');
  assert.match(evaluateGamePlan({ epoch: '2026-11-01', plan: { days: {} } }, { now }).message.split('\n')[0], /\[plan-hry-chybi\]$/);
  assert.match(evaluateGamePlan({ epoch: '2026-11-01' }, { now }).message, /\[plan-hry-chybi\]/, 'data without a plan (an older build)');
  assert.deepEqual(evaluateGamePlan(null), { ok: true, message: 'Plán hry Detail dne nebyl zkontrolován (web hru nemá).' });
  assert.match(evaluateGamePlan(game(18), { now, siteRepo: 'shamoh/kacka' }).message, /v repu kacka\.$/, 'the repository of the site, not a name in the code');
  assert.match(evaluateGamePlan(game(18), { now }).message, /v repu webu\.$/);
  assert.equal(evaluateGamePlan(game(18), { now: new Date('2026-11-15T23:30:00Z') }).message.includes('ještě 3 dní'), true, 'the day in Prague (already the 16th)');
  // the test site of the engine is built by its own workflow, not by the content runs of a site
  const demo = evaluateGamePlan(game(18), { now, fix: demoGamePlanFix('shamoh/web-tvorba-engine') });
  assert.equal(demo.message.split('\n')[0], short.message.split('\n')[0]);
  assert.match(demo.message, /„Ukázka na GitHub Pages“ v repu web-tvorba-engine/);
  assert.doesNotMatch(demo.message, /Zpracování obsahu|Obsah: aktualizace/);
  assert.match(evaluateGamePlan({ epoch: '2026-11-01', plan: { days: {} } }, { now, fix: demoGamePlanFix() }).message, /„Ukázka na GitHub Pages“ v repu enginu/);
});

test('evaluateGamePlan: a short plan of the site tells whether it ends in the repository too or only did not get to the site', () => {
  const now = new Date('2026-12-28T10:00:00Z'); // day 57 since 2026-11-01
  const game = (last) => ({ epoch: '2026-11-01', plan: { days: Object.fromEntries(Array.from({ length: last + 1 }, (_, d) => [d, {}])) } });
  const siteRepo = 'shamoh/kacka';
  const first = (check) => check.message.split('\n')[0];
  const unknown = evaluateGamePlan(game(60), { now, siteRepo });

  // the plan of main is long enough: the content runs are fine, the deploy or the build is to look at
  const notDeployed = evaluateGamePlan(game(60), { now, siteRepo, repoLast: 70 });
  assert.equal(notDeployed.ok, false);
  assert.equal(first(notDeployed), first(unknown), 'the same problem, the same first line with its code');
  assert.match(notDeployed.message, /V repu kacka \(main\) plán sahá do 2027-01-10, jen se nedostal na web/);
  assert.match(notDeployed.message, /„Deploy na GitHub Pages“/);
  assert.doesNotMatch(notDeployed.message, /Zpracování obsahu/);

  // the plan of main is short too (also when a little longer than the one of the site): the content runs
  for (const repoLast of [60, 57 + GAME_PLAN_MIN_DAYS - 1]) {
    const short = evaluateGamePlan(game(60), { now, siteRepo, repoLast });
    assert.match(short.message, new RegExp(`Krátký je už v repu kacka \\(main, do ${gameDate(repoLast, '2026-11-01')}\\)`));
    assert.match(short.message, /„Zpracování obsahu“/);
    assert.doesNotMatch(short.message, /Deploy na GitHub Pages/);
  }
  assert.match(evaluateGamePlan(game(60), { now, siteRepo, repoLast: 57 + GAME_PLAN_MIN_DAYS }).message, /nedostal na web/, 'just long enough');
  assert.match(evaluateGamePlan(game(60), { now, siteRepo, repoLast: null }).message, /Plán chybí i v repu kacka \(main\)\. .*„Zpracování obsahu“/);

  // a site without any plan says the same
  const none = evaluateGamePlan({ epoch: '2026-11-01' }, { now, siteRepo, repoLast: 70 });
  assert.match(first(none), /\[plan-hry-chybi\]$/);
  assert.match(none.message, /nedostal na web/);

  // not read: the advice as before; a plan of the site long enough is fine whatever the repository has
  assert.match(unknown.message, /archiv\. Zkontroluj poslední běhy „Zpracování obsahu“/);
  assert.equal(evaluateGamePlan(game(70), { now, siteRepo, repoLast: null }).ok, true);
});

test('GAME_PLAN_MIN_DAYS: weekly runs keep the plan above it, one missed run is reported while days are still left', () => {
  // a run on day `run` plans up to run + PLAN_HORIZON (extendPlan), the next scheduled run is PLAN_RUN_INTERVAL days later
  assert.equal(GAME_PLAN_MIN_DAYS, PLAN_HORIZON - PLAN_RUN_INTERVAL);
  assert.ok(GAME_PLAN_MIN_DAYS > 0, 'a missed run leaves days to fix it');
  const epoch = '2026-11-01';
  const planOfRun = (run) => ({ epoch, plan: { days: Object.fromEntries(Array.from({ length: run + PLAN_HORIZON + 1 }, (_, d) => [d, {}])) } });
  const onDay = (day) => new Date(Date.UTC(2026, 10, 1 + day, 10));
  const run = 20;
  // every check until the next run (the run of the test site on Sunday, the check on Monday; the site on Monday before it)
  for (let check = run; check <= run + PLAN_RUN_INTERVAL; check++) {
    assert.equal(evaluateGamePlan(planOfRun(run), { now: onDay(check) }).ok, true, `checked ${check - run} days after the run`);
  }
  // the next run did not come: the check the day after it reports it, with days still planned
  const missed = evaluateGamePlan(planOfRun(run), { now: onDay(run + PLAN_RUN_INTERVAL + 1) });
  assert.equal(missed.ok, false);
  assert.match(missed.message, new RegExp(`ještě ${GAME_PLAN_MIN_DAYS - 1} dní`));
});

test('evaluateEngineActivity: the scheduled runs of the public engine before GitHub turns them off after 60 idle days', () => {
  const now = new Date('2026-12-15T06:17:00Z');
  const daysAgo = (days) => new Date(now.getTime() - days * 24 * 3600 * 1000).toISOString();
  const workflows = [
    { name: 'Ukázka na GitHub Pages', state: 'active' },
    { name: 'Zkušební běh zpracování', state: 'active' },
    { name: 'Kontrola kódu', state: 'active' },
  ];
  const engineRepo = 'shamoh/web-tvorba-engine';
  // two weekly checks see it before the day GitHub turns the schedules off
  assert.equal(SCHEDULE_IDLE_DAYS, 60);
  assert.ok(SCHEDULE_IDLE_DAYS - ENGINE_IDLE_WARN_DAYS >= 2 * 7);
  assert.deepEqual(evaluateEngineActivity({ lastCommit: daysAgo(3), workflows }, { now, engineRepo }), {
    ok: true, message: 'Engine (web-tvorba-engine) má poslední commit v main 2026-12-12 (před 3 dny), plánované běhy jsou zapnuté.',
  });
  assert.equal(evaluateEngineActivity({ lastCommit: daysAgo(ENGINE_IDLE_WARN_DAYS - 1), workflows }, { now, engineRepo }).ok, true);
  const idle = evaluateEngineActivity({ lastCommit: daysAgo(ENGINE_IDLE_WARN_DAYS), workflows }, { now, engineRepo });
  assert.equal(idle.ok, false);
  assert.match(idle.message.split('\n')[0], /^Engine \(web-tvorba-engine\) nemá commit v main od 2026-10-30 \(46 dní\)\. \[engine-necinny\]$/);
  assert.match(idle.message, /kolem 2026-12-29/, 'the day GitHub turns them off');
  const off = evaluateEngineActivity({ lastCommit: daysAgo(70), workflows: [{ ...workflows[0], state: 'disabled_inactivity' }, workflows[1], { ...workflows[2], state: 'disabled_manually' }] }, { now, engineRepo });
  assert.equal(off.ok, false);
  assert.match(off.message.split('\n')[0], /GitHub vypnul plánované běhy enginu \(web-tvorba-engine\): „Ukázka na GitHub Pages“\. \[planovane-behy-vypnute\]$/, 'only those turned off for inactivity');
  assert.match(evaluateEngineActivity({ lastCommit: daysAgo(3), workflows }, { now }).message, /^Engine má poslední commit v main 2026-12-12 \(před 3 dny\)/, 'without a name');
  assert.match(evaluateEngineActivity({ lastCommit: daysAgo(1), workflows }, { now }).message, /\(před 1 dnem\)/);
  assert.match(evaluateEngineActivity({ lastCommit: now.toISOString(), workflows }, { now }).message, /2026-12-15 \(dnes\)/);
});

test('the texts naming the repository of the site, for shamoh/pavla', () => {
  assert.equal(evaluateToken({ status: 500, siteRepo: SITE_REPO }).message,
    'Kontrola tokenu SITE_TOKEN selhala (HTTP 500). Token možná nemá přístup k repu shamoh/pavla. [token-nedostupny]');
  assert.equal(evaluateCheckToken({ status: 500, siteRepo: SITE_REPO }).message,
    'Kontrola tokenu CHECK_TOKEN selhala (HTTP 500). Token možná nemá přístup k repu shamoh/pavla. [kontrolni-token-nedostupny]');
  assert.match(evaluateGameAnalyses(Array(1200).fill(22_000), GAME_ANALYSIS_LIMITS, { siteRepo: SITE_REPO }).message,
    /\nRepo webu s nimi roste s každým novým obrazem\. Co s tím: README repa pavla, „Rozbor obrázků“/);
  assert.match(evaluateUnknownTechniques(['koláž: tvorba/a.yaml'], { siteRepo: SITE_REPO }).message,
    /\nDoplň pravidlo do ARTFORMS v scripts\/lib\/seo\.mjs \(repo pavla\), nebo oprav překlep v technice\.$/);
  assert.match(evaluateUntranslatedTags(['„motýl“ (Instagram): tvorba/a.yaml'], { siteRepo: SITE_REPO }).message,
    /\nDoplň překlad do site\.config\.yaml \(repo pavla\): instagramPost\.en/);
  assert.match(evaluateSizes({ site: 1, content: 1, pages: 1 }, SIZE_LIMITS, { siteRepo: SITE_REPO }).message, /^Velikost: repo webu \(shamoh\/pavla\) 0 MB/);
  assert.match(evaluateSettings([{ repo: 'x/y', noSnapshot: true }], { siteRepo: SITE_REPO }).message,
    /`node scripts\/repo-settings\.mjs <repo> --out <docs\/github-nastaveni\/<jméno>\.md>` \(repo pavla\) a commitni ho\.$/);
  const report = formatReport(evaluateToken({ status: 401, siteRepo: SITE_REPO })).text;
  assert.match(report, /\n {3}u tokenu pro shamoh\/pavla zvol Regenerate token \(nebo vytvoř nový se stejnými oprávněními:\n/);
});

test('the texts naming the repository of the site follow site.repository; without it they say "webu"', () => {
  const siteRepo = 'nova/kacka';
  assert.match(evaluateToken({ status: 500, siteRepo }).message, /přístup k repu nova\/kacka\. \[token-nedostupny\]$/);
  assert.match(evaluateToken({ status: 500 }).message, /přístup k repu webu\. \[token-nedostupny\]$/);
  assert.match(evaluateCheckToken({ status: 500, siteRepo }).message, /přístup k repu nova\/kacka\./);
  assert.match(evaluateGameAnalyses(Array(1200).fill(22_000), GAME_ANALYSIS_LIMITS, { siteRepo }).message, /README repa kacka,/);
  assert.match(evaluateGameAnalyses(Array(1200).fill(22_000)).message, /README repa webu,/);
  assert.match(evaluateUnknownTechniques(['koláž: a.yaml'], { siteRepo }).message, /\(repo kacka\)/);
  assert.match(evaluateUntranslatedTags(['„motýl“: a.yaml']).message, /\(repo webu\)/);
  assert.match(evaluateSizes({ site: 1, content: 1, pages: 1 }, SIZE_LIMITS, { siteRepo }).message, /^Velikost: repo webu \(nova\/kacka\) 0 MB/);
  assert.match(evaluateSizes({ site: 1, content: 1, pages: 1 }).message, /^Velikost: repo webu 0 MB/);
  assert.match(evaluateSettings([{ repo: 'x/y', noSnapshot: true }], { siteRepo }).message, /\(repo kacka\) a commitni ho\.$/);
  assert.match(formatReport(evaluateToken({ status: 401, siteRepo })).text, /u tokenu pro nova\/kacka zvol Regenerate token/);
  assert.match(formatReport(evaluateToken({ status: 401 })).text, /u tokenu pro repo webu zvol Regenerate token/);
  assert.match(formatReport({ ok: false, message: 'token bad' }).text, /u tokenu pro repo webu zvol/, 'a failed token check without its steps gets the generic ones');
  assert.equal(evaluateToken({ status: 200, expiration: null, siteRepo }).renew, undefined, 'a working token needs no steps');
});

test('labelledCheck: the checks of the deployed test site in the report, their message starting with DEMO_LABEL, the codes kept', () => {
  const missing = { ok: false, message: 'Na webu chybí 2 obrázky, na které odkazují jeho stránky: [obrazky-chybi]\n- /a.jpg' };
  const demo = labelledCheck(missing, DEMO_LABEL);
  assert.equal(demo.ok, false);
  assert.equal(demo.message, 'Ukázkový web: Na webu chybí 2 obrázky, na které odkazují jeho stránky: [obrazky-chybi]\n- /a.jpg');
  assert.equal(missing.message.startsWith('Na webu'), true, 'the check itself unchanged');
  const report = formatReport({ ok: true, message: 'Token v pořádku.' }, { ok: true, message: 'Obrázky v pořádku.' }, demo);
  assert.equal(report.ok, false);
  assert.deepEqual(report.codes, ['obrazky-chybi']);
  assert.match(report.text, /\n- ✗ Ukázkový web: Na webu chybí 2 obrázky/);
});
