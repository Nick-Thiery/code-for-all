// Browser tests for the scanner page, the cards and the standalone page, in
// Chromium, with the real Code.gs running in the fake Apps Script behind it.
//
//   node test/browser.mjs            run the checks
//   node test/browser.mjs --shots D  also save screenshots in folder D
//
// What this covers that the Node tests can't: the page itself (USB scanner
// typing, the camera with a fake video of a card, a photo of a card, finding a
// name, undo, the offline queue), the camera being blocked inside a sandboxed
// cross-origin frame like Apps Script's, and every printed QR code reading back.
// What it can't cover: iPhone Safari and Android Chrome on real phones, and
// Google's own frame. Those are in the README's phone checklist.

import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createGas } from './fake-gas.mjs';
import { buildAll } from '../scripts/build.mjs';

const require = createRequire(import.meta.url);
function loadPlaywright() {
  for (const name of ['playwright', '@playwright/test']) {
    try {
      return require(name);
    } catch (e) {
      /* try the next one */
    }
  }
  throw new Error('Playwright is not installed. Run: npm i -g playwright');
}
const { chromium } = loadPlaywright();

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shotsAt = process.argv.indexOf('--shots');
const shots = shotsAt !== -1 ? process.argv[shotsAt + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const tmp = join(root, 'test', '.tmp');
mkdirSync(tmp, { recursive: true });

const MONDAY = '2027-01-11T09:00:00+08:00';
const built = buildAll();
let failures = 0;

async function check(name, fn) {
  try {
    await fn();
    console.log('ok - ' + name);
  } catch (err) {
    failures++;
    console.log('not ok - ' + name);
    console.log('  ' + String(err && err.stack || err).split('\n').slice(0, 6).join('\n  '));
  }
}

// ------------------------------------------------------------------ files and server

function serve() {
  const files = {
    '/scanner.html': built['apps-script/Scanner.html'],
    '/standalone/index.html': built['standalone/index.html'],
    '/standalone/': built['standalone/index.html'],
    '/standalone/sw.js': built['standalone/sw.js'],
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/frame.html') {
      // Like Apps Script: the page runs in a sandboxed frame from another
      // origin, which is not given the camera.
      const src = url.searchParams.get('src');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!DOCTYPE html><title>frame</title><style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style>' +
        `<iframe id="app" sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-modals allow-downloads" src="${src}"></iframe>`);
      return;
    }
    const body = files[url.pathname];
    if (body === undefined) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': url.pathname.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8' });
    res.end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** A looping fake camera video showing a card's QR code (YUV4MPEG2, 4:2:0). */
function cameraVideo(gas, text, file) {
  const matrix = JSON.parse(gas.eval(`(function () {
    const q = qrcode(0, 'M'); q.addData(${JSON.stringify(text)}); q.make();
    const n = q.getModuleCount(); const m = [];
    for (let r = 0; r < n; r++) { const row = []; for (let c = 0; c < n; c++) row.push(q.isDark(r, c) ? 1 : 0); m.push(row); }
    return JSON.stringify(m);
  })()`));
  const W = 640;
  const H = 480;
  const cell = 9;
  const n = matrix.length;
  const size = n * cell;
  const x0 = Math.floor((W - size) / 2);
  const y0 = Math.floor((H - size) / 2);
  const y = Buffer.alloc(W * H, 200);
  for (let r = 0; r < size + 8 * cell; r++) {
    for (let c = 0; c < size + 8 * cell; c++) {
      const yy = y0 - 4 * cell + r;
      const xx = x0 - 4 * cell + c;
      if (yy < 0 || yy >= H || xx < 0 || xx >= W) continue;
      const mr = Math.floor((yy - y0) / cell);
      const mc = Math.floor((xx - x0) / cell);
      const dark = mr >= 0 && mr < n && mc >= 0 && mc < n && matrix[mr][mc];
      y[yy * W + xx] = dark ? 20 : 235;
    }
  }
  const uv = Buffer.alloc((W / 2) * (H / 2), 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), y, uv, uv]);
  const frames = Array(10).fill(frame);
  writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), ...frames]));
  return file;
}

/** Connects google.script.run in the page to the script running in Node. */
async function bridge(page, gas, net) {
  await page.exposeFunction('__gasCall', (fn, argsJson) => {
    if (net.offline) throw new Error('NetworkError: Connection failure due to HTTP 0');
    net.calls.push(fn);
    gas.asVisitor();
    const result = gas.run(fn, ...JSON.parse(argsJson));
    return JSON.stringify(result === undefined ? null : result);
  });
  await page.addInitScript((key) => {
    function runner() {
      let ok = () => {};
      let fail = () => {};
      const r = new Proxy({}, {
        get(_, prop) {
          if (prop === 'withSuccessHandler') return (f) => { ok = f; return r; };
          if (prop === 'withFailureHandler') return (f) => { fail = f; return r; };
          return (...args) => {
            window.__gasCall(String(prop), JSON.stringify(args)).then(
              (json) => ok(JSON.parse(json)),
              (err) => fail(new Error(String(err && err.message || err).replace(/^Error: /, ''))),
            );
          };
        },
      });
      return r;
    }
    window.google = {
      script: {
        get run() { return runner(); },
        url: { getLocation: (cb) => setTimeout(() => cb({ parameter: { key }, hash: '' }), 0) },
      },
    };
  }, gas.state.props.get('scannerKey'));
}

function newGas() {
  const gas = createGas({ now: MONDAY, quiet: true });
  gas.run('setUp');
  gas.state.alertAnswer = 'OK';
  gas.run('loadDemoData');
  return gas;
}

const text = (page, sel) => page.locator(sel).innerText();
const logFor = (gas, id) => gas.table('Log').filter((r) => r.ID === id && r.Date === '2027-01-11');

// ------------------------------------------------------------------ the tests

const server = await serve();
const base = `http://127.0.0.1:${server.address().port}`;
const otherOrigin = `http://localhost:${server.address().port}`;

const gasForCamera = newGas();
const video = cameraVideo(gasForCamera, 'SM0002', join(tmp, 'card.y4m'));
const browser = await chromium.launch({
  // CHROMIUM_PATH: use an installed Chromium when Playwright's own download doesn't match.
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`],
});

async function scannerPage(gas, options = {}) {
  const context = await browser.newContext({
    viewport: options.viewport || { width: 1280, height: 900 },
    deviceScaleFactor: options.scale || 1,
    timezoneId: 'Asia/Singapore',
    permissions: ['camera'],
    hasTouch: !!options.touch,
  });
  await context.clock.setFixedTime(new Date(MONDAY));
  const page = await context.newPage();
  page.on('dialog', (d) => d.accept());
  const net = { offline: false, calls: [] };
  await bridge(page, gas, net);
  await page.goto(options.url || base + '/scanner.html');
  return { context, page, net };
}

await check('a USB scanner checks someone in with a green tick, once', async () => {
  const gas = newGas();
  const { context, page } = await scannerPage(gas);
  await page.waitForFunction(() => document.querySelector('#conn').textContent.includes('everything sent'));
  await page.selectOption('#centre', 'Kolam CC');
  // A scanner types fast and presses Enter. Focus is not even in the box.
  await page.locator('body').click({ position: { x: 5, y: 300 } });
  await page.keyboard.type('SM0001', { delay: 5 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#result').className.includes('ok'));
  assert.equal(await text(page, '#resultTitle'), 'Aisha Test');
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  const rows = logFor(gas, 'SM0001');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].How, 'Scanner');
  assert.equal(rows[0].Centre, 'Kolam CC');
  assert.match(rows[0].Device, /Chrome/);

  // Scanned again: already checked in, nothing new in the Log.
  await page.keyboard.type('SM0001', { delay: 5 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#result').className.includes('already'));
  assert.match(await text(page, '#resultDetail'), /Already checked in at 9:00/);
  assert.equal(logFor(gas, 'SM0001').length, 1);
  assert.equal(await text(page, '#count'), '1');

  // Typed by hand, slowly: recorded as Typed.
  await page.fill('#code', '');
  await page.locator('#code').pressSequentially('sm0003', { delay: 90 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#resultTitle').textContent === 'Chitra Test');
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  assert.equal(logFor(gas, 'SM0003')[0].How, 'Typed');

  // An unknown card goes red once the sheet answers.
  await page.keyboard.type('SM0999', { delay: 5 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#result').className.includes('bad'));
  assert.equal(await text(page, '#resultTitle'), 'Card not recognised');
  assert.equal(logFor(gas, 'SM0999').length, 0);
  if (shots) await page.screenshot({ path: join(shots, 'scanner-laptop.png'), fullPage: true });
  await context.close();
});

await check('the live camera reads a card (Chromium with a fake camera)', async () => {
  const gas = newGas();
  const { context, page } = await scannerPage(gas);
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  await page.selectOption('#centre', 'Kolam CC');
  await page.click('#cameraBtn');
  await page.waitForFunction(() => document.querySelector('#resultTitle').textContent === 'Ben Test', null, { timeout: 15000 });
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  assert.equal(logFor(gas, 'SM0002')[0].How, 'Camera');
  // The camera keeps running for the next person, and doesn't check Ben in twice.
  await page.waitForTimeout(1500);
  assert.equal(logFor(gas, 'SM0002').length, 1);
  assert.equal(await page.locator('#camera').isVisible(), true);
  await page.click('#cameraStop');
  assert.equal(await page.locator('#camera').isVisible(), false);
  await context.close();
});

await check('a photo of a printed card checks someone in', async () => {
  const gas = newGas();
  gas.asAdmin();
  const cards = gas.run('cardsHtml', ['SM0005', 'SM0006']);
  // "Photograph" the printed cards: render them and take a screenshot.
  const shotContext = await browser.newContext({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 2 });
  const cardPage = await shotContext.newPage();
  await cardPage.setContent(cards);
  const photo = join(tmp, 'photo-of-card.png');
  await cardPage.locator('.card').first().screenshot({ path: photo });
  await shotContext.close();

  const { context, page } = await scannerPage(gas);
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  await page.selectOption('#centre', 'PGP Hall');
  await page.setInputFiles('#photoInput', photo);
  await page.waitForFunction(() => document.querySelector('#resultTitle').textContent === 'Esther Test', null, { timeout: 15000 });
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  const rows = gas.table('Log').filter((r) => r.ID === 'SM0005' && r.Date === '2027-01-11');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].How, 'Photo');
  assert.equal(rows[0].Centre, 'PGP Hall');
  assert.match(rows[0].Note, /Not a usual class day/);
  await context.close();
});

await check('inside a sandboxed frame without the camera (like Apps Script), the photo fallback takes over', async () => {
  const gas = newGas();
  const { context, page } = await scannerPage(gas, { url: `${base}/frame.html?src=${encodeURIComponent(otherOrigin + '/scanner.html')}` });
  const frame = page.frameLocator('#app');
  const app = page.frames().find((f) => f.url().includes('/scanner.html'));
  await app.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  await app.selectOption('#centre', 'Kolam CC');
  await frame.locator('#cameraBtn').click();
  await app.waitForFunction(() => document.querySelector('#resultTitle').textContent === 'The camera didn\'t open');
  assert.match(await frame.locator('#resultDetail').innerText(), /Take a photo of the card/);
  // The photo button is now first and highlighted, and the choice is remembered.
  const order = await app.evaluate(() => [...document.querySelectorAll('#actions button')].map((b) => b.id));
  assert.deepEqual(order, ['photoBtn', 'cameraBtn', 'findBtn']);
  assert.equal(await frame.locator('#cameraBtn').innerText(), 'Try the camera again');
  // A photo still works in the frame.
  gas.asAdmin();
  const cards = gas.run('cardsHtml', ['SM0001']);
  const shotContext = await browser.newContext({ deviceScaleFactor: 2 });
  const cardPage = await shotContext.newPage();
  await cardPage.setContent(cards);
  const photo = join(tmp, 'photo-frame.png');
  await cardPage.locator('.card').first().screenshot({ path: photo });
  await shotContext.close();
  await app.setInputFiles('#photoInput', photo);
  await app.waitForFunction(() => document.querySelector('#resultTitle').textContent === 'Aisha Test', null, { timeout: 15000 });
  await app.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  assert.equal(logFor(gas, 'SM0001')[0].How, 'Photo');
  await context.close();
});

await check('a forgotten card: find the name and check in by hand', async () => {
  const gas = newGas();
  const { context, page } = await scannerPage(gas, { viewport: { width: 375, height: 812 }, scale: shots ? 2 : 1, touch: true });
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  await page.selectOption('#centre', 'Kolam CC');
  await page.click('#findBtn');
  await page.fill('#findInput', 'ch');
  assert.equal(await page.locator('#findList button').count(), 1);
  await page.fill('#findInput', 'test');
  assert.match(await text(page, '#findHint'), /Showing 8 of 15/);
  await page.fill('#findInput', 'chi');
  await page.click('#findList button');
  assert.equal(await text(page, '#confirmName'), 'Chitra Test');
  assert.equal(await text(page, '#confirmCentre'), 'Kolam CC');
  await page.click('#confirmYes');
  await page.waitForFunction(() => document.querySelector('#resultTitle').textContent === 'Chitra Test');
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  assert.equal(logFor(gas, 'SM0003')[0].How, 'Manual');
  if (shots) await page.screenshot({ path: join(shots, 'scanner-phone.png'), fullPage: true });
  await context.close();
});

await check('when the Wi-Fi drops, scans are kept on the device and sent when it comes back', async () => {
  const gas = newGas();
  const { context, page, net } = await scannerPage(gas);
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  await page.selectOption('#centre', 'Kolam CC');
  net.offline = true;
  await context.setOffline(true);
  for (const id of ['SM0001', 'SM0002']) {
    await page.fill('#code', id);
    await page.press('#code', 'Enter');
  }
  // Still a green tick: the names list is already on the device.
  await page.waitForFunction(() => document.querySelector('#resultTitle').textContent === 'Ben Test');
  assert.match(await text(page, '#result'), /Saved on this device/);
  await page.waitForFunction(() => /Offline: 2 waiting to send/.test(document.querySelector('#conn').textContent));
  assert.equal(logFor(gas, 'SM0001').length, 0);
  // Only IDs are stored on the device, never names.
  const stored = await page.evaluate(() => JSON.stringify(Object.assign({}, localStorage)));
  assert.match(stored, /SM0001/);
  assert.doesNotMatch(stored, /Aisha|Ben Test/);
  if (shots) await page.screenshot({ path: join(shots, 'scanner-offline.png') });

  // The page is closed and opened again before the sheet can be reached:
  // the queue is still there.
  await context.setOffline(false);
  await page.reload();
  await page.waitForFunction(() => /waiting to send/.test(document.querySelector('#conn').textContent));
  assert.equal(logFor(gas, 'SM0001').length, 0);
  net.offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent), null, { timeout: 15000 });
  assert.equal(logFor(gas, 'SM0001').length, 1);
  assert.equal(logFor(gas, 'SM0002').length, 1);
  assert.equal(await text(page, '#count'), '2');
  await context.close();
});

await check('undo from the list cancels a check-in', async () => {
  const gas = newGas();
  const { context, page } = await scannerPage(gas);
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  await page.selectOption('#centre', 'Kolam CC');
  await page.fill('#code', 'SM0001');
  await page.press('#code', 'Enter');
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  await page.click('#recent button:has-text("Undo")');
  await page.waitForFunction(() => document.querySelector('#recent li').className === 'undone');
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  assert.equal(logFor(gas, 'SM0001')[0].Status, 'Undone');
  assert.equal(await text(page, '#count'), '0');
  await context.close();
});

await check('a wrong scanner key shows a clear problem and keeps the scans', async () => {
  const gas = newGas();
  const { context, page } = await scannerPage(gas);
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  await page.selectOption('#centre', 'Kolam CC');
  gas.asAdmin();
  gas.state.alertAnswer = 'YES';
  gas.run('changeScannerKey');
  await page.fill('#code', 'SM0001');
  await page.press('#code', 'Enter');
  await page.waitForFunction(() => !document.querySelector('#banner').hidden);
  assert.match(await text(page, '#banner'), /out of date.*1 check-in is kept on this device/);
  assert.match(await text(page, '#conn'), /Problem/);
  await context.close();
});

await check('every printed QR code reads back as exactly its ID', async () => {
  const gas = newGas();
  gas.asAdmin();
  const ids = gas.table('People').map((p) => p.ID);
  const html = gas.run('cardsHtml', ids);
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.setContent(html);
  await page.addScriptTag({ path: join(root, 'vendor', 'jsQR.js') });
  const decoded = await page.evaluate(async () => {
    const out = [];
    for (const img of document.querySelectorAll('img.qr')) {
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const data = g.getImageData(0, 0, c.width, c.height);
      const code = window.jsQR(data.data, c.width, c.height);
      out.push(code ? code.data : null);
    }
    return out;
  });
  assert.deepEqual(decoded, ids);
  // Ten cards fit on one A4 page.
  const pdf = await page.pdf({ format: 'A4', preferCSSPageSize: true });
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  assert.equal(pages, Math.ceil(ids.length / 10));
  if (shots) {
    await page.setViewportSize({ width: 900, height: 700 });
    await page.screenshot({ path: join(shots, 'cards.png') });
    writeFileSync(join(shots, 'cards.pdf'), pdf);
  }
  await context.close();
});

await check('the standalone page talks to the sheet through the web app address', async () => {
  const gas = newGas();
  const api = 'https://script.google.com/macros/s/TEST/exec';
  const context = await browser.newContext({ viewport: { width: 400, height: 800 }, timezoneId: 'Asia/Singapore', permissions: ['camera'] });
  await context.clock.setFixedTime(new Date(MONDAY));
  const calls = [];
  await context.route(api, async (route) => {
    const req = route.request();
    gas.asVisitor();
    calls.push(JSON.parse(req.postData()).fn);
    assert.equal(req.method(), 'POST');
    assert.match(req.headers()['content-type'], /^text\/plain/);
    const out = gas.run('doPost', { postData: { contents: req.postData() } });
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: out.getContent() });
  });
  const page = await context.newPage();
  const keyValue = gas.state.props.get('scannerKey');
  await page.goto(`${base}/standalone/#api=${encodeURIComponent(api)}&key=${keyValue}`);
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  // The key is taken out of the address bar and kept on the device.
  assert.equal(new URL(page.url()).hash, '');
  await page.selectOption('#centre', 'Marsiling Temple');
  await page.click('#cameraBtn');
  await page.waitForFunction(() => document.querySelector('#resultTitle').textContent === 'Ben Test', null, { timeout: 15000 });
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  assert.deepEqual(calls.slice(0, 2), ['apiBootstrap', 'apiSync']);
  assert.equal(gas.table('Log').filter((r) => r.ID === 'SM0002' && r.Centre === 'Marsiling Temple').length, 1);
  // Opened again without the hash: it remembers the link.
  await page.goto(`${base}/standalone/`);
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  await context.close();
});

await check('the standalone page opens with no connection once it has been opened before', async () => {
  const gas = newGas();
  const api = 'https://script.google.com/macros/s/TEST/exec';
  const context = await browser.newContext({ timezoneId: 'Asia/Singapore' });
  let reachable = true;
  await context.route(api, async (route) => {
    if (!reachable) return route.abort('internetdisconnected');
    gas.asVisitor();
    const out = gas.run('doPost', { postData: { contents: route.request().postData() } });
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: out.getContent() });
  });
  const page = await context.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto(`${base}/standalone/#api=${encodeURIComponent(api)}&key=${gas.state.props.get('scannerKey')}`);
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.evaluate(() => navigator.serviceWorker.controller !== null);
  reachable = false;
  await context.setOffline(true);
  await page.reload();
  await page.waitForSelector('#centre option[value="Kolam CC"]', { state: 'attached' });
  await page.selectOption('#centre', 'Kolam CC');
  await page.fill('#code', 'SM0001');
  await page.press('#code', 'Enter');
  // No names list after an offline start, so the card is saved to check later.
  await page.waitForFunction(() => document.querySelector('#result').className.includes('saved'));
  await page.waitForFunction(() => /Offline: 1 waiting to send/.test(document.querySelector('#conn').textContent));
  reachable = true;
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent), null, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('#resultTitle').textContent === 'Aisha Test');
  assert.equal(gas.table('Log').filter((r) => r.ID === 'SM0001' && r.Date === '2027-01-11').length, 1);
  await context.close();
});

await check('without the scanner link the page says where to get it', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/standalone/`);
  await page.waitForSelector('#needsLink:not([hidden])');
  assert.match(await text(page, '#needsLink'), /Get the scanner link/);
  await context.close();
});

await check('the scanner page has no obvious accessibility problems', async () => {
  const gas = newGas();
  const { context, page } = await scannerPage(gas, { viewport: { width: 375, height: 812 } });
  await page.waitForFunction(() => /everything sent/.test(document.querySelector('#conn').textContent));
  const problems = await page.evaluate(() => {
    const out = [];
    for (const elm of document.querySelectorAll('input:not([type=hidden]):not([hidden]), select')) {
      if (elm.id === 'photoInput') continue;
      const label = document.querySelector(`label[for="${elm.id}"]`) || elm.getAttribute('aria-label');
      if (!label) out.push('no label: #' + elm.id);
    }
    for (const b of document.querySelectorAll('button')) {
      const r = b.getBoundingClientRect();
      if (r.width && r.height < 44) out.push('button under 44px: ' + b.textContent.trim());
    }
    return out;
  });
  assert.deepEqual(problems, []);
  await context.close();
});

await browser.close();
server.close();
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
