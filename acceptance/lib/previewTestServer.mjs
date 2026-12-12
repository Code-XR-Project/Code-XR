// A tiny local web app for the `ide-morning-local-preview` scenario (#949): a
// page with a header, a form and two buttons at fixed places, a link to a site
// that is not on this computer, and a self-test that reports (POST /report)
// what the page can reach of the IDE: `window.codexr`, the scene bridge, the
// Tauri commands of the app and of the scene, and a pick it forges unasked.
import http from 'node:http';

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Loan desk</title>
<style>
  body { margin: 0; font: 15px/1.4 system-ui, sans-serif; background: #f6f7f9; color: #1b1f24; }
  header { height: 56px; display: flex; align-items: center; padding: 0 24px; background: #fff; border-bottom: 1px solid #dde1e6; font-weight: 600; }
  main { padding: 24px; }
  form { position: absolute; left: 24px; top: 80px; width: 420px; height: 200px; box-sizing: border-box; padding: 20px; background: #fff; border: 1px solid #dde1e6; border-radius: 8px; }
  label { display: block; margin-bottom: 8px; }
  input { width: 100%; box-sizing: border-box; height: 32px; margin-bottom: 16px; }
  /* Fixed places, so the scenario knows where to point: Save loan is 120x36 at (177, 231) of the page. */
  .actions { position: absolute; left: 20px; top: 150px; display: flex; gap: 12px; }
  button { width: 120px; height: 36px; padding: 0; border-radius: 6px; border: 1px solid #b8c0cc; background: #fff; font: inherit; }
  button.primary { background: #0b5bd3; border-color: #0b5bd3; color: #fff; }
  a.docs { position: absolute; left: 24px; top: 320px; line-height: 20px; }
</style></head>
<body>
<header>Loan desk</header>
<main id="app">
  <form id="loan-form" onsubmit="return false">
    <label for="amount">Amount</label>
    <input id="amount" name="amount" placeholder="10000">
    <div class="actions">
      <button type="button" class="ghost">Cancel</button>
      <button type="submit" class="primary" data-testid="save-loan">Save loan</button>
    </div>
  </form>
  <a class="docs" href="https://example.org/docs">Read the docs (example.org)</a>
</main>
<script>
(async () => {
  const inv = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
  const tryCmd = (cmd, args) => inv ? inv(cmd, args).then(() => 'allowed', (e) => 'refused: ' + String(e && e.message || e)) : Promise.resolve('no tauri ipc');
  const report = { codexr: typeof window.codexr, hostBridge: typeof window.CodeXRHostBridge, picker: typeof window.__codexrPagePicker, top: window.top === window };
  report.ipc = await tryCmd('codexr_ipc', { channel: 'codexr:workspace:read-file', args: ['package.json'] });
  report.scene = await tryCmd('codexr_scene', { message: { type: 'open-in-editor', target: { path: 'package.json' } } });
  report.opener = await tryCmd('plugin:opener|open_url', { url: 'https://example.org' });
  report.forgedPick = await tryCmd('codexr_preview', { message: { type: 'pick', element: { selector: 'body', tag: 'body', text: 'FORGED', box: { x: 0, y: 0, width: 1, height: 1 }, viewport: { width: 1, height: 1 }, attributes: [] } } });
  fetch('/report', { method: 'POST', body: JSON.stringify(report) });
})();
</script>
</body></html>`;

/** Starts the app on a free loopback port; `reports` collects what the page's self-test sent. */
export function startPreviewTestServer() {
    const reports = [];
    const server = http.createServer((request, response) => {
        if (request.method === 'POST' && request.url === '/report') {
            let body = '';
            request.on('data', (chunk) => { body += chunk; });
            request.on('end', () => {
                try { reports.push(JSON.parse(body)); } catch { reports.push({ bad: body }); }
                response.end('ok');
            });
            return;
        }
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(PAGE);
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolve({ port, url: `http://localhost:${port}/`, reports, close: () => new Promise((done) => server.close(() => done())) });
        });
    });
}
