import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { CODE_ROOT } from './lib/site-dir.mjs';

const WORKFLOWS = path.join(CODE_ROOT, '.github/workflows');
const workflow = async (name) => YAML.parse(await fs.readFile(path.join(WORKFLOWS, name), 'utf8'));
const stepsOf = (wf) => Object.values(wf.jobs).flatMap((job) => job.steps ?? []);
const allWorkflows = async () => Promise.all((await fs.readdir(WORKFLOWS)).filter((f) => f.endsWith('.yml')).map(async (f) => [f, await workflow(f)]));

/** The shared workflows a site or a content repository calls (workflow_call): they run the engine in the version of the site. */
const SHARED = ['process-content.yml', 'site-check.yml', 'site-deploy.yml', 'health-check.yml'];

test('every artifact of Pages keeps the hidden files of the site (/.well-known/), the action leaves them out by default', async () => {
  const uploads = (await allWorkflows()).flatMap(([name, wf]) => stepsOf(wf)
    .filter((step) => String(step.uses ?? '').startsWith('actions/upload-pages-artifact@')).map((step) => [name, step]));
  assert.deepEqual(uploads.map(([name]) => name).sort(), ['demo-pages.yml', 'site-deploy.yml']);
  for (const [name, step] of uploads) assert.equal(step.with?.['include-hidden-files'], true, name);
  // the hidden page it is for
  await fs.access(path.join(CODE_ROOT, 'src/pages/.well-known/tdmrep.json.ts'));
});

test('the test site on Pages is built weekly too: the build extends the plan of the game Detail dne (2 weeks), the health check wants 1', async () => {
  const wf = await workflow('demo-pages.yml');
  const crons = (wf.on?.schedule ?? []).map((s) => s.cron);
  assert.equal(crons.length, 1, 'one weekly schedule');
  const [minute, hour, dayOfMonth, month, dayOfWeek] = crons[0].split(' ');
  assert.deepEqual([dayOfMonth, month], ['*', '*'], 'every week');
  assert.match(dayOfWeek, /^[0-6]$/, 'one day of the week');
  // the plan is checked against weekly runs (GAME_PLAN_MIN_DAYS = PLAN_HORIZON - PLAN_RUN_INTERVAL)
  const { PLAN_RUN_INTERVAL } = await import('./lib/detail-game.mjs');
  assert.equal(PLAN_RUN_INTERVAL, 7, 'a weekly schedule');
  // on Sunday after the dry run (05:23 UTC), so the health check on Monday sees a fresh plan
  assert.equal(dayOfWeek, '0');
  assert.ok(Number(hour) * 60 + Number(minute) > 5 * 60 + 23, 'after the dry run');
  assert.ok(wf.on?.push && 'workflow_dispatch' in wf.on, 'still on a push to main and by hand');
});

test('the runs that extend the plan of the game come the day before the weekly health check: one missed run is reported at once', async () => {
  // the wrappers of a new site (docs/novy-web.md): "Zpracování obsahu" and "Kontrola automatiky"
  const guide = await fs.readFile(path.join(CODE_ROOT, 'docs/novy-web.md'), 'utf8');
  const wrappers = [...guide.matchAll(/```yaml\n([\s\S]*?)```/g)].map(([, text]) => YAML.parse(text)).filter((wf) => wf?.on?.schedule);
  const cronOf = (name) => {
    const found = wrappers.filter((wf) => wf.name === name);
    assert.equal(found.length, 1, name);
    return found[0].on.schedule[0].cron.split(' ');
  };
  const dayOf = (cron) => Number(cron[4]);
  const check = cronOf('Kontrola automatiky');
  const runs = { 'Zpracování obsahu': cronOf('Zpracování obsahu'), 'demo-pages.yml': (await workflow('demo-pages.yml')).on.schedule[0].cron.split(' ') };
  for (const [name, cron] of Object.entries(runs)) {
    assert.deepEqual([cron[2], cron[3]], ['*', '*'], `${name}: weekly`);
    assert.equal(dayOf(cron), (dayOf(check) + 6) % 7, `${name}: the day before the health check`);
  }
});

test('the shared workflows are workflow_call with a required engine-ref and check the engine out in that version', async () => {
  for (const name of SHARED) {
    const wf = await workflow(name);
    const call = wf.on?.workflow_call;
    assert.ok(call, `${name}: workflow_call`);
    assert.equal(call.inputs?.['engine-ref']?.required, true, `${name}: engine-ref required`);
    assert.equal(call.inputs?.['engine-repository']?.default, 'shamoh/web-tvorba-engine', `${name}: engine-repository`);
    const engine = stepsOf(wf).filter((step) => String(step.uses ?? '').startsWith('actions/checkout@') && step.with?.repository === '${{ inputs.engine-repository }}');
    assert.ok(engine.length, `${name}: a checkout of the engine`);
    for (const step of engine) assert.equal(step.with.ref, '${{ inputs.engine-ref }}', `${name}: the version of the site, never main`);
  }
});

test('the content update branch of the workflows is the one of the code (CONTENT_UPDATE_BRANCH), never the old name', async () => {
  const { CONTENT_UPDATE_BRANCH } = await import('./lib/binary.mjs');
  for (const [name] of await allWorkflows()) {
    const text = await fs.readFile(path.join(WORKFLOWS, name), 'utf8');
    assert.doesNotMatch(text, /obsah\/aktualizace/, name);
  }
  const pr = stepsOf(await workflow('process-content.yml')).find((step) => String(step.uses ?? '').startsWith('peter-evans/create-pull-request@'));
  assert.equal(pr.with.branch, CONTENT_UPDATE_BRANCH);
});

test('engine-update.yml: the updater runs the engine at main (never a version it would move) with a token that may change workflows', async () => {
  const wf = await workflow('engine-update.yml');
  assert.ok(wf.on?.workflow_call?.secrets?.UPDATE_TOKEN?.required, 'UPDATE_TOKEN: the token of the run may not change workflow files');
  const engine = stepsOf(wf).find((step) => step.with?.repository === '${{ inputs.engine-repository }}');
  assert.equal(engine.with.ref, undefined, 'the engine at its default branch');
  const prs = stepsOf(wf).filter((step) => String(step.uses ?? '').startsWith('peter-evans/create-pull-request@'));
  assert.deepEqual(prs.map((step) => [step.with.path, step.with.token, step.with['add-paths']]), [
    ['site', '${{ secrets.UPDATE_TOKEN }}', '.github/workflows'],
    ['content', '${{ secrets.UPDATE_TOKEN }}', '.github/workflows'],
  ]);
});

// The step is run for real with stand-ins for the preview server and for npm: `failures` = how many tries fail.
function takeScreenshots(script, failures) {
  const stubs = `npx() { :; }\ncurl() { :; }\nn=0\nnpm() { n=$((n+1)); echo "try $n"; [ "$n" -gt ${failures} ]; }\n`;
  const run = spawnSync('bash', ['-e', '-c', `${stubs}${script}`], { encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_WORKSPACE: '/tmp' } });
  return { ok: run.status === 0, tries: (run.stdout.match(/^try \d/gm) ?? []).length, warned: run.stdout.includes('::warning::') };
}

test('screenshots of the install dialog: a failed try is repeated once, a second failure fails the step (nothing is cached)', async () => {
  for (const name of ['site-deploy.yml', 'demo-pages.yml']) {
    const step = stepsOf(await workflow(name)).find((s) => s.name === 'Take the screenshots of this week');
    assert.deepEqual(takeScreenshots(step.run, 0), { ok: true, tries: 1, warned: false }, name);
    assert.deepEqual(takeScreenshots(step.run, 1), { ok: true, tries: 2, warned: true }, name);
    assert.deepEqual(takeScreenshots(step.run, 2), { ok: false, tries: 2, warned: true }, name);
    assert.equal(step['continue-on-error'], true, name);
  }
});
