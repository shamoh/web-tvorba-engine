import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHROME_START_MS, devtoolsPageUrl, outputTail } from './chrome-start.mjs';

/** A clock that moves only when the code sleeps. */
function clock() {
  let time = 0;
  return { now: () => time, sleep: async (ms) => { time += ms; } };
}
const targets = async () => [{ type: 'page', webSocketDebuggerUrl: 'ws://page' }];

test('devtoolsPageUrl: a slow start (30 s) still succeeds', async () => {
  const c = clock();
  const url = await devtoolsPageUrl({
    ...c, listTargets: targets,
    readPortFile: async () => {
      if (c.now() < 30_000) throw new Error('ENOENT');
      return '1234\n/devtools';
    },
  });
  assert.equal(url, 'ws://page');
  assert.ok(CHROME_START_MS >= 60_000);
});

test('devtoolsPageUrl: waits while the targets cannot be listed or have no page yet', async () => {
  const answers = [() => { throw new Error('ECONNREFUSED'); }, () => [], () => [{ type: 'page', webSocketDebuggerUrl: 'ws://late' }]];
  const url = await devtoolsPageUrl({ ...clock(), readPortFile: async () => '1', listTargets: async () => answers.shift()() });
  assert.equal(url, 'ws://late');
});

test('devtoolsPageUrl: a timeout says how long it waited and what Chrome printed', async () => {
  await assert.rejects(
    devtoolsPageUrl({ ...clock(), timeoutMs: 2000, readPortFile: async () => '', listTargets: targets, output: () => 'GPU crashed' }),
    /Chrome did not start .*within 2 s\nChrome output:\nGPU crashed$/,
  );
});

test('devtoolsPageUrl: a process that is gone fails at once', async () => {
  const c = clock();
  await assert.rejects(
    devtoolsPageUrl({ ...c, readPortFile: async () => '', listTargets: targets, failure: () => 'exited with code 1' }),
    /exited with code 1$/,
  );
  assert.equal(c.now(), 0);
});

test('outputTail: keeps only the last lines, also across chunks', () => {
  const tail = outputTail(2);
  for (const chunk of ['one\ntw', 'o\nthree\n', 'four\n']) tail.add(chunk);
  assert.equal(tail.text(), 'three\nfour');
});
