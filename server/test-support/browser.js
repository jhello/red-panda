// Exercise the shared frontend with real DOM events and IndexedDB. Each run
// gets its own temporary browser profile, without touching a developer's tabs.
import { execFile, spawn } from 'node:child_process';
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url));
const web = join(root, 'web');
export const chrome = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find((p) => p && existsSync(p));

// Sample outside V8, including during synchronous parsing. A navigation can
// change the renderer. Report the largest renderer, not the browser's total.
const exec = promisify(execFile);
export async function measureRenderer(browser, page, run) {
  const resident = async () => {
    const { processInfo } = await browser('SystemInfo.getProcessInfo');
    const pids = processInfo.filter(p => p.type === 'renderer').map(p => p.id);
    const { stdout } = await exec('ps', ['-o', 'rss=', '-p', pids.join(',')]);
    return Math.max(...stdout.trim().split(/\s+/).map(Number)) / 1024;
  };
  await page('HeapProfiler.collectGarbage');
  const baseMiB = await resident();
  let peakMiB = baseMiB;
  let running = true;
  const work = run().finally(() => { running = false; });
  const sample = async () => {
    do {
      peakMiB = Math.max(peakMiB, await resident());
      if (running) await wait(3);
    } while (running);
  };
  const [result] = await Promise.all([work, sample()]);
  return { ...result, baseMiB, peakMiB, deltaMiB: peakMiB - baseMiB };
}

export async function openBrowser(t, sourceDir = web) {
  const tmp = join(root, '.tmp');
  mkdirSync(tmp, { recursive: true });
  const dir = mkdtempSync(join(tmp, 'web-test-'));
  const child = spawn(chrome, [
    '--headless', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-sync', '--disable-extensions',
    '--user-data-dir=' + join(dir, 'profile'), 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

  let serial = 0;
  let buffer = '';
  let stopped;
  const pending = new Map();
  function settle(id, error, value) {
    const job = pending.get(id);
    if (!job) return;
    clearTimeout(job.timer);
    pending.delete(id);
    if (error) job.reject(error);
    else job.resolve(value);
  }
  function fail(error) {
    stopped = error;
    for (const id of pending.keys()) settle(id, error);
  }
  const closed = new Promise(resolve => child.once('close', resolve));
  child.once('error', fail);
  child.once('exit', (code, signal) => fail(new Error('Chrome exited: ' + (signal || code))));
  child.stdio[3].on('error', fail);
  child.stdio[4].on('error', fail);
  child.stdio[4].setEncoding('utf8').on('data', (data) => {
    const packets = (buffer + data).split('\0');
    buffer = packets.pop();
    for (const packet of packets) {
      const { id, error, result } = JSON.parse(packet);
      settle(id, error && new Error(error.message), result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (stopped) return reject(stopped);
    const id = ++serial;
    // Runtime.evaluate's execution timeout does not cover pending promises.
    const timer = setTimeout(() => settle(id, new Error(method + ' timed out')), 15000);
    pending.set(id, { resolve, reject, timer });
    child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });

  t.after(async () => {
    if (child.pid && child.exitCode === null && !child.signalCode) {
      const force = setTimeout(() => child.kill('SIGKILL'), 3000);
      send('Browser.close').catch(() => {});
      await closed;
      clearTimeout(force);
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  const evaluate = async (expression, target = sessionId) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, timeout: 15000,
    }, target);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  // Each case boots the actual scripts in a fresh file:// document. Inject
  // the test before the final init() call, without exposing production hooks.
  // Keep dynamic assets relative to the document. A <base> tag changes
  // history.replaceState too, so use the same directory layout as the APK.
  const www = join(dir, 'www');
  cpSync(sourceDir, www, { recursive: true, mode: constants.COPYFILE_FICLONE });
  const fixture = join(www, 'index.html');
  const html = readFileSync(fixture, 'utf8');
  const entry = /<script src="app\.js(?:\?[^"]*)?"><\/script>/;
  if (!entry.test(html)) throw new Error('Cannot locate frontend script');
  writeFileSync(fixture, html.replace(entry, ''));
  const source = readFileSync(join(www, 'app.js'), 'utf8');
  const boot = /  init\(\);\s*\}\)\(\);\s*$/;
  if (!boot.test(source)) throw new Error('Cannot locate frontend boot call');
  let sequence = 0;
  async function run(fn) {
    const url = pathToFileURL(fixture).href + '?case=' + ++sequence;
    await page('Page.navigate', { url });
    const deadline = Date.now() + 5000;
    for (;;) {
      const loaded = await evaluate('document.readyState === "complete" && location.href').catch(() => false);
      if (loaded === url) break;
      if (stopped) throw stopped;
      if (Date.now() >= deadline) throw new Error('Browser fixture did not load');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const testBody = `
      state.ready = true;
      state.server = 'http://127.0.0.1';
      state.online = true;
      state.user = { id: ${sequence} };
      state.token = 'fixture';
      const write = typeof localRepository === 'undefined' ? transaction : localRepository.transaction;
      const putRecord = (name, value) => write(name, 'readwrite', tx => tx.objectStore(name).put(value));
      const readBlobUrl = url => new Promise(resolve => {
        if (!url.startsWith('blob:')) throw new Error('Expected a local object URL');
        const xhr = new XMLHttpRequest();
        xhr.open('GET', url);
        xhr.onload = () => resolve(xhr.responseText);
        xhr.onerror = () => resolve('revoked');
        xhr.send();
      });
      const waitFor = async (check) => {
        for (let i = 0; i < 200; i++) {
          if (await check()) return;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error('Timed out waiting for ' + check);
      };
      return (${fn.toString()})();
    })();`;
    // Isolate cached logins and stub fetch before the connection manager binds it.
    await evaluate("localStorage.clear(); window.fetch = () => { throw new Error('Unexpected network request'); }; void 0");
    return evaluate(source.replace(boot, () => testBody));
  }
  return { page, evaluate, run, browser: send };
}
