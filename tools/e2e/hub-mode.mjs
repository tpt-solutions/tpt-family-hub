// End-to-end check: the PWA detects a running tpt-cortex and shows Hub Mode.
//
// Drives an installed Chrome or Edge over the DevTools protocol, using real time
// (headless --virtual-time-budget fast-forwards timers and would skip the probe).
//
// Prerequisites:
//   1. Build the web app:        cd web && npm run build
//   2. Run the daemon on 9911 and serve the build:
//        TPT_WEB_DIR=<repo>/web/dist TPT_PORT=9911 cargo run -p tpt-cortex
//   3. Then:                     node tools/e2e/hub-mode.mjs
//
// Expected: the mode badge reads "Hub". Exit code 0 on pass, 1 on fail.
// Usage: node tools/e2e/hub-mode.mjs [url] [expected: hub|p2p]

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://localhost:9911/';
const expected = process.argv[3] ?? 'hub';
const DEBUG_PORT = 9333;

const browserCandidates = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const browser = browserCandidates.find((p) => existsSync(p));
if (!browser) {
  console.error('hub-mode: no Chrome or Edge found. Set CHROME_PATH.');
  process.exit(2);
}

const profile = mkdtempSync(join(tmpdir(), 'tpt-e2e-'));
const chrome = spawn(
  browser,
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(path, init) {
  const r = await fetch(`http://127.0.0.1:${DEBUG_PORT}${path}`, init);
  return r.json();
}

async function main() {
  let targets;
  for (let i = 0; i < 100; i++) {
    try {
      targets = await getJson('/json/list');
      if (targets.some((t) => t.type === 'page')) break;
    } catch {
      // Browser not ready yet.
    }
    await sleep(100);
  }
  const page = targets?.find((t) => t.type === 'page');
  if (!page) throw new Error('could not reach the browser DevTools endpoint');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('DevTools websocket failed'));
  });

  let id = 0;
  const pending = new Map();
  const exceptions = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      exceptions.push(d.exception?.description ?? d.text);
    }
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((res) => {
      const mid = ++id;
      pending.set(mid, res);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url });
  // Give the boot probe (1.5 s timeout) time to finish in real time.
  await sleep(4000);

  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
  const badge = (await evaluate("document.querySelector('.topbar .badge')?.textContent.trim() ?? ''")) ?? '';
  // The chat view appears once the local store, identity and wasm module have loaded.
  let chatRendered = false;
  for (let i = 0; i < 50 && !chatRendered; i++) {
    chatRendered = Boolean(await evaluate("document.querySelector('section.chat') !== null"));
    if (!chatRendered) await sleep(100);
  }
  // Each other tab must open and render its view without throwing.
  const tabChecks = [
    ['Lists', 'section.lists'],
    ['Calendar', 'section.calendar'],
    ['Album', 'section.album'],
    ['Vault', 'section.vault'],
  ];
  const tabResults = {};
  for (const [label, selector] of tabChecks) {
    await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(${JSON.stringify(label)})); if (b) b.click(); return Boolean(b); })()`);
    let rendered = false;
    for (let i = 0; i < 50 && !rendered; i++) {
      rendered = Boolean(await evaluate(`document.querySelector(${JSON.stringify(selector)}) !== null`));
      if (!rendered) await sleep(100);
    }
    tabResults[label] = rendered;
  }
  ws.close();

  const got = badge.startsWith('Hub') ? 'hub' : badge.startsWith('P2P') ? 'p2p' : 'unknown';
  console.log(`hub-mode: badge="${badge}" -> ${got} (expected ${expected})`);
  console.log(`hub-mode: chat view rendered: ${chatRendered}`);
  console.log(`hub-mode: other tabs rendered: ${JSON.stringify(tabResults)}`);
  if (exceptions.length) console.log(`hub-mode: uncaught exceptions: ${exceptions.join(' | ')}`);
  const tabsOk = Object.values(tabResults).every(Boolean);
  return got === expected && chatRendered && tabsOk && exceptions.length === 0;
}

let ok = false;
try {
  ok = await main();
} catch (err) {
  console.error(`hub-mode: ${err.message}`);
} finally {
  chrome.kill();
  await sleep(300);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    // Chrome may still hold the profile briefly on Windows; a leftover temp dir is harmless.
  }
}
process.exit(ok ? 0 : 1);
