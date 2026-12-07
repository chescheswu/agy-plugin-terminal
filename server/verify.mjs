import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { PtyManager } from './pty_manager.mjs';
import { WsBridge } from './ws_bridge.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..');

function getHelperPids() {
  const out = execSync('pgrep -f "plugins/terminal/server/pty_helper.py" || true', {
    encoding: 'utf8',
  }).trim();
  return new Set(out ? out.split(/\s+/).filter(Boolean) : []);
}

const baselinePids = getHelperPids();

async function waitForOutput(mgr, sessionId, needle, timeoutMs = 5000) {
  const start = Date.now();
  let cursor = 0;
  let collected = '';
  while (Date.now() - start < timeoutMs) {
    const res = await mgr.poll(sessionId, cursor, 150);
    cursor = res.seq;
    if (res.data) {
      collected += Buffer.from(res.data, 'base64').toString('utf8');
      if (collected.includes(needle)) return collected;
    }
  }
  throw new Error(`Timed out waiting for "${needle}". Got:\n${collected}`);
}

console.log('1. Checking dist/app.html...');
const htmlPath = join(PLUGIN_ROOT, 'dist', 'app.html');
assert.ok(existsSync(htmlPath), 'dist/app.html missing');
const htmlStat = statSync(htmlPath);
assert.ok(htmlStat.size > 50_000 && htmlStat.size < 10 * 1024 * 1024, `Unexpected HTML size: ${htmlStat.size}`);
const htmlText = readFileSync(htmlPath, 'utf-8');
assert.ok(htmlText.includes('xterm'), 'dist/app.html missing xterm');

console.log('2. Testing PtyManager (zsh UTF-8, resize, replay, codebuddy PATH, cleanup)...');
const tempDataDir = mkdtempSync(join(tmpdir(), 'agy-term-test-'));
const mgr = new PtyManager(tempDataDir);

try {
  const s1 = mgr.createSession({ kind: 'zsh', cols: 80, rows: 24 });
  assert.equal(s1.status, 'running');
  mgr.write(s1.id, 'echo "HELLO_中文_123"\n', 'utf8');
  await waitForOutput(mgr, s1.id, 'HELLO_中文_123');

  const resized = mgr.resize(s1.id, 120, 40);
  assert.equal(resized.cols, 120);
  assert.equal(resized.rows, 40);

  const replay = mgr.getReplay(s1.id);
  const replayText = Buffer.from(replay.data, 'base64').toString('utf8');
  assert.ok(replayText.includes('HELLO_中文_123'), 'Ring buffer replay missing output');
  assert.ok(replay.seq > 0);

  mgr.write(s1.id, 'codebuddy --version\n', 'utf8');
  await waitForOutput(mgr, s1.id, '2.');

  // Verify dead child PID reconciliation
  const sDead = mgr.createSession({ kind: 'zsh', cols: 80, rows: 24 });
  assert.equal(sDead.status, 'running');
  // Wait briefly for helper to report child pid
  for (let i = 0; i < 20; i++) {
    const cur = mgr.listSessions().find((x) => x.id === sDead.id);
    if (cur?.pid) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const deadBefore = mgr.listSessions().find((x) => x.id === sDead.id);
  assert.ok(deadBefore?.pid, 'Expected sDead to report pid');
  process.kill(deadBefore.pid, 'SIGKILL');
  for (let i = 0; i < 20; i++) {
    const cur = mgr.listSessions().find((x) => x.id === sDead.id);
    if (cur?.status === 'exited') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const deadAfter = mgr.listSessions().find((x) => x.id === sDead.id);
  assert.equal(deadAfter?.status, 'exited', 'Killed session should reconcile to exited');
  mgr.closeSession(sDead.id);

  console.log('3. Testing WsBridge auth + attach + live stream...');
  const bridge = new WsBridge(mgr);
  await bridge.start();
  try {
    await new Promise((resolvePromise, reject) => {
      const badWs = new WebSocket(`${bridge.url}?token=wrong-token`);
      badWs.on('close', (code) => {
        try {
          assert.equal(code, 4001);
          resolvePromise();
        } catch (e) {
          reject(e);
        }
      });
      badWs.on('error', () => {});
    });

    await new Promise((resolvePromise, reject) => {
      const goodWs = new WebSocket(`${bridge.url}?token=${bridge.token}`);
      let sawReplay = false;
      goodWs.on('open', () => {
        goodWs.send(JSON.stringify({ type: 'attach', sessionId: s1.id }));
      });
      goodWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'replay') {
          sawReplay = true;
          goodWs.send(
            JSON.stringify({
              type: 'input',
              sessionId: s1.id,
              data: Buffer.from('echo "WS_OK_999"\n', 'utf8').toString('base64'),
            })
          );
        } else if (msg.type === 'output' && sawReplay) {
          const txt = Buffer.from(msg.data, 'base64').toString('utf8');
          if (txt.includes('WS_OK_999')) {
            goodWs.close();
            resolvePromise();
          }
        }
      });
      goodWs.on('error', reject);
      setTimeout(() => reject(new Error('WsBridge stream timeout')), 5000);
    });
  } finally {
    await bridge.close();
  }

  const closed = mgr.closeSession(s1.id);
  assert.equal(closed.ok, true);
  assert.equal(closed.sessions.length, 0);
} finally {
  mgr.disposeAll();
}

await new Promise((r) => setTimeout(r, 250));

console.log('4. Testing MCP stdio server integration...');
const mcpDataDir = mkdtempSync(join(tmpdir(), 'agy-term-mcp-'));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(PLUGIN_ROOT, 'dist', 'server.mjs'), `--data-dir=${mcpDataDir}`],
});
const client = new Client({ name: 'verify-client', version: '1.0.0' }, { capabilities: {} });
await client.connect(transport);

try {
  const toolsRes = await client.listTools();
  const openTool = toolsRes.tools.find((t) => t.name === 'open_terminal');
  assert.ok(openTool, 'open_terminal tool missing');
  assert.equal(openTool._meta?.ui?.resourceUri, 'ui://terminal/app.html');
  assert.deepEqual(openTool._meta?.['com.google.antigravity/ui']?.entrypoints, [
    { type: 'global', title: 'Terminal' },
  ]);

  const appOnly = toolsRes.tools.filter((t) => t.name !== 'open_terminal');
  assert.ok(appOnly.length >= 9);
  for (const t of appOnly) {
    assert.deepEqual(t._meta?.ui?.visibility, ['app'], `${t.name} must be app-only`);
  }

  const res = await client.readResource({ uri: 'ui://terminal/app.html' });
  assert.equal(res.contents[0].mimeType, 'text/html;profile=mcp-app');
  const connectDomains = res.contents[0]._meta?.ui?.csp?.connectDomains || [];
  assert.ok(
    connectDomains.length === 1 && connectDomains[0].startsWith('ws://127.0.0.1:'),
    `Unexpected connectDomains: ${JSON.stringify(connectDomains)}`
  );

  const callRes = await client.callTool({ name: 'open_terminal', arguments: {} });
  assert.ok(!callRes.isError, 'open_terminal returned error');
  assert.ok(callRes.structuredContent?.sessions?.length === 1, 'Expected 1 auto-created zsh session');
  assert.ok(callRes.structuredContent?.ws?.url?.startsWith('ws://127.0.0.1:'));

  console.log('5. Testing Companion panel tools (Files, Sessions, Snippets, Notes, Split)...');
  const filesRes = await client.callTool({
    name: 'terminal_files_list',
    arguments: { dir: PLUGIN_ROOT, mode: 'all' },
  });
  assert.equal(filesRes.structuredContent?.ok, true);
  const entryNames = (filesRes.structuredContent?.entries || []).map((e) => e.name);
  assert.ok(entryNames.includes('plugin.json') && entryNames.includes('server'));

  const readRes = await client.callTool({
    name: 'terminal_file_read',
    arguments: { filePath: join(PLUGIN_ROOT, 'plugin.json') },
  });
  assert.equal(readRes.structuredContent?.ok, true);
  assert.equal(readRes.structuredContent?.isBinary, false);
  assert.ok(readRes.structuredContent?.content?.includes('"terminal"'));

  const cbRes = await client.callTool({ name: 'terminal_cb_sessions', arguments: {} });
  assert.ok(Array.isArray(cbRes.structuredContent?.live));
  assert.ok(Array.isArray(cbRes.structuredContent?.history));
  assert.ok(Array.isArray(cbRes.structuredContent?.recentPrompts));

  const savePrefsRes = await client.callTool({
    name: 'terminal_set_prefs',
    arguments: {
      splitRatio: 0.65,
      rightTab: 'sessions',
      snippets: [{ id: 's_test', title: 'Test', content: 'echo ok' }],
      notes: 'hello scratchpad',
      termFontSize: 15,
    },
  });
  assert.equal(savePrefsRes.structuredContent?.ok, true);

  const bootRes = await client.callTool({ name: 'terminal_bootstrap', arguments: {} });
  assert.equal(bootRes.structuredContent?.prefs?.splitRatio, 0.65);
  assert.equal(bootRes.structuredContent?.prefs?.rightTab, 'sessions');
  assert.equal(bootRes.structuredContent?.prefs?.snippets?.length, 1);
  assert.equal(bootRes.structuredContent?.prefs?.notes, 'hello scratchpad');
  assert.equal(bootRes.structuredContent?.prefs?.termFontSize, 15);

  const listRes = await client.callTool({ name: 'terminal_list', arguments: {} });
  assert.ok(Array.isArray(listRes.structuredContent?.sessions), 'terminal_list should return sessions array');
  assert.ok(listRes.structuredContent?.ws?.url, 'terminal_list should return ws url');

  const shellCmdRes = await client.callTool({
    name: 'terminal_cmd_suggestions',
    arguments: { cwd: PLUGIN_ROOT, modeOverride: 'shell' },
  });
  assert.equal(shellCmdRes.structuredContent?.activeMode, 'shell');
  assert.ok(shellCmdRes.structuredContent?.liveCwd, 'Expected liveCwd in command suggestions');
  const shellCmds = (shellCmdRes.structuredContent?.commands || []).map((c) => c.cmd);
  assert.ok(shellCmds.includes('codebuddy') && shellCmds.includes('ls -la'));

  const cbCmdRes = await client.callTool({
    name: 'terminal_cmd_suggestions',
    arguments: { cwd: PLUGIN_ROOT, modeOverride: 'codebuddy' },
  });
  assert.equal(cbCmdRes.structuredContent?.activeMode, 'codebuddy');
  const cbCmds = (cbCmdRes.structuredContent?.commands || []).map((c) => c.cmd);
  assert.ok(cbCmds.includes('/compact') && cbCmds.includes('/model'));
  assert.ok(Array.isArray(cbCmdRes.structuredContent?.skills), 'Expected dynamic skills array');

  const diffDir = mkdtempSync(join(tmpdir(), 'agy-term-diff-'));
  const diffFile = join(diffDir, 'sample.txt');
  writeFileSync(diffFile, 'one\n', 'utf8');
  execSync(
    'git init -q && git add sample.txt && git -c user.email=verify@local -c user.name=verify commit -qm init && printf "two\n" >> sample.txt',
    { cwd: diffDir, shell: '/bin/zsh' }
  );
  const diffRes = await client.callTool({
    name: 'terminal_file_diff',
    arguments: { dir: diffDir, filePath: diffFile },
  });
  assert.equal(diffRes.structuredContent?.ok, true);

  const tPrompts = Date.now();
  const rpRes = await client.callTool({ name: 'terminal_recent_prompts', arguments: {} });
  const rpElapsed = Date.now() - tPrompts;
  assert.ok(Array.isArray(rpRes.structuredContent?.recentPrompts));
  assert.ok(rpElapsed < 500, `terminal_recent_prompts too slow: ${rpElapsed}ms`);
} finally {
  await client.close();
}

await new Promise((r) => setTimeout(r, 300));
const afterPids = Array.from(getHelperPids()).filter((pid) => !baselinePids.has(pid));
assert.deepEqual(afterPids, [], `Found leftover pty_helper processes from verify: ${afterPids.join(',')}`);

console.log('All Terminal plugin checks passed.');
