/** Browser qualification for a built viewer and a caller-supplied linearised PDF. */
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { createServer } from 'node:http';
import { basename, extname, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    dist: { type: 'string' },
    pdf: { type: 'string' },
    page: { type: 'string' },
    'control-only': { type: 'boolean' },
    'idle-ms': { type: 'string', default: '0' },
    'inspect-signatures': { type: 'boolean' },
    'expect-annotation': { type: 'string' },
    'check-certification': { type: 'boolean' },
    'cross-origin': { type: 'boolean' },
    'require-partial': { type: 'boolean' },
  },
});
assert.ok(
  values.dist && values.pdf && values.page,
  'Supply --dist DIR --pdf FILE --page N (one-based)',
);
const dist = await realpath(values.dist);
const pdf = await realpath(values.pdf);
const size = (await stat(pdf)).size;
const later = Number(values.page) - 1;
const idleMs = Number(values['idle-ms']);
assert.ok(Number.isSafeInteger(idleMs) && idleMs >= 0, '--idle-ms must be a nonnegative integer');
assert.ok(
  Number.isSafeInteger(later) && later >= (values['check-certification'] ? 0 : 1),
  'Supply a later page (or the only page for a certified fixture)',
);
const contentTypes = {
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.css': 'text/css',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};
const requests = [];
const preflights = [];
const etag = '"fixture-' + size + '"';
const html = `<!doctype html><meta charset="utf-8">
<style>html,body,#viewer{margin:0;width:100%;height:100%;overflow:hidden}</style>
<div id="viewer"></div>
<script type="module">
import EmbedPDF from '/dist/embedpdf.js';
const mode = location.search.slice(1);
const source = new URL('/fixture.pdf?' + mode, location.href);
if (${Boolean(values['cross-origin'])}) source.hostname = 'localhost';
const url = source.href;
window.pictures = new Map();
window.errors = [];
window.element = EmbedPDF.init({
  target: '#viewer',
  src: mode === 'control' ? url : {kind:'rangeUrl',url},
  onReady(viewer) {
    viewer.documents.onOpenFailed(({error}) => window.errors.push(error.message));
    viewer.documents.onOpened(() => {
      viewer.get('render').onPictureStateChanged(({page, view, status}) => {
        if(view === 'stage' && status === 'ready') window.pictures.set(page.objectNumber, view);
      });
    });
  },
});
</script>`;

// Count actual PDF body bytes passed to the connection separately from unique source bytes.
// Recording intervals lets retries and overlapping range requests remain visible.
function snapshot(rows) {
  const segments = rows
    .filter((r) => r.sent)
    .map((r) => [r.start, r.start + r.sent])
    .sort((a, b) => a[0] - b[0]);
  let covered = 0,
    end = 0;
  for (const [lo, hi] of segments) {
    covered += Math.max(0, hi - Math.max(end, lo));
    end = Math.max(end, hi);
  }
  return {
    transferred: rows.reduce((n, r) => n + r.sent, 0),
    unique: covered,
    requests: rows.length,
    ranges: rows.filter((r) => r.status === 206).length,
  };
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(html);
      return;
    }
    if (url.pathname === '/fixture.pdf') {
      const mode = url.search.slice(1);
      if (values['cross-origin']) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Expose-Headers', 'Content-Range, ETag, Accept-Ranges');
      }
      if (req.method === 'OPTIONS') {
        preflights.push({ mode, headers: req.headers['access-control-request-headers'] });
        res
          .writeHead(204, {
            'Access-Control-Allow-Methods': 'GET, HEAD',
            'Access-Control-Allow-Headers': 'Range, If-Match',
            'Access-Control-Max-Age': '600',
          })
          .end();
        return;
      }
      if (req.headers['if-match'] && req.headers['if-match'] !== etag) {
        res.writeHead(412).end();
        return;
      }
      const rawRange = req.headers.range;
      const match = /^bytes=(\d+)-(\d*)$/.exec(rawRange || '');
      const ranged =
        mode === 'range' && match && (!req.headers['if-range'] || req.headers['if-range'] === etag);
      const start = ranged ? Number(match[1]) : 0;
      const end = ranged && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
      if (start > end || start < 0) {
        res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
        return;
      }
      const status = ranged ? 206 : 200;
      const headers = {
        'Content-Type': 'application/pdf',
        'Cache-Control': 'no-store',
        ETag: etag,
        'Content-Length': end - start + 1,
        'Accept-Ranges': mode === 'range' ? 'bytes' : 'none',
      };
      if (ranged) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
      const entry = {
        mode,
        method: req.method,
        requested: rawRange ?? null,
        ifMatch: req.headers['if-match'] ?? null,
        status,
        start,
        end,
        sent: 0,
      };
      requests.push(entry);
      res.writeHead(status, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const body = createReadStream(pdf, { start, end });
      body.on('data', (chunk) => {
        entry.sent += chunk.length;
      });
      res.on('close', () => body.destroy());
      body.on('error', (error) => res.destroy(error)).pipe(res);
      return;
    }
    if (url.pathname.startsWith('/dist/')) {
      const path = await realpath(resolve(dist, '.' + decodeURIComponent(url.pathname.slice(5))));
      if (!path.startsWith(dist + sep) || !(await stat(path)).isFile()) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': contentTypes[extname(path)] || 'application/octet-stream',
      });
      createReadStream(path)
        .on('error', (error) => res.destroy(error))
        .pipe(res);
      return;
    }
    res.writeHead(404).end();
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(error.message);
    if (!res.headersSent) res.writeHead(404);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
let browser;
const report = {
  fixture: basename(pdf),
  size,
  laterPage: later + 1,
  crossOrigin: Boolean(values['cross-origin']),
  modes: {},
};
try {
  browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  );
  report.browser = browser.version();
  for (const mode of values['control-only'] ? ['control'] : ['control', 'range', 'fallback']) {
    const page = await browser.newPage({
      viewport: { width: 960, height: 720 },
      deviceScaleFactor: 1,
    });
    const problems = [];
    page.on('pageerror', (err) => problems.push(err.message));
    const began = performance.now();
    const transfer = () => ({
      ...snapshot(requests.filter((r) => r.mode === mode)),
      elapsedMs: Math.round(performance.now() - began),
    });
    try {
      await page.goto(origin + '/?' + mode);
      const waitForPicture = async (index) => {
        await page.waitForFunction(
          (i) => {
            if (window.errors?.length) throw new Error(window.errors.join('\n'));
            const handle = window.element?.viewer;
            const p = handle?.documents.getPage(i);
            if (!p || !window.pictures.has(p.ref.objectNumber)) return false;
            return handle.get('stage').getCurrentPageIndex() === i;
          },
          index,
          { timeout: 60000 },
        );
        return transfer();
      };
      const pixelsFor = async (index) =>
        page.evaluate(async (i) => {
          const render = window.element.viewer.get('render');
          const picture = await render.renderPage(i, { width: 360, format: 'png' });
          const pixels = await createImageBitmap(await picture.blob());
          const canvas = new OffscreenCanvas(pixels.width, pixels.height);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(pixels, 0, 0);
          const data = ctx.getImageData(0, 0, pixels.width, pixels.height).data;
          pixels.close();
          const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
          return {
            width: canvas.width,
            height: canvas.height,
            sha256: Array.from(digest, (n) => n.toString(16).padStart(2, '0')).join(''),
          };
        }, index);
      const firstPaint = await waitForPicture(0);
      if (idleMs > 0) await new Promise((resolve) => setTimeout(resolve, idleMs));
      const beforeNavigation = transfer();
      await page.evaluate(
        (index) => window.element.viewer.get('stage').goToPage(index, { behavior: 'instant' }),
        later,
      );
      const laterPaint = await waitForPicture(later);
      const first = { atPaint: firstPaint, image: await pixelsFor(0) };
      const last = { atPaint: laterPaint, image: await pixelsFor(later) };
      report.modes[mode] = {
        first,
        last,
        beforeNavigation,
        idleMs,
        afterReadback: transfer(),
        http: requests.filter((r) => r.mode === mode),
        preflights: preflights.filter((r) => r.mode === mode),
      };
      if (values['expect-annotation']) {
        const annotation = await page.evaluate(async () => {
          const notes = window.element.viewer.get('annotation');
          try {
            const { annotation } = await notes.create(0, {
              subtype: 'square',
              box: { x: 12, y: 24, width: 36, height: 48 },
              interiorColor: '#ffcc00',
            });
            const rect = notes.get(annotation.ref).rect;
            await notes.delete(annotation.ref);
            return { allowed: true, rect };
          } catch (error) {
            return { allowed: false, code: error.code, message: error.message };
          }
        });
        assert.ok(['allow', 'deny'].includes(values['expect-annotation']));
        assert.equal(
          annotation.allowed,
          values['expect-annotation'] === 'allow',
          JSON.stringify(annotation),
        );
        if (!annotation.allowed) assert.equal(annotation.code, 'permission-denied');
        report.modes[mode].annotation = annotation;
      }
      if (values['check-certification'] || values['inspect-signatures']) {
        const certificate = await page.evaluate(async () => {
          const signatures = window.element.viewer.get('signature');
          await signatures.refresh();
          const snapshot = signatures.getSnapshot();
          return {
            chainValid: snapshot.chainValid,
            revisions: snapshot.revisions,
            protection: signatures.getProtection(),
            signed: signatures.listSignatures().filter((signature) => signature.signed).length,
          };
        });
        if (values['check-certification']) {
          assert.ok(certificate.signed > 0, 'no signed field found in the supplied fixture');
          assert.ok(
            certificate.protection?.enforced != null &&
              certificate.protection.certification != null,
            'a certified fixture must constrain editing',
          );
        }
        report.modes[mode].certificate = certificate;
        report.modes[mode].afterSignatureRead = transfer();
        if (mode !== 'control') assert.deepEqual(certificate, report.modes.control.certificate);
      }
      if (mode !== 'control') {
        assert.deepEqual(
          first.image,
          report.modes.control.first.image,
          'first-page pixels must match',
        );
        assert.deepEqual(
          last.image,
          report.modes.control.last.image,
          'later-page pixels must match',
        );
      }
      if (mode === 'range') {
        assert.ok(first.atPaint.ranges > 0, 'viewer never used the range route');
        const partial = requests.filter((r) => r.mode === mode && r.status === 206);
        assert.ok(
          partial.slice(1).every((r) => r.ifMatch === etag),
          'later ranges must pin the validator',
        );
        if (values['cross-origin'] && partial.length > 1) {
          assert.ok(
            preflights.some((r) => r.mode === mode && r.headers?.includes('if-match')),
            'missing validator preflight',
          );
        }
        if (values['require-partial'])
          assert.ok(first.atPaint.unique < size, 'first paint required complete file');
      }
      if (mode === 'fallback') {
        const bodies = requests.filter((r) => r.mode === mode && r.method === 'GET' && r.sent > 0);
        assert.equal(bodies.length, 1, 'a server that ignores Range should supply the file once');
        assert.ok(bodies[0].requested, 'fallback must begin with the range-aware loader');
        assert.equal(bodies[0].status, 200);
        assert.equal(bodies[0].sent, size);
      }
      assert.deepEqual(problems, []);
    } catch (error) {
      report.failed = {
        mode,
        message: error.message,
        transfer: transfer(),
        problems,
        detail: await page
          .evaluate(() => ({
            errors: window.errors,
            document: window.element?.viewer?.documents.list(),
            current: window.element?.viewer?.get('stage').getCurrentPageIndex(),
            pictures: Array.from(window.pictures || []),
          }))
          .catch(() => null),
      };
      throw error;
    } finally {
      await page.close();
    }
  }
} finally {
  console.log(JSON.stringify(report, null, 2));
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
