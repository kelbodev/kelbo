// Eventi del server verso le pagine (lib/events.js, Kelbo 2.59): un solo stream per pagina con gli
// eventi "<codice>:<tipo>" di tutte le estensioni, al posto del polling. NPM avvisa quando un
// processo parte o finisce (e lo stream dei suoi log arriva senza intervalli), il Mock quando parte
// o si ferma, Git (stream del repository) quando un file o la cartella di git cambiano.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, tmpDir, makeRepo } = require('../lib/testkit');
const serverEvents = require('../lib/events');

let srv, projectDir;
before(async () => {
  projectDir = makeRepo(path.join(tmpDir(), 'app'), { scripts: { quick: 'node -e "console.log(\'fatto\')"' } });
  srv = await startServer({ groups: [], servers: [], projects: [{ id: 'app', label: 'App', path: projectDir }] });
});
after(() => srv.stop());

// stream SSE: raccoglie gli eventi; until(pred) aspetta quello che serve
function stream(p) {
  const seen = [], waiters = [];
  let req;
  const opened = new Promise((ok, fail) => {
    req = http.get({ host: '127.0.0.1', port: srv.port, path: p, headers: { Accept: 'text/event-stream', Host: `127.0.0.1:${srv.port}` } }, res => {
      assert.equal(res.statusCode, 200);
      let buf = '';
      res.setEncoding('utf8').on('data', d => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const line = buf.slice(0, i).split('\n').find(l => l.startsWith('data: ')); buf = buf.slice(i + 2);
          if (!line) continue;
          seen.push(JSON.parse(line.slice(6)));
          for (const w of [...waiters]) w();
        }
      });
      ok();
    });
    req.on('error', fail);
  });
  const until = (pred, ms = 8000) => new Promise((ok, fail) => {
    const check = () => { const ev = seen.find(pred); if (ev) { waiters.splice(waiters.indexOf(check), 1); clearTimeout(timer); ok(ev); } };
    const timer = setTimeout(() => { waiters.splice(waiters.indexOf(check), 1); fail(new Error(`nessun evento in ${p}: ${JSON.stringify(seen)}`)); }, ms);
    waiters.push(check); check();
  });
  return { seen, opened, until, close: () => req.destroy() };
}

test('stream degli eventi: core:ready, poi gli eventi delle estensioni con il loro codice', async () => {
  const s = stream('/api/core/events');
  await s.opened;
  await s.until(e => e.type === 'core:ready');
  // NPM: processo partito e finito; lo stream dei log arriva fino in fondo senza polling
  const r = await srv.request('POST', '/api/ext/npm/projects/app/run', { body: { script: 'quick' } });
  assert.equal(r.status, 200, r.text);
  await s.until(e => e.type === 'npm:processes');
  const logs = stream(`/api/ext/npm/processes/${r.json.id}/stream`);
  await logs.until(e => e.type === 'exit');
  assert.match(logs.seen.map(e => e.data).join(''), /fatto/);
  await s.until(e => e.type === 'npm:processes' && s.seen.filter(x => x.type === 'npm:processes').length >= 2); // partito e finito
  // Mock: avvio e arresto
  const port = await new Promise(ok => { const x = net.createServer().listen(0, '127.0.0.1', () => { const p = x.address().port; x.close(() => ok(p)); }); });
  const m = (await srv.request('POST', '/api/ext/mock-server/mocks', { body: { label: 'Ev', port } })).json;
  s.seen.length = 0;
  await srv.request('POST', `/api/ext/mock-server/mocks/${m.id}/start`, { body: {} });
  await s.until(e => e.type === 'mock-server:mocks');
  s.seen.length = 0;
  await srv.request('POST', `/api/ext/mock-server/mocks/${m.id}/stop`, { body: {} });
  await s.until(e => e.type === 'mock-server:mocks');
  s.close();
  // tipi non validi rifiutati da chi li manda
  assert.throws(() => serverEvents.emit('x', 'Con Spazi'), /tipo di evento/);
});

test('Git: lo stream del repository avvisa per i file cambiati e per i commit', async () => {
  const repo = (await srv.request('GET', '/api/ext/git/repos')).json.find(r => r.id === 'app');
  assert.ok(repo);
  const s = stream(`/api/ext/git/repos/${repo.id}/watch`);
  await s.until(e => e.type === 'ready');
  fs.writeFileSync(path.join(projectDir, 'package.json'), fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8') + '\n');
  await s.until(e => e.type === 'changed');
  // la lettura dello stato non riscrive l'index (nessun evento da sola)
  await new Promise(r => setTimeout(r, 600));
  s.seen.length = 0;
  for (let i = 0; i < 3; i++) await srv.request('GET', `/api/ext/git/repos/${repo.id}/status`);
  await new Promise(r => setTimeout(r, 800));
  assert.deepEqual(s.seen.filter(e => e.type === 'changed'), []);
  const g = (...a) => execFileSync('git', a, { cwd: projectDir, stdio: 'pipe' });
  g('-c', 'user.email=t@example.invalid', '-c', 'user.name=T', 'commit', '-qam', 'ev');
  await s.until(e => e.type === 'changed');
  s.close();
});
