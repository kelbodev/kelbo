// Shim .cmd su Windows (npm, pm2…): lanciati come "node <script>" senza shell
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('../lib/testkit');
const { commandLine, shimTarget, _resolved } = require('../lib/system');

// shim generato da npm per un pacchetto globale (cmd-shim)
const CMD_SHIM = `@ECHO off\r
GOTO start\r
:find_dp0\r
SET dp0=%~dp0\r
EXIT /b\r
:start\r
SETLOCAL\r
CALL :find_dp0\r
\r
IF EXIST "%dp0%\\node.exe" (\r
  SET "_prog=%dp0%\\node.exe"\r
) ELSE (\r
  SET "_prog=node"\r
  SET PATHEXT=%PATHEXT:;.JS;=;%\r
)\r
\r
endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\pm2\\bin\\pm2" %*\r
`;

// npm.cmd installato con Node
const NPM_CMD = `:: Created by npm, please don't edit manually.\r
@ECHO OFF\r
SETLOCAL\r
SET "NODE_EXE=%~dp0\\node.exe"\r
IF NOT EXIST "%NODE_EXE%" (\r
  SET "NODE_EXE=node"\r
)\r
SET "NPM_PREFIX_JS=%~dp0\\node_modules\\npm\\bin\\npm-prefix.js"\r
SET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.js"\r
FOR /F "delims=" %%F IN ('CALL "%NODE_EXE%" "%NPM_PREFIX_JS%"') DO (\r
  SET "NPM_PREFIX_NPM_CLI_JS=%%F\\node_modules\\npm\\bin\\npm-cli.js"\r
)\r
IF EXIST "%NPM_PREFIX_NPM_CLI_JS%" (\r
  SET "NPM_CLI_JS=%NPM_PREFIX_NPM_CLI_JS%"\r
)\r
"%NODE_EXE%" "%NPM_CLI_JS%" %*\r
`;

function write(dir, rel, content = '') {
  const p = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

test('script lanciato da uno shim cmd-shim e dal npm.cmd di Node', () => {
  const dir = tmpDir('kelbo-shim-');
  const pm2 = write(dir, 'pm2.cmd', CMD_SHIM);
  const npm = write(dir, 'npm.cmd', NPM_CMD);
  assert.equal(shimTarget(pm2), null, 'script mancante');
  write(dir, 'node_modules/pm2/bin/pm2');
  write(dir, 'node_modules/npm/bin/npm-prefix.js');
  write(dir, 'node_modules/npm/bin/npm-cli.js');
  assert.equal(shimTarget(pm2), path.join(dir, 'node_modules', 'pm2', 'bin', 'pm2'));
  assert.equal(shimTarget(npm), path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  assert.equal(shimTarget(path.join(dir, 'missing.cmd')), null);
});

test('commandLine: invariato fuori da Windows, node + script per uno shim, shell solo con argomenti sicuri', () => {
  _resolved.clear();
  const dir = tmpDir('kelbo-shim-');
  const shim = write(dir, 'tool.cmd', CMD_SHIM.replace('pm2\\bin\\pm2', 'tool\\cli.js'));
  write(dir, 'node_modules/tool/bin/.keep');
  write(dir, 'node_modules/tool/cli.js');
  const bare = write(dir, 'bare.cmd', '@echo off\r\nsomething %*\r\n');
  const where = cmd => ({ tool: shim, bare, git: 'C:\\Git\\cmd\\git.exe' })[cmd] || null;
  const win = { platform: 'win32', where };

  assert.deepEqual(commandLine('npm', ['run', 'dev'], { platform: 'linux' }), { command: 'npm', args: ['run', 'dev'], shell: false });
  assert.deepEqual(commandLine('tool', ['start', 'C:\\a b\\&x'], win),
    { command: process.execPath, args: [path.join(dir, 'node_modules', 'tool', 'cli.js'), 'start', 'C:\\a b\\&x'], shell: false });
  assert.deepEqual(commandLine('git', ['status'], win), { command: 'C:\\Git\\cmd\\git.exe', args: ['status'], shell: false });
  assert.deepEqual(commandLine('nowhere', ['x'], win), { command: 'nowhere', args: ['x'], shell: false });
  assert.deepEqual(commandLine('bare', ['run', 'build:prod'], win), { command: bare, args: ['run', 'build:prod'], shell: true });
  assert.throws(() => commandLine('bare', ['a&calc'], win), { code: 'EUNSAFEARG' });
  assert.throws(() => commandLine('bare', ['%PATH%'], win), { code: 'EUNSAFEARG' });
  _resolved.clear();
});
