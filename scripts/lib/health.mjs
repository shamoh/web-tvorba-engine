// Weekly health check of the automation around the content repository:
//   - SITE_TOKEN (used by the "Zpracování obsahu" workflow) works and does not expire soon,
//   - the latest run of "Zpracování obsahu" did not fail,
//   - the latest weekly dry run of that workflow on the test data ("Zkušební běh zpracování") did not fail,
//   - the latest commit on main of the site repository was deployed,
//   - the content pull request (content/update) does not wait for a merge too long,
//   - no description of the content has an attribute the pipeline does not know (NEZNÁMÝ),
//   - every image the pages of the deployed site refer to exists (scripts/lib/site-check.mjs),
//   - both repositories and the deployed site stay well below the size limits of GitHub (evaluateSizes),
//   - the minutes of GitHub Actions of private repositories stay within the free minutes of the month (evaluateMinutes),
//   - the plan of the days of the game Detail dne on the deployed site reaches at least a week ahead (evaluateGamePlan),
//   - monthly: the settings of both repositories are still those of their stored export (evaluateSettings).
// Pure functions; the GitHub API calls live in scripts/check-health.mjs.
// Messages are Czech: they end up on the run page and in an issue e-mailed to the owner. A failed check ends the first
// line of its message with its code (scripts/lib/codes.mjs, level health), like the messages of a pipeline run.

import { codesOf } from './codes.mjs';
import { PLAN_HORIZON, PLAN_RUN_INTERVAL, gameDate, gameDay, pragueDate } from './detail-game.mjs';

const DAY = 24 * 60 * 60 * 1000;

/** Parses "2026-12-31 23:59:59 UTC" (or any Date-parsable value); null when missing or invalid. */
export function parseExpiration(header) {
  if (!header) return null;
  const date = new Date(String(header).replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/, '$1T$2Z'));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The name of the repository of the site in the texts ("site" of `siteRepo` "owner/site", site.repository of
 * site.config.yaml); "webu" without one, so "README repa webu" still reads well.
 */
const shortRepo = (siteRepo) => (siteRepo ? siteRepo.split('/').pop() : 'webu');

/** `status`: HTTP status of an API call made with the token; `expiration`: its expiry header. */
/**
 * The token of the read-only checks (CHECK_TOKEN) from an authenticated answer of the API. `status`: 0 = not set, which
 * is fine (the checks that need it say they were skipped); it is optional, so a failure names what stops working.
 */
export function evaluateCheckToken({ status, expiration, now = new Date(), warnDays = 14, siteRepo }) {
  const stops = 'Minuty Actions a nastavení rep se bez něj nezkontrolují.';
  const renew = 'U tokenu zvol Regenerate token a přepiš secret CHECK_TOKEN v obsahovém repu.';
  if (status === 0) return { ok: true, message: 'Token CHECK_TOKEN není nastavený.' };
  if (status === 401) return { ok: false, message: `Token CHECK_TOKEN je neplatný nebo už vypršel. ${stops} ${renew} [kontrolni-token-neplatny]` };
  if (status !== 200) return { ok: false, message: `Kontrola tokenu CHECK_TOKEN selhala (HTTP ${status}). Token možná nemá přístup k repu ${siteRepo || 'webu'}. [kontrolni-token-nedostupny]` };
  const date = parseExpiration(expiration);
  if (!date) return { ok: true, message: 'Token CHECK_TOKEN funguje a nemá nastavenou dobu platnosti.' };
  const daysLeft = Math.floor((date.getTime() - now.getTime()) / DAY);
  const when = date.toISOString().slice(0, 10);
  if (daysLeft < warnDays) {
    return { ok: false, daysLeft, message: `Token CHECK_TOKEN vyprší ${when} (za ${Math.max(0, daysLeft)} dní). ${stops} ${renew} [kontrolni-token-vyprsi]` };
  }
  return { ok: true, daysLeft, message: `Token CHECK_TOKEN funguje, vyprší ${when} (za ${daysLeft} dní).` };
}

/**
 * SITE_TOKEN from the answer of the API (see evaluateCheckToken); `siteRepo` = the repository of the site it writes to.
 * A failed check carries `renew`: the steps to renew the token (formatReport adds them to the report).
 */
export function evaluateToken({ status, expiration, now = new Date(), warnDays = 14, siteRepo }) {
  const renew = renewTokenText(siteRepo);
  if (status === 0) return { ok: false, renew, message: 'Secret SITE_TOKEN není nastavený. [token-chybi]' };
  if (status === 401) {
    return { ok: false, renew, message: 'Token SITE_TOKEN je neplatný nebo už vypršel. Automatické zpracování obsahu nefunguje. [token-neplatny]' };
  }
  if (status !== 200) {
    return { ok: false, renew, message: `Kontrola tokenu SITE_TOKEN selhala (HTTP ${status}). Token možná nemá přístup k repu ${siteRepo || 'webu'}. [token-nedostupny]` };
  }
  const date = parseExpiration(expiration);
  if (!date) return { ok: true, message: 'Token SITE_TOKEN funguje a nemá nastavenou dobu platnosti.' };
  const daysLeft = Math.floor((date.getTime() - now.getTime()) / DAY);
  const when = date.toISOString().slice(0, 10);
  if (daysLeft < warnDays) {
    return { ok: false, daysLeft, renew, message: `Token SITE_TOKEN vyprší ${when} (za ${Math.max(0, daysLeft)} dní). Je potřeba ho obnovit. [token-vyprsi]` };
  }
  return { ok: true, daysLeft, message: `Token SITE_TOKEN funguje, vyprší ${when} (za ${daysLeft} dní).` };
}

const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);

export const CONTENT_RUNS = {
  name: 'Zpracování obsahu',
  code: 'beh-selhal',
  never: 'Zpracování obsahu zatím neproběhlo.',
  consequence: 'Na stránce běhu je nahoře napsané proč. Dokud se to neopraví, nové obrazy se na web nedostanou.',
};
export const DRY_RUNS = {
  name: 'Zkušební běh zpracování',
  code: 'zkusebni-beh-selhal',
  never: 'Zkušební běh zpracování na testovacích datech zatím neproběhl.',
  consequence: 'Zpracování selhalo na testovacích datech, skutečný obsah by nejspíš selhal stejně. Opravit dřív, než autorka nahraje nové obrazy.',
};

/**
 * `runs`: workflow runs from the GitHub API (newest first), fields status, conclusion, created_at, html_url.
 * Not ok when the latest finished run failed. Failures within `days` that a later run fixed are only mentioned.
 * `workflow`: texts for the workflow (CONTENT_RUNS by default, DRY_RUNS for the dry run).
 */
export function evaluateRuns(runs, { now = new Date(), days = 7, workflow = CONTENT_RUNS } = {}) {
  const finished = runs.filter((r) => r.status === 'completed' && r.conclusion !== 'cancelled' && r.conclusion !== 'skipped');
  if (!finished.length) return { ok: true, message: workflow.never };
  const latest = finished[0];
  if (FAILED.has(latest.conclusion)) {
    return {
      ok: false,
      message: `Poslední běh „${workflow.name}“ (${day(latest.created_at)}) selhal: ${latest.html_url} [${workflow.code}]\n${workflow.consequence}`,
    };
  }
  const since = now.getTime() - days * DAY;
  const recentFailures = finished.filter((r) => FAILED.has(r.conclusion) && new Date(r.created_at).getTime() >= since);
  const tail = recentFailures.length ? ` Za posledních ${days} dní selhalo ${recentFailures.length}×, ale pozdější běh už prošel.` : '';
  return { ok: true, message: `Poslední běh „${workflow.name}“ (${day(latest.created_at)}) prošel.${tail}` };
}

const day = (iso) => String(iso).slice(0, 10);

/**
 * `commit`: latest commit on main of the site repository ({ sha, date }); `runs`: runs of deploy.yml on main (newest first).
 * Fine when that commit has a successful or still running deploy, or is younger than `graceHours`.
 */
export function evaluateDeploy(commit, runs, { now = new Date(), graceHours = 1 } = {}) {
  const short = commit.sha.slice(0, 7);
  const forCommit = runs.filter((r) => r.head_sha === commit.sha);
  const latest = forCommit[0];
  if (latest?.status === 'completed' && latest.conclusion === 'success') {
    return { ok: true, message: `Web je nasazený z posledního commitu ${short} (${day(latest.created_at)}).` };
  }
  if (latest && latest.status !== 'completed') return { ok: true, message: `Nasazení commitu ${short} právě probíhá.` };
  if (latest && FAILED.has(latest.conclusion)) {
    return { ok: false, message: `Nasazení webu z commitu ${short} selhalo: ${latest.html_url} [nasazeni-selhalo]
Web ukazuje starší verzi.` };
  }
  if (now.getTime() - new Date(commit.date).getTime() < graceHours * 60 * 60 * 1000) {
    return { ok: true, message: `Commit ${short} je čerstvý, nasazení se teprve spustí.` };
  }
  return { ok: false, message: `Poslední commit ${short} (${day(commit.date)}) se na web nenasadil, žádný úspěšný běh deploye pro něj není. [nasazeni-chybi]` };
}

/**
 * How many days ahead the plan of the game on the site should reach at least: what is left of it just before the next scheduled
 * run (a run plans PLAN_HORIZON days ahead, the next comes PLAN_RUN_INTERVAL days later). Less = a scheduled run was missed,
 * while days are still planned.
 */
export const GAME_PLAN_MIN_DAYS = PLAN_HORIZON - PLAN_RUN_INTERVAL;

/** GitHub turns the scheduled workflows of a public repository off after this many days without activity. */
export const SCHEDULE_IDLE_DAYS = 60;
/** From how many days without a commit the engine is reported: two weekly checks before its schedules are turned off. */
export const ENGINE_IDLE_WARN_DAYS = SCHEDULE_IDLE_DAYS - 2 * 7;

/**
 * The scheduled runs of the public engine (the test site on Pages and the dry run, every Sunday): GitHub turns them off after
 * SCHEDULE_IDLE_DAYS without activity in the repository, and the plan of the game of the test site runs out two weeks later.
 * `lastCommit`: the date of the latest commit on its main; `workflows`: its workflows ({ name, state }, the Actions API).
 * Not ok when one was turned off for inactivity (state disabled_inactivity), or the latest commit is ENGINE_IDLE_WARN_DAYS old.
 */
export function evaluateEngineActivity({ lastCommit, workflows }, { now = new Date(), warnDays = ENGINE_IDLE_WARN_DAYS, engineRepo } = {}) {
  const engine = engineRepo ? `Engine (${engineRepo.split('/').pop()})` : 'Engine';
  const off = workflows.filter((w) => w.state === 'disabled_inactivity').map((w) => `„${w.name}“`);
  if (off.length) {
    return { ok: false, message: `GitHub vypnul plánované běhy enginu${engineRepo ? ` (${engineRepo.split('/').pop()})` : ''}: ${off.join(', ')}. [planovane-behy-vypnute]
Ve veřejném repu je vypne po ${SCHEDULE_IDLE_DAYS} dnech bez aktivity. Zapni je: Actions → workflow → Enable workflow (a po běhu ukázky zkontroluj plán hry ukázky).` };
  }
  const idle = Math.floor((now.getTime() - new Date(lastCommit).getTime()) / DAY);
  if (idle >= warnDays) {
    const until = day(new Date(new Date(lastCommit).getTime() + SCHEDULE_IDLE_DAYS * DAY).toISOString());
    return { ok: false, message: `${engine} nemá commit v main od ${day(lastCommit)} (${idle} dní). [engine-necinny]
GitHub ve veřejném repu po ${SCHEDULE_IDLE_DAYS} dnech bez aktivity vypne plánované běhy (Ukázka na GitHub Pages, Zkušební běh zpracování), tady kolem ${until}; pak ukázce dojde plán dnů hry. Stačí do té doby jakýkoli commit do main.` };
  }
  const ago = idle === 0 ? 'dnes' : `před ${idle} ${idle === 1 ? 'dnem' : 'dny'}`;
  return { ok: true, message: `${engine} má poslední commit v main ${day(lastCommit)} (${ago}), plánované běhy jsou zapnuté.` };
}

/** What to look at when the plan of the game of a site ends soon: the content runs that extend it and their pull requests. */
export const siteGamePlanFix = (siteRepo) =>
  `Zkontroluj poslední běhy „Zpracování obsahu“ (běží i každou neděli samo) a pull request „Obsah: aktualizace“ v repu ${shortRepo(siteRepo)}.`;

/** What to look at when the plan in the repository of a site is long enough and only the deployed site has a short one. */
export const siteGamePlanDeployFix = (siteRepo) =>
  `Zkontroluj v repu ${shortRepo(siteRepo)} poslední běh „Deploy na GitHub Pages“ (Run workflow web nasadí znovu). Když prošel z posledního commitu, dny vynechal build enginu (sitePlan).`;

/** The same for the test site of the engine (check-health.mjs --demo-url): its plan is extended by each build of demo-pages.yml. */
export const demoGamePlanFix = (engineRepo) =>
  `Ukázka se staví při pushi do main a každou neděli: zkontroluj poslední běhy „Ukázka na GitHub Pages“ v repu ${engineRepo ? engineRepo.split('/').pop() : 'enginu'} (Run workflow ji postaví hned).`;

/**
 * `game`: the data of the game on the deployed site (/detail-dne/data.json: `epoch`, `plan.days`), or null when the site has no
 * game. Not ok when it has no planned day, or the last one is less than `minDays` after today (in Prague): every build of the
 * data extends the plan two weeks ahead (the content runs of a site and the test site of the engine every Sunday), so
 * a plan that ends soon means those runs stopped (or their pull requests do not merge); `fix` says what to look at
 * (default `siteGamePlanFix`). `repoLast` = the last day of the plan on main of the repository of the site (lastPlannedDay; null =
 * no plan there, undefined = not read, then only `fix`): long enough there = the content runs are fine and the plan only did not
 * get to the site (siteGamePlanDeployFix), otherwise the plan is short in the repository already (`fix`). Without a plan the game still goes on, computing the days as before, but new works reshuffle
 * its archive.
 */
export function evaluateGamePlan(game, { now = new Date(), minDays = GAME_PLAN_MIN_DAYS, siteRepo, fix = siteGamePlanFix(siteRepo), repoLast } = {}) {
  if (game === null) return { ok: true, message: 'Plán hry Detail dne nebyl zkontrolován (web hru nemá).' };
  const today = gameDay(pragueDate(now), game.epoch);
  const advice = () => {
    const repo = `repu ${shortRepo(siteRepo)}`;
    if (repoLast === undefined) return fix;
    if (repoLast === null) return `Plán chybí i v ${repo} (main). ${fix}`;
    const repoUntil = gameDate(repoLast, game.epoch);
    if (repoLast - today < minDays) return `Krátký je už v ${repo} (main, do ${repoUntil}). ${fix}`;

    return `V ${repo} (main) plán sahá do ${repoUntil}, jen se nedostal na web. ${siteGamePlanDeployFix(siteRepo)}`;
  };
  const days = Object.keys(game.plan?.days ?? {}).map(Number);
  if (!days.length) {
    return { ok: false, message: `Hra Detail dne na webu nemá plán dnů: hádanky počítá postaru a nové obrazy přeskládají její archiv. [plan-hry-chybi]
${advice()}` };
  }
  const last = Math.max(...days);
  const ahead = last - today;
  const until = gameDate(last, game.epoch);
  if (ahead < minDays) {
    return { ok: false, message: `Plán dnů hry Detail dne na webu sahá jen do ${until} (ještě ${Math.max(0, ahead)} dní, má aspoň ${minDays}). [plan-hry-dochazi]
Pak hra počítá dny postaru a nové obrazy přeskládají její archiv. ${advice()}` };
  }
  return { ok: true, message: `Plán dnů hry Detail dne sahá do ${until} (ještě ${ahead} dní).` };
}

/**
 * The kept analyses of the pictures of the game Detail dne (game/detail-dne/analysis/ of the repository of the site, a file a
 * work, scripts/lib/detail-game-data.mjs): a total over `maxBytes` or an average over `maxAverage` (a change of the analysis that
 * made it bigger) needs a look before the repository grows with every new picture.
 */
export const GAME_ANALYSIS_LIMITS = { maxBytes: 25_000_000, maxAverage: 60_000 };

/**
 * `files`: the sizes in bytes of the files of the kept analyses (null when they could not be read). Not ok over a limit of
 * GAME_ANALYSIS_LIMITS; the message always tells the total, the count and the average, to follow how they grow.
 */
export function evaluateGameAnalyses(files, limits = GAME_ANALYSIS_LIMITS, { siteRepo } = {}) {
  if (files === null) return { ok: true, message: 'Rozbory obrázků hry Detail dne nebyly zkontrolovány.' };
  if (!files.length) return { ok: true, message: 'Rozbory obrázků hry Detail dne v repu webu zatím nejsou (zapíše je první běh „Zpracování obsahu“).' };
  const total = files.reduce((sum, bytes) => sum + bytes, 0);
  const average = Math.round(total / files.length);
  const kilobytes = (bytes) => `${Math.round(bytes / 1000)} kB`;
  const told = `${total >= MB ? `${(total / MB).toFixed(1).replace('.', ',')} MB` : kilobytes(total)} (${files.length} obrazů, průměrně ${kilobytes(average)})`;
  const over = [
    total > limits.maxBytes && `celkem přes ${megabytes(limits.maxBytes)}`,
    average > limits.maxAverage && `průměr přes ${kilobytes(limits.maxAverage)} na obraz`,
  ].filter(Boolean);
  if (!over.length) return { ok: true, message: `Uložené rozbory obrázků hry Detail dne: ${told}.` };
  return {
    ok: false,
    message: `Uložené rozbory obrázků hry Detail dne jsou velké: ${told}, ${over.join(', ')}. [rozbory-hry-velke]\n`
      + `Repo webu s nimi roste s každým novým obrazem. Co s tím: README repa ${shortRepo(siteRepo)}, „Rozbor obrázků“ (méně míst na úroveň, `
      + 'zaokrouhlit barvy, jen potřebná pole).',
  };
}

/**
 * `pulls`: open pull requests from the content/update branch. They merge themselves (auto-merge) once
 * "Kontrola kódu" passes, so one open longer than `days` is stuck. Not ok then.
 */
export function evaluatePullRequest(pulls, { now = new Date(), days = 1 } = {}) {
  const pr = pulls[0];
  if (!pr) return { ok: true, message: 'Žádná aktualizace obsahu nečeká na sloučení.' };
  const age = Math.floor((now.getTime() - new Date(pr.created_at).getTime()) / DAY);
  if (age > days) {
    return { ok: false, message: `Aktualizace obsahu se nesloučila sama ani za ${age} dní: ${pr.html_url} [aktualizace-ceka]
Nejspíš neprošla „Kontrola kódu“ (červený křížek v pull requestu) nebo auto-merge není zapnutý.
Nové obrazy nejsou na webu, dokud se nesloučí.` };
  }
  return { ok: true, message: `Aktualizace obsahu čeká na sloučení ${age} dní: ${pr.html_url}` };
}

/**
 * `found`: ["<file>: <keys>"] from findUnknownAttributes, or null when the content was not available to check.
 * Not ok when a description has an attribute the pipeline does not know (a typo is silently ignored otherwise).
 */
export function evaluateUnknownAttributes(found) {
  if (found === null) return { ok: true, message: 'Popisy obrazů nebyly zkontrolovány (obsah není k dispozici).' };
  if (!found.length) return { ok: true, message: 'Žádný popis nemá neznámý atribut.' };
  return {
    ok: false,
    message: `Popisy s neznámým atributem (označené NEZNÁMÝ, nejspíš překlep; web ho nepoužije): [neznamy-atribut]\n`
      + found.map((f) => `- ${f}`).join('\n')
      + '\nOprav jeho název, nebo řádek smaž.',
  };
}

/**
 * `found`: ["<technique>: <files>"] from findUnknownTechniques, or null when the content was not available to check.
 * Not ok when a work has a technique without an art form for search engines (a new technique needs a rule).
 */
export function evaluateUnknownTechniques(found, { siteRepo } = {}) {
  if (found === null) return { ok: true, message: 'Techniky obrazů nebyly zkontrolovány (obsah není k dispozici).' };
  if (!found.length) return { ok: true, message: 'Každá technika má druh díla pro vyhledávače.' };
  return {
    ok: false,
    message: `Nová technika bez druhu díla (vyhledávače nepoznají, jestli je to malba, kresba, nebo grafika): [nova-technika]\n`
      + found.map((f) => `- ${f}`).join('\n')
      + `\nDoplň pravidlo do ARTFORMS v scripts/lib/seo.mjs (repo ${shortRepo(siteRepo)}), nebo oprav překlep v technice.`,
  };
}

/**
 * `found`: ["„<word>“ (<platforms>): <files>"] from findUntranslatedTags, or null when the content was not available.
 * Not ok when a technique or a tag of any work has no English word for Instagram or Pinterest: added before the work
 * goes there, the post and the pin have it in English from the start.
 */
export function evaluateUntranslatedTags(found, { siteRepo } = {}) {
  if (found === null) return { ok: true, message: 'Překlady štítků nebyly zkontrolovány (obsah není k dispozici).' };
  if (!found.length) return { ok: true, message: 'Každý štítek a technika má anglický překlad pro Instagram i Pinterest.' };
  return {
    ok: false,
    message: `Štítky nebo techniky bez anglického překladu pro Instagram a Pinterest: [preklad-chybi]\n`
      + found.map((f) => `- ${f}`).join('\n')
      + `\nDoplň překlad do site.config.yaml (repo ${shortRepo(siteRepo)}): instagramPost.en (hashtag bez mezer) a pinterestKeywords.en (slova s mezerami).`,
  };
}

/**
 * Size limits of GitHub (docs.github.com): a repository should stay below 1 GB (its whole history, every version of
 * every image), a site on GitHub Pages must stay below 1 GB. `warnShare`: the share of a limit from which the check fails,
 * so there is time to act (docs/github-provoz.md of the private documents of the administrator).
 */
export const SIZE_LIMITS = { repoBytes: 1_000_000_000, siteBytes: 1_000_000_000, warnShare: 0.7 };

const MB = 1_000_000;
const megabytes = (bytes) => `${Math.round(bytes / MB)} MB`;

/**
 * `sizes`: { site: bytes of the repository of the site, content: of the content repository, pages: of the last deployed
 * site (its Pages artifact) }, each null when it could not be read. Not ok when any of them reaches `warnShare` of its
 * limit; the message always lists all of them with their share, to follow how they grow.
 */
export function evaluateSizes(sizes, limits = SIZE_LIMITS, { siteRepo, engineRepo } = {}) {
  const items = [
    [`repo webu${siteRepo ? ` (${siteRepo})` : ''}`, sizes.site, limits.repoBytes],
    // the engine only when its size was asked for (`engine` in `sizes`)
    ...('engine' in sizes ? [[`engine${engineRepo ? ` (${engineRepo})` : ''}`, sizes.engine, limits.repoBytes]] : []),
    ['obsahové repo', sizes.content, limits.repoBytes],
    ['nasazený web (GitHub Pages)', sizes.pages, limits.siteBytes],
  ];
  const share = (bytes, limit) => Math.round((bytes / limit) * 100);
  const parts = items.map(([label, bytes, limit]) => (bytes === null || bytes === undefined
    ? `${label} nezjištěno`
    : `${label} ${megabytes(bytes)} (${share(bytes, limit)} % z ${megabytes(limit)})`));
  const over = items.filter(([, bytes, limit]) => typeof bytes === 'number' && bytes >= limit * limits.warnShare);
  if (!over.length) return { ok: true, message: `Velikost: ${parts.join(' · ')}.` };
  return {
    ok: false,
    message: `Blíží se limit velikosti GitHubu (${over.map(([label]) => label).join(', ')}): [blizi-se-limit]\n`
      + `Velikost: ${parts.join(' · ')}.\n`
      + 'Co s tím: kapitola „Velikost rep a webu“ v docs/github-provoz.md (soukromá dokumentace správce webu).',
  };
}

/**
 * Free minutes of GitHub Actions per month on GitHub Free: only private repositories use them (public ones run free).
 * `warnShare`: the share from which the check fails; also when the month at its pace so far would use them all
 * (from day `paceFromDay`, earlier the pace says little). Without minutes left GitHub stops the runs until the next month.
 */
export const MINUTE_LIMITS = { included: 2000, warnShare: 0.7, paceFromDay: 7 };

/** Permissions whose name on the page of a token differs from "Name with spaces" of their name in the API. */
const PERMISSION_LABELS = { repository_hooks: 'Webhooks', actions_variables: 'Variables' };
const ACCESS_LABELS = { read: 'Read-only', write: 'Read and write', admin: 'Admin' };

/**
 * The value of the header X-Accepted-GitHub-Permissions as named on the page of a token: "Plan: Read-only"; commas =
 * all of them, semicolons = alternatives ("nebo"). Metadata is on every token, so it is left out. '' = nothing to tell.
 */
export function permissionsText(header) {
  const sets = String(header ?? '').split(';').map((set) => set.split(',').map((p) => p.trim().split('=')).filter(([name, access]) => name && access && name !== 'metadata')
    .map(([name, access]) => `${PERMISSION_LABELS[name] ?? name[0].toUpperCase() + name.slice(1).replace(/_/g, ' ')}: ${ACCESS_LABELS[access] ?? access}`)
    .join(', ')).filter(Boolean);
  return [...new Set(sets)].join(' nebo ');
}

/**
 * A failed answer of the GitHub API with its own reason, and on a refusal the permission the token needs (`permissions`:
 * the header X-Accepted-GitHub-Permissions): "HTTP 403: Resource not … (tokenu chybí oprávnění Plan: Read-only)".
 */
export function httpFailure(status, body = '', permissions = null) {
  let reason;
  try {
    reason = JSON.parse(body)?.message;
  } catch {
    reason = null;
  }
  const needed = status === 403 && !/rate limit/i.test(reason ?? '') ? permissionsText(permissions) : '';
  return `HTTP ${status}${reason ? `: ${reason}` : ''}${needed ? ` (tokenu chybí oprávnění ${needed})` : ''}`;
}

/**
 * `items`: usageItems of the billing usage report of the month (GitHub API /users/<user>/settings/billing/usage),
 * or null when it could not be read (no CHECK_TOKEN); `isPrivate(repo)`: whether a repository is private.
 * Counts the Actions minutes of private repositories (per repository in the message); any amount to pay fails.
 */
export function evaluateMinutes(items, isPrivate, { now = new Date(), limits = MINUTE_LIMITS } = {}) {
  if (items === null) {
    return { ok: true, message: 'Minuty GitHub Actions nebyly zkontrolovány (chybí secret CHECK_TOKEN, viz docs/github-provoz.md v soukromé dokumentaci správce webu).' };
  }
  const minutes = items.filter((i) => i.product === 'actions' && /minute/i.test(String(i.unitType ?? '')) && isPrivate(i.repositoryName));
  const byRepo = new Map();
  for (const i of minutes) byRepo.set(i.repositoryName, (byRepo.get(i.repositoryName) ?? 0) + Number(i.quantity ?? 0));
  const used = [...byRepo.values()].reduce((a, b) => a + b, 0);
  const net = items.reduce((sum, i) => sum + Number(i.netAmount ?? 0), 0);
  const day = now.getUTCDate();
  const days = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const pace = Math.round((used / day) * days);
  const repos = [...byRepo].sort((a, b) => b[1] - a[1]).map(([repo, m]) => `${repo} ${Math.round(m)}`).join(', ');
  const share = Math.round((used / limits.included) * 100);
  const facts = `Minuty Actions soukromých rep za tento měsíc: ${Math.round(used)} z ${limits.included} (${share} %)`
    + `${repos ? `: ${repos}` : ''}; tímto tempem ${pace} za celý měsíc.`;
  if (net > 0) {
    return { ok: false, message: `GitHub účtuje platbu ${net.toFixed(2)} USD za tento měsíc. [placene-minuty]\n${facts}` };
  }
  const tooFast = day >= limits.paceFromDay && pace >= limits.included;
  if (used >= limits.included * limits.warnShare || tooFast) {
    return {
      ok: false,
      message: `Docházejí volné minuty GitHub Actions: [dochazeji-minuty]\n${facts}\n`
        + 'Bez minut GitHub zastaví zpracování obsahu až do dalšího měsíce. Co s tím: docs/github-provoz.md v soukromé dokumentaci správce webu.',
    };
  }
  return { ok: true, message: facts };
}

/**
 * `results`: [{ repo, diffs (compareSnapshots), noSnapshot (no stored export yet) }], or null when the settings were not
 * compared this time (`reason`: why). Not ok when a repository differs from its stored export: a setting changed by
 * mistake (auto-merge off, the ruleset gone) breaks the automation silently; a change made on purpose = export again.
 */
export function evaluateSettings(results, { reason = '', siteRepo } = {}) {
  if (results === null) return { ok: true, message: `Nastavení rep nebylo porovnáno${reason ? ` (${reason})` : ''}.` };
  const changed = results.filter((r) => r.diffs?.length || r.noSnapshot);
  if (!changed.length) return { ok: true, message: `Nastavení rep odpovídá uloženému exportu (${results.map((r) => r.repo).join(', ')}).` };
  return {
    ok: false,
    message: `Nastavení repa se liší od uloženého exportu: [nastaveni-se-zmenilo]\n`
      + changed.map((r) => (r.noSnapshot
        ? `- ${r.repo}: uložený export chybí`
        : `- ${r.repo}:\n${r.diffs.slice(0, 20).map((d) => `  - ${d}`).join('\n')}${r.diffs.length > 20 ? `\n  - … a dalších ${r.diffs.length - 20}` : ''}`)).join('\n')
      + '\nNeměl ho nikdo měnit? Vrať ho v Settings repa. Změna byla záměrná? Obnov export: '
      + `\`node scripts/repo-settings.mjs <repo> --out <docs/github-nastaveni/<jméno>.md>\` (repo ${shortRepo(siteRepo)}) a commitni ho.`,
  };
}

/** The steps to renew SITE_TOKEN, the token writing to the repository of the site `siteRepo`. */
export const renewTokenText = (siteRepo) => [
  'Jak token obnovit:',
  '',
  '1. GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens,',
  `   u tokenu pro ${siteRepo || 'repo webu'} zvol Regenerate token (nebo vytvoř nový se stejnými oprávněními:`,
  '   Contents a Pull requests, Read and write).',
  '2. Obsahové repo (to, ve kterém je tato kontrola) → Settings → Secrets and variables → Actions → SITE_TOKEN → Update, vlož nový token.',
  '3. Actions → Kontrola automatiky → Run workflow, ať se ověří, že je vše v pořádku.',
].join('\n');

/** The start of the messages of the checks of the deployed test site (check-health.mjs --demo-url). */
export const DEMO_LABEL = 'Ukázkový web';

/** A check of another site than the one of the report: its message starts with `label` ("Ukázkový web: …"), the rest stays. */
export const labelledCheck = (check, label) => ({ ...check, message: `${label}: ${check.message}` });

/**
 * Markdown report for the run page and the issue. `token` is the first check; its renew steps (`renew` of evaluateToken)
 * follow when it fails.
 * `codes`: the codes of the failed checks (and of the problems they list), each once in order, for the title of the
 * issue ("Automatika webu potřebuje pozornost [token-vyprsi] [obrazky-chybi]"), so e-mails can be filtered by them.
 */
export function formatReport(token, ...checks) {
  const all = [token, ...checks];
  const ok = all.every((c) => c.ok);
  const codes = [...new Set(all.filter((c) => !c.ok).flatMap((c) => codesOf(c.message)))];
  const lines = [
    `## ${ok ? '✓ Automatika je v pořádku' : '✗ Automatika potřebuje pozornost'}`,
    '',
    ...all.map((c) => `- ${c.ok ? '✓' : '✗'} ${c.message.replace(/\n/g, '\n  ')}`),
  ];
  if (!token.ok) lines.push('', token.renew ?? renewTokenText());
  return { ok, codes, text: lines.join('\n') + '\n' };
}
