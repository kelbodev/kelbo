// Gli stream delle estensioni di una pagina su una sola connessione.
//
// Con HTTP/1.1 il browser tiene poche connessioni per server: ogni EventSource aperto (le
// sessioni del terminale, l'output di npm, i file guardati dall'editor…) ne occupa una finché
// resta aperto, e quando sono tutte occupate le altre richieste della pagina restano in coda. La
// shell apre invece un solo stream (GET /api/core/mux) e ci fa passare gli altri: il server apre
// lo stream dell'estensione verso sé stesso (POST /api/core/mux/:id/open) e ne inoltra gli eventi
// con il numero che la pagina gli ha dato; close lo chiude. Stesso protocollo di Kelbo 3.
const http = require('http');
const { HEARTBEAT_MS } = require('./sse');

const MAX_SUBS = 256, MAX_MUXES = 64, MAX_EVENT = 8 * 1024 * 1024;
const muxes = new Map(); // id → { res, subs: Map(sub → richiesta verso l'estensione) }
let next = 1;

const write = (res, obj) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };

// Solo /api/ext/…, senza salti di cartella né caratteri di controllo
function validPath(p) {
  if (typeof p !== 'string' || p.length > 4096 || !p.startsWith('/api/ext/')) return false;
  if (/[\x00-\x20\x7f#]/.test(p)) return false;
  return !p.split('?')[0].split('/').some(s => s === '..' || s === '.');
}
const validLastId = v => typeof v === 'string' && /^[\x21-\x7e]{1,64}$/.test(v);

function open(req, res) {
  if (muxes.size >= MAX_MUXES) return res.status(503).end();
  const id = next++;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const m = { res, subs: new Map() };
  muxes.set(id, m);
  const timer = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, HEARTBEAT_MS);
  timer.unref?.();
  res.on('close', () => {
    clearInterval(timer);
    muxes.delete(id);
    for (const r of m.subs.values()) r.destroy();
  });
  write(res, { mux: id });
}

// { sub, path, lastEventId? } → { ok: true } se lo stream si è aperto, altrimenti { ok: false, status }
function openSub(req, res) {
  const m = muxes.get(Number(req.params.id));
  const sub = Number(req.body?.sub);
  const p = req.body?.path, last = req.body?.lastEventId;
  if (!Number.isSafeInteger(sub) || sub <= 0 || !validPath(p)) return res.status(400).json({ ok: false, status: 400 });
  if (!m) return res.status(404).json({ ok: false, status: 404 });
  if (m.subs.size >= MAX_SUBS && !m.subs.has(sub)) return res.json({ ok: false, status: 429 });
  // la stessa richiesta che manderebbe EventSource, con le intestazioni della pagina
  const headers = { accept: 'text/event-stream' };
  for (const h of ['host', 'cookie', 'origin', 'referer', 'user-agent', 'accept-language']) if (req.headers[h]) headers[h] = req.headers[h];
  if (last != null && validLastId(last)) headers['last-event-id'] = last;
  let answered = false;
  const answer = body => { if (!answered) { answered = true; res.json(body); } };
  const up = http.get({ host: '127.0.0.1', port: req.socket.localPort, path: p, headers }, r => {
    const sse = String(r.headers['content-type'] || '').startsWith('text/event-stream');
    if (r.statusCode !== 200 || !sse) { r.resume(); answer({ ok: false, status: r.statusCode }); return; }
    m.subs.get(sub)?.destroy();
    m.subs.set(sub, up);
    answer({ ok: true });
    let buf = '';
    r.setEncoding('utf8');
    r.on('data', chunk => {
      buf += chunk;
      let i;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const raw = buf.slice(0, i);
        buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
        const data = [];
        let eid = null;
        for (const line of raw.split(/\r?\n/)) {
          if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
          else if (line.startsWith('id:')) eid = line.slice(3).replace(/^ /, '');
        }
        if (data.length) write(m.res, eid != null ? { s: sub, d: data.join('\n'), i: eid } : { s: sub, d: data.join('\n') });
      }
      if (buf.length > MAX_EVENT) up.destroy();
    });
    const ended = () => {
      if (m.subs.get(sub) !== up) return;
      m.subs.delete(sub);
      write(m.res, { s: sub, e: true });
    };
    r.on('end', ended);
    r.on('close', ended);
  });
  up.on('error', () => {
    answer({ ok: false, status: 502 });
    if (m.subs.get(sub) === up) { m.subs.delete(sub); write(m.res, { s: sub, e: true }); }
  });
}

function closeSub(req, res) {
  const m = muxes.get(Number(req.params.id));
  const sub = Number(req.body?.sub);
  const up = m?.subs.get(sub);
  if (up) { m.subs.delete(sub); up.destroy(); }
  res.json({ ok: true });
}

module.exports = { open, openSub, closeSub, validPath };
