// Stream SSE del core: heartbeat sulle connessioni inattive e id degli eventi
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { openSse } = require('../lib/sse');

function fakeRes() {
  const res = Object.assign(new EventEmitter(), {
    out: '', writableEnded: false, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    flushHeaders() {},
    write(chunk) { this.out += chunk; },
    end() { this.writableEnded = true; this.emit('close'); },
  });
  return res;
}

test('heartbeat ": ping" finché lo stream è aperto, id degli eventi validato', async () => {
  const res = fakeRes();
  const send = openSse(res, { heartbeat: 20 });
  assert.equal(res.headers['Content-Type'], 'text/event-stream');
  send('stdout', 'a', 7);
  send('stdout', 'b', 'bad id\ndata: x');
  send('stdout', 'c');
  assert.equal(res.out, 'id: 7\ndata: {"type":"stdout","data":"a"}\n\ndata: {"type":"stdout","data":"b"}\n\ndata: {"type":"stdout","data":"c"}\n\n');
  await new Promise(r => setTimeout(r, 70));
  assert.match(res.out, /: ping\n\n/);
  send.end();
  const len = res.out.length;
  await new Promise(r => setTimeout(r, 60));
  assert.equal(res.out.length, len, 'niente ping dopo la chiusura');
});
