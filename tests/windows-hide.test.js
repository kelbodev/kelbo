// Ogni processo figlio parte con windowsHide: su Windows, con Kelbo sotto PM2 (senza console),
// un comando a riga di comando lanciato senza l'opzione apre una finestra che lampeggia
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIRS = ['lib', 'routes', 'extensions', 'bin']; // test e testkit esclusi: girano in console
const CALL_RE = /\b(spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)\(/g;

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return ['node_modules', 'tests'].includes(e.name) ? [] : files(p);
    return e.name.endsWith('.js') && e.name !== 'testkit.js' ? [p] : [];
  });
}

// Testo della chiamata, dalla parentesi aperta a quella che la chiude
function callText(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}

test('ogni processo figlio parte con windowsHide', () => {
  const missing = [];
  const all = [path.join(ROOT, 'server.js'), ...DIRS.flatMap(d => files(path.join(ROOT, d)))];
  for (const file of all) {
    const src = fs.readFileSync(file, 'utf8');
    if (!/require\(['"](node:)?child_process['"]\)/.test(src)) continue;
    let m;
    while ((m = CALL_RE.exec(src))) {
      if (src[m.index - 1] === '.') continue; // re.exec(...), pty.spawn(...)
      if (!callText(src, m.index + m[1].length).includes('windowsHide')) {
        missing.push(`${path.relative(ROOT, file)}:${src.slice(0, m.index).split('\n').length}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});
