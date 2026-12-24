// Eventi delle estensioni verso le pagine aperte, al posto del polling: il backend di
// un'estensione chiama ctx.events.emit(tipo, dati) quando il suo stato cambia (un processo parte
// o finisce, un tunnel si collega, arriva una richiesta), ogni pagina li riceve su un solo stream
// SSE (GET /api/core/events) come "<codice>:<tipo>" e li passa a chi li ascolta (ctx.events.on).
// Gli eventi dicono che qualcosa è cambiato, non portano segreti: la pagina rilegge con le API.
const listeners = new Set();
const TYPE_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

function emit(code, type, data) {
  if (!TYPE_RE.test(String(type))) throw new Error(`[ext:${code}] tipo di evento non valido: ${type}`);
  const name = `${code}:${type}`;
  for (const fn of listeners) { try { fn(name, data ?? null); } catch { /* una pagina chiusa non ferma le altre */ } }
}
function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const count = () => listeners.size;

module.exports = { emit, subscribe, count, TYPE_RE };
