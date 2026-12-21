// Builds the files you paste into (or push to) Apps Script, and the
// standalone scanner page.
//
//   node scripts/build.mjs          write dist/
//   node scripts/build.mjs --check  fail if dist/ is out of date
//
// dist/apps-script/   Code.gs, Scanner.html, Cards.html, Link.html, appsscript.json
// dist/standalone/    index.html and sw.js (the scanner page for hosting elsewhere)

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => readFileSync(join(root, 'src', name), 'utf8');
const vendor = (name) => readFileSync(join(root, 'vendor', name), 'utf8');

// Config first: other files read SMILE and the defaults when they run.
export const GS_ORDER = [
  'Config.gs',
  'Util.gs',
  'People.gs',
  'CheckIn.gs',
  'Attendance.gs',
  'WeeklyEmail.gs',
  'Setup.gs',
  'Cards.gs',
  'Demo.gs',
];

const banner = (what) =>
  `// ${what}\n// Built from project-smile/ by \`npm run build\`. Don't edit this file: edit project-smile/src and build again.\n`;

export function buildCodeGs() {
  const parts = GS_ORDER.map((name) => `// ===== ${name} =====\n\n${src(name).trim()}\n`);
  parts.push(
    '// ===== qrcode-generator 2.0.4 (MIT licence, see header below) =====\n\n' + vendor('qrcode-generator.js').trim() + '\n',
  );
  return banner('Project SMILE: QR code attendance. Paste this whole file into Code.gs.') + '\n' + parts.join('\n');
}

function jsQrScript() {
  return (
    '<script>\n/* jsQR 1.4.0, https://github.com/cozmo/jsQR, Apache License 2.0 (see vendor/jsQR-LICENSE.txt). */\n' +
    vendor('jsQR.js').trim() +
    '\n</script>'
  );
}

export function buildScanner({ standalone }) {
  let html = src('Scanner.html');
  if (!html.includes('<!--JSQR-->') || !html.includes('<!--STANDALONE_HEAD-->')) {
    throw new Error('Scanner.html is missing a build marker.');
  }
  const head = standalone
    ? [
        '<script>',
        'window.SMILE_STANDALONE = true;',
        "if ('serviceWorker' in navigator) {",
        "  window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });",
        '}',
        '</script>',
      ].join('\n')
    : '';
  html = html.replace('<!--STANDALONE_HEAD-->', head).replace('<!--JSQR-->', () => jsQrScript());
  return html;
}

// The standalone page's service worker: keeps a copy of the page so it opens
// without a connection. It never touches the requests to the sheet.
export const SW = `// Project SMILE standalone scanner: offline copy of the page.
const CACHE = 'smile-scanner-v1';
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', 'index.html'])).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('index.html'))),
  );
});
`;

export function buildAll() {
  return {
    'apps-script/Code.gs': buildCodeGs(),
    'apps-script/Scanner.html': buildScanner({ standalone: false }),
    'apps-script/Cards.html': src('Cards.html'),
    'apps-script/Link.html': src('Link.html'),
    'apps-script/appsscript.json': src('appsscript.json'),
    'standalone/index.html': buildScanner({ standalone: true }),
    'standalone/sw.js': SW,
  };
}

function main() {
  const check = process.argv.includes('--check');
  const files = buildAll();
  const stale = [];
  for (const [rel, content] of Object.entries(files)) {
    const out = join(root, 'dist', rel);
    if (check) {
      if (!existsSync(out) || readFileSync(out, 'utf8') !== content) stale.push(rel);
      continue;
    }
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, content);
  }
  if (check && stale.length) {
    console.error('dist/ is out of date: ' + stale.join(', ') + '. Run npm run build and commit the result.');
    process.exit(1);
  }
  console.log(check ? 'dist/ is up to date.' : 'Built ' + Object.keys(files).length + ' files in dist/.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
