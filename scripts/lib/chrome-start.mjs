// Waiting for a Chrome without a window to start (scripts/app-screenshots.mjs): the DevTools address of its page, or an
// error that says why there is none, with the end of what Chrome printed.

/** How long a start may take; a busy CI runner needs far more than a computer. */
export const CHROME_START_MS = 60_000;
const INTERVAL_MS = 100;

/** Keeps the last `lines` lines of an output that arrives in chunks. */
export function outputTail(lines = 20) {
  let text = '';
  return {
    add(chunk) {
      text = `${text}${chunk}`.split('\n').slice(-(lines + 1)).join('\n');
    },
    text: () => text.trim(),
  };
}

/**
 * The WebSocket address of Chrome's page. `readPortFile` reads DevToolsActivePort of its profile, `listTargets(port)`
 * its targets (both may fail while it starts), `failure()` says why the process is gone ('' while it runs).
 */
export async function devtoolsPageUrl({ readPortFile, listTargets, failure = () => '', output = () => '', timeoutMs = CHROME_START_MS,
  now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const startedAt = now();
  const fail = (reason) => {
    const printed = output();
    return new Error(`Chrome did not start (CHROME=…?): ${reason}${printed ? `\nChrome output:\n${printed}` : ''}`);
  };
  for (;;) {
    const gone = failure();
    if (gone) throw fail(gone);
    const [port] = (await readPortFile().catch(() => '')).split('\n');
    if (port) {
      const targets = await listTargets(port).catch(() => []);
      const page = targets.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    }
    if (now() - startedAt >= timeoutMs) throw fail(`no DevTools page within ${timeoutMs / 1000} s`);
    await sleep(INTERVAL_MS);
  }
}
