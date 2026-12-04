import { execFile } from 'node:child_process';
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expandHome, resolveValidDir } from './pty_manager.mjs';

const execFileAsync = promisify(execFile);
const PREVIEW_MAX_BYTES = 128 * 1024;
const SESSION_HEAD_BYTES = 32 * 1024;
const HISTORY_TAIL_BYTES = 64 * 1024;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', '__pycache__']);
const TARGET_RE = /^[a-zA-Z0-9_.-]{1,80}$/;

async function getGitStatusMap(dir) {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', dir, 'status', '--porcelain', '-uall'],
      { timeout: 2000, maxBuffer: 512 * 1024 }
    );
    const map = new Map();
    for (const line of stdout.split('\n')) {
      if (line.length < 4) continue;
      const code = line.slice(0, 2).trim() || '?';
      let rel = line.slice(3).trim();
      if (rel.includes(' -> ')) {
        rel = rel.split(' -> ').pop().trim();
      }
      if (rel.startsWith('"') && rel.endsWith('"')) {
        rel = rel.slice(1, -1);
      }
      const abs = resolve(dir, rel);
      map.set(abs, { relPath: rel, gitStatus: code });
    }
    return { isGitRepo: true, map };
  } catch {
    return { isGitRepo: false, map: new Map() };
  }
}

export async function listFiles({ dir, mode = 'all', showHidden = false } = {}) {
  const check = resolveValidDir(dir || homedir());
  if (!check.ok) {
    return { ok: false, error: check.error, dir: check.path, entries: [] };
  }
  const targetDir = check.path;
  const parentDir = dirname(targetDir) !== targetDir ? dirname(targetDir) : null;
  const { isGitRepo, map: gitMap } = await getGitStatusMap(targetDir);

  if (mode === 'git') {
    const entries = [];
    for (const [absPath, info] of gitMap.entries()) {
      let size = 0;
      let mtimeMs = 0;
      let exists = false;
      let isDir = false;
      try {
        const st = statSync(absPath);
        exists = true;
        isDir = st.isDirectory();
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch {
        // Deleted file
      }
      entries.push({
        name: basename(absPath),
        relPath: info.relPath,
        path: absPath,
        isDir,
        size,
        mtimeMs,
        gitStatus: info.gitStatus,
        exists,
      });
    }
    entries.sort((a, b) => a.relPath.localeCompare(b.relPath));
    return {
      ok: true,
      dir: targetDir,
      parentDir,
      isGitRepo,
      gitChangedCount: gitMap.size,
      entries: entries.slice(0, 200),
    };
  }

  if (mode === 'recent') {
    const collected = [];
    const scan = (currentDir, relPrefix, depth) => {
      if (depth > 2 || collected.length > 500) return;
      let dirents;
      try {
        dirents = readdirSync(currentDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const d of dirents) {
        if (d.name === '.DS_Store') continue;
        if (!showHidden && d.name.startsWith('.')) continue;
        const abs = join(currentDir, d.name);
        const rel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
        if (d.isDirectory()) {
          if (!SKIP_DIRS.has(d.name)) scan(abs, rel, depth + 1);
        } else if (d.isFile()) {
          try {
            const st = statSync(abs);
            collected.push({
              name: d.name,
              relPath: rel,
              path: abs,
              isDir: false,
              size: st.size,
              mtimeMs: st.mtimeMs,
              gitStatus: gitMap.get(abs)?.gitStatus || null,
            });
          } catch {
            // Skip unreadable
          }
        }
      }
    };
    scan(targetDir, '', 0);
    collected.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return {
      ok: true,
      dir: targetDir,
      parentDir,
      isGitRepo,
      gitChangedCount: gitMap.size,
      entries: collected.slice(0, 50),
    };
  }

  // Default mode === 'all'
  let dirents;
  try {
    dirents = readdirSync(targetDir, { withFileTypes: true });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Cannot read directory',
      dir: targetDir,
      entries: [],
    };
  }

  const entries = [];
  for (const d of dirents) {
    if (d.name === '.DS_Store') continue;
    if (!showHidden && d.name.startsWith('.')) continue;
    const abs = join(targetDir, d.name);
    let isDir = d.isDirectory();
    let size = 0;
    let mtimeMs = 0;
    try {
      const st = statSync(abs);
      isDir = st.isDirectory();
      size = st.size;
      mtimeMs = st.mtimeMs;
    } catch {
      // Broken symlink or unreadable
    }
    entries.push({
      name: d.name,
      relPath: d.name,
      path: abs,
      isDir,
      size,
      mtimeMs,
      gitStatus: gitMap.get(abs)?.gitStatus || null,
    });
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    ok: true,
    dir: targetDir,
    parentDir,
    isGitRepo,
    gitChangedCount: gitMap.size,
    entries: entries.slice(0, 200),
  };
}

export function readFilePreview({ filePath } = {}) {
  const expanded = expandHome(filePath);
  if (!expanded) {
    return { ok: false, error: 'Missing filePath' };
  }
  let st;
  try {
    st = statSync(expanded);
  } catch {
    return { ok: false, error: 'File does not exist', path: expanded };
  }
  if (!st.isFile()) {
    return { ok: false, error: 'Not a regular file', path: expanded };
  }

  const toRead = Math.min(st.size, PREVIEW_MAX_BYTES);
  const buf = Buffer.allocUnsafe(toRead);
  let bytesRead = 0;
  const fd = openSync(expanded, 'r');
  try {
    bytesRead = readSync(fd, buf, 0, toRead, 0);
  } finally {
    closeSync(fd);
  }

  const slice = buf.subarray(0, bytesRead);
  const probeLen = Math.min(bytesRead, 4096);
  let isBinary = false;
  for (let i = 0; i < probeLen; i++) {
    if (slice[i] === 0) {
      isBinary = true;
      break;
    }
  }

  const content = isBinary ? '' : slice.toString('utf8');
  return {
    ok: true,
    path: expanded,
    name: basename(expanded),
    ext: extname(expanded).toLowerCase(),
    size: st.size,
    truncated: st.size > PREVIEW_MAX_BYTES,
    isBinary,
    content,
    lineCount: isBinary ? 0 : content.split('\n').length,
  };
}

function readHeadUtf8(filePath, maxBytes) {
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const n = readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function readTailUtf8(filePath, maxBytes) {
  const st = statSync(filePath);
  const start = Math.max(0, st.size - maxBytes);
  const len = st.size - start;
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(len);
    const n = readSync(fd, buf, 0, len, start);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    for (const part of content) {
      if (part && typeof part === 'object') {
        const txt = part.text || part.content;
        if (typeof txt === 'string' && txt.trim()) return txt.trim();
      }
    }
  }
  return '';
}

function parseSessionSummary(filePath, fallbackId, mtimeMs, sizeBytes) {
  let head = '';
  try {
    head = readHeadUtf8(filePath, SESSION_HEAD_BYTES);
  } catch {
    return null;
  }

  let sessionId = fallbackId;
  let cwd = '';
  let aiTitle = '';
  let firstUserText = '';

  for (const rawLine of head.split('\n')) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!sessionId && typeof obj.sessionId === 'string') sessionId = obj.sessionId;
    if (!cwd && typeof obj.cwd === 'string') cwd = obj.cwd;
    if (obj.type === 'ai-title' && typeof obj.aiTitle === 'string' && obj.aiTitle.trim()) {
      aiTitle = obj.aiTitle.trim();
    } else if (!firstUserText && obj.type === 'message' && obj.role === 'user') {
      const txt = extractTextFromContent(obj.content);
      if (txt) firstUserText = txt;
    }
    if (aiTitle && cwd && firstUserText) break;
  }

  const title = aiTitle || firstUserText.replace(/\s+/g, ' ').slice(0, 72);
  if (!title) return null;

  return {
    sessionId,
    title,
    cwd: cwd || homedir(),
    updatedAtMs: mtimeMs,
    sizeBytes,
  };
}

export function readRecentPrompts() {
  const histPath = join(homedir(), '.codebuddy', 'history.jsonl');
  if (!existsSync(histPath)) return [];
  try {
    const raw = readTailUtf8(histPath, HISTORY_TAIL_BYTES);
    const lines = raw.split('\n').reverse();
    const seen = new Set();
    const out = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('{')) continue;
      let obj;
      try {
        obj = JSON.parse(trimmed);
      } catch {
        continue;
      }
      const text = typeof obj.display === 'string' ? obj.display.trim() : '';
      if (!text || seen.has(text)) continue;
      seen.add(text);
      out.push({
        text,
        project: typeof obj.project === 'string' ? obj.project : '',
        timestamp: typeof obj.timestamp === 'number' ? obj.timestamp : 0,
      });
      if (out.length >= 8) break;
    }
    return out;
  } catch {
    return [];
  }
}

let sessionsCache = { at: 0, data: null };

export async function listCodeBuddySessions({ codebuddyBin = 'codebuddy', query = '' } = {}) {
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const now = Date.now();
  if (!q && sessionsCache.data && now - sessionsCache.at < 5000) {
    return sessionsCache.data;
  }
  let live = [];
  try {
    const { stdout } = await execFileAsync(codebuddyBin, ['ps', '--json'], {
      timeout: 3000,
      maxBuffer: 512 * 1024,
    });
    const parsed = JSON.parse(stdout || '[]');
    if (Array.isArray(parsed)) {
      live = parsed.map((p) => ({
        pid: p.pid ?? null,
        name: p.name || null,
        sessionId: p.sessionId || null,
        cwd: p.cwd || homedir(),
        kind: p.kind || 'interactive',
        startedAt: p.startedAt || 0,
      }));
    }
  } catch {
    live = [];
  }

  const projectsDir = join(homedir(), '.codebuddy', 'projects');
  const candidates = [];
  if (existsSync(projectsDir)) {
    try {
      const projFolders = readdirSync(projectsDir, { withFileTypes: true });
      for (const pf of projFolders) {
        if (!pf.isDirectory()) continue;
        const projPath = join(projectsDir, pf.name);
        let files;
        try {
          files = readdirSync(projPath, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const f of files) {
          if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
          const abs = join(projPath, f.name);
          try {
            const st = statSync(abs);
            if (st.size < 100) continue;
            candidates.push({
              path: abs,
              id: f.name.slice(0, -'.jsonl'.length),
              mtimeMs: st.mtimeMs,
              size: st.size,
            });
          } catch {
            // Skip
          }
        }
      }
    } catch {
      // Ignore
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const history = [];
  for (const item of candidates.slice(0, 120)) {
    const summary = parseSessionSummary(item.path, item.id, item.mtimeMs, item.size);
    if (!summary) continue;
    if (q) {
      const hay = `${summary.title} ${summary.cwd} ${summary.sessionId}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    history.push(summary);
    if (history.length >= 40) break;
  }

  const result = {
    live,
    history,
    recentPrompts: readRecentPrompts(),
  };
  if (!q) {
    sessionsCache = { at: Date.now(), data: result };
  }
  return result;
}

export async function getCodeBuddyBgLogs({ codebuddyBin = 'codebuddy', target } = {}) {
  const safeTarget = typeof target === 'string' ? target.trim() : '';
  if (!TARGET_RE.test(safeTarget)) {
    return { ok: false, error: 'Invalid target identifier' };
  }
  try {
    const { stdout, stderr } = await execFileAsync(codebuddyBin, ['logs', safeTarget], {
      timeout: 3000,
      maxBuffer: 512 * 1024,
    });
    const text = (stdout || stderr || '').slice(-32 * 1024);
    return { ok: true, target: safeTarget, content: text };
  } catch (err) {
    return {
      ok: false,
      target: safeTarget,
      error: err instanceof Error ? err.message : 'Failed to read logs',
    };
  }
}

export async function stopCodeBuddyBg({ codebuddyBin = 'codebuddy', target } = {}) {
  const safeTarget = typeof target === 'string' ? target.trim() : '';
  if (!TARGET_RE.test(safeTarget)) {
    return { ok: false, error: 'Invalid target identifier' };
  }
  try {
    await execFileAsync(codebuddyBin, ['stop', safeTarget], { timeout: 4000 });
    return { ok: true, target: safeTarget };
  } catch (err) {
    return {
      ok: false,
      target: safeTarget,
      error: err instanceof Error ? err.message : 'Failed to stop job',
    };
  }
}

async function detectRunningCodeBuddyDescendant(rootPid) {
  if (typeof rootPid !== 'number' || rootPid <= 0) return false;
  try {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,ppid=,args='], {
      timeout: 1000,
      maxBuffer: 512 * 1024,
    });
    const childrenByPpid = new Map();
    const argsByPid = new Map();
    for (const line of stdout.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const pid = Number(m[1]);
      const ppid = Number(m[2]);
      const args = m[3];
      argsByPid.set(pid, args);
      if (!childrenByPpid.has(ppid)) childrenByPpid.set(ppid, []);
      childrenByPpid.get(ppid).push(pid);
    }

    const queue = [rootPid];
    const visited = new Set([rootPid]);
    while (queue.length > 0) {
      const cur = queue.shift();
      const cmdLine = argsByPid.get(cur) || '';
      if (cur !== rootPid && /\b(codebuddy|cbc)\b/i.test(cmdLine)) {
        return true;
      }
      const kids = childrenByPpid.get(cur) || [];
      for (const kid of kids) {
        if (!visited.has(kid)) {
          visited.add(kid);
          queue.push(kid);
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}

let skillsCache = { at: 0, items: [] };

async function detectProcessCwd(pid) {
  if (typeof pid !== 'number' || pid <= 0) return null;
  try {
    const { stdout } = await execFileAsync('lsof', ['-a', '-d', 'cwd', '-p', String(pid), '-Fn'], {
      timeout: 1000,
      maxBuffer: 64 * 1024,
    });
    for (const line of stdout.split('\n')) {
      if (line.startsWith('n')) {
        const candidate = line.slice(1).trim();
        const check = resolveValidDir(candidate);
        if (check.ok) return check.path;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function listInstalledCodeBuddySkills() {
  const now = Date.now();
  if (now - skillsCache.at < 15_000 && skillsCache.items.length > 0) {
    return skillsCache.items;
  }
  const skillsRoot = join(homedir(), '.codebuddy', 'skills');
  const items = [];
  if (existsSync(skillsRoot)) {
    try {
      const dirs = readdirSync(skillsRoot, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory() && !d.isSymbolicLink()) continue;
        const skillMd = join(skillsRoot, d.name, 'SKILL.md');
        if (!existsSync(skillMd)) continue;
        let name = d.name;
        let label = 'CodeBuddy skill';
        try {
          const head = readHeadUtf8(skillMd, 1024);
          const fmMatch = /^---\s*\n([\s\S]*?)\n---/.exec(head);
          if (fmMatch) {
            const fm = fmMatch[1];
            const nameMatch = /^name:\s*(.+)$/m.exec(fm);
            if (nameMatch) {
              name = nameMatch[1].trim().replace(/^["']|["']$/g, '');
            }
            const descMatch = /^description:\s*(.+)$/m.exec(fm);
            if (descMatch) {
              const rawDesc = descMatch[1].trim().replace(/^["']|["']$/g, '');
              const firstSentence = rawDesc.split(/[.。]/)[0].trim();
              if (firstSentence) label = firstSentence.slice(0, 72);
            }
          }
        } catch {
          // Fall back to folder name
        }
        items.push({
          cmd: `/${name} `,
          name,
          label,
          group: 'Skill',
        });
      }
    } catch {
      // Ignore unreadable skills folder
    }
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  skillsCache = { at: now, items };
  return items;
}

export async function getCommandSuggestions({
  cwd,
  sessionKind = 'zsh',
  sessionPid = null,
  sessionStatus = 'running',
  modeOverride = 'auto',
} = {}) {
  let detectedMode = 'shell';
  let liveCwd = null;

  if (sessionStatus === 'running' && typeof sessionPid === 'number' && sessionPid > 0) {
    const [hasCb, procCwd] = await Promise.all([
      sessionKind === 'codebuddy' ? Promise.resolve(true) : detectRunningCodeBuddyDescendant(sessionPid),
      detectProcessCwd(sessionPid),
    ]);
    if (hasCb) detectedMode = 'codebuddy';
    if (procCwd) liveCwd = procCwd;
  } else if (sessionKind === 'codebuddy' && sessionStatus === 'running') {
    detectedMode = 'codebuddy';
  }

  const activeMode =
    modeOverride === 'shell' || modeOverride === 'codebuddy' ? modeOverride : detectedMode;

  const dirCheck = resolveValidDir(liveCwd || cwd || homedir());
  const targetDir = dirCheck.ok ? dirCheck.path : homedir();
  const { isGitRepo, map: gitMap } = await getGitStatusMap(targetDir);
  const gitChangedCount = gitMap.size;

  const commands = [];
  const skills = activeMode === 'codebuddy' ? listInstalledCodeBuddySkills() : [];

  if (activeMode === 'codebuddy') {
    commands.push(
      { cmd: '/model', label: 'Switch active model', group: 'Slash' },
      { cmd: '/compact', label: 'Compact conversation context', group: 'Slash' },
      { cmd: '/clear', label: 'Clear conversation', group: 'Slash' },
      { cmd: '/permissions', label: 'View or change permissions', group: 'Slash' },
      { cmd: '/status', label: 'Session & model status', group: 'Slash' },
      { cmd: '/cost', label: 'Token & cost summary', group: 'Slash' },
      { cmd: '/plugin', label: 'Manage plugins', group: 'Slash' },
      { cmd: '/mcp', label: 'Check MCP servers', group: 'Slash' },
      { cmd: '/help', label: 'Show all slash commands', group: 'Slash' },
      { cmd: '/exit', label: 'Exit CodeBuddy', group: 'Slash' }
    );

    if (isGitRepo && gitChangedCount > 0) {
      commands.push({
        cmd: 'Review the current git changes and flag any issues.',
        label: 'Review changes',
        group: 'Prompt',
        badge: `${gitChangedCount} files`,
      });
    }
    commands.push(
      {
        cmd: 'Propose a step-by-step plan before editing any files.',
        label: 'Plan first',
        group: 'Prompt',
      },
      {
        cmd: 'Summarize this project structure and key files.',
        label: 'Inspect project',
        group: 'Prompt',
      }
    );
  } else {
    commands.push(
      { cmd: 'codebuddy', label: 'Start interactive CodeBuddy', group: 'CodeBuddy' },
      { cmd: 'codebuddy -c', label: 'Continue last session', group: 'CodeBuddy' },
      { cmd: 'codebuddy --permission-mode plan', label: 'Start in Plan mode', group: 'CodeBuddy' },
      { cmd: 'codebuddy ps', label: 'List active CodeBuddy sessions', group: 'CodeBuddy' }
    );

    if (isGitRepo) {
      commands.push(
        {
          cmd: 'git status',
          label: 'Check modified files',
          group: 'Git',
          ...(gitChangedCount > 0 ? { badge: `${gitChangedCount} changed` } : {}),
        },
        { cmd: 'git diff --stat', label: 'Summary of changes', group: 'Git' },
        { cmd: 'git log -n 10 --oneline', label: 'Recent commits', group: 'Git' }
      );
    }

    const pkgPath = join(targetDir, 'package.json');
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
        const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts) : [];
        const preferred = ['dev', 'build', 'test', 'verify', 'lint'];
        let added = 0;
        for (const s of preferred) {
          if (scripts.includes(s)) {
            commands.push({ cmd: `npm run ${s}`, label: `Run ${s} script`, group: 'Project' });
            added++;
            if (added >= 2) break;
          }
        }
      } catch {
        // Ignore malformed package.json
      }
    }

    commands.push(
      { cmd: 'ls -la', label: 'List files with details', group: 'Shell' },
      { cmd: 'pwd', label: 'Print working directory', group: 'Shell' },
      { cmd: 'open .', label: 'Open folder in Finder', group: 'Shell' },
      { cmd: 'clear', label: 'Clear terminal', group: 'Shell' },
      { cmd: 'codebuddy doctor', label: 'Check CodeBuddy health', group: 'CodeBuddy' }
    );
  }

  return {
    detectedMode,
    activeMode,
    liveCwd: targetDir,
    isGitRepo,
    gitChangedCount,
    commands,
    skills,
  };
}

export async function readFileDiff({ dir, filePath } = {}) {
  const dirCheck = resolveValidDir(dir || homedir());
  if (!dirCheck.ok) {
    return { ok: false, error: dirCheck.error };
  }
  const targetDir = dirCheck.path;
  const resolvedFile = expandHome(filePath);
  if (!resolvedFile) {
    return { ok: false, error: 'Missing filePath' };
  }
  try {
    let { stdout } = await execFileAsync(
      'git',
      ['-C', targetDir, 'diff', '--no-color', '--', resolvedFile],
      { timeout: 2500, maxBuffer: 256 * 1024 }
    );
    if (!stdout.trim()) {
      const staged = await execFileAsync(
        'git',
        ['-C', targetDir, 'diff', '--cached', '--no-color', '--', resolvedFile],
        { timeout: 2500, maxBuffer: 256 * 1024 }
      );
      stdout = staged.stdout || '';
    }
    const truncated = Buffer.byteLength(stdout, 'utf8') > PREVIEW_MAX_BYTES;
    const diff = truncated ? stdout.slice(0, PREVIEW_MAX_BYTES) : stdout;
    return {
      ok: true,
      path: resolvedFile,
      diff,
      truncated,
      empty: !diff.trim(),
    };
  } catch (err) {
    return {
      ok: false,
      path: resolvedFile,
      error: err instanceof Error ? err.message : 'Failed to compute git diff',
    };
  }
}

export async function revealInFinder({ targetPath } = {}) {
  const resolved = expandHome(targetPath);
  if (!resolved) return { ok: false, error: 'Missing targetPath' };
  try {
    statSync(resolved);
  } catch {
    return { ok: false, error: 'Path does not exist', path: resolved };
  }
  try {
    await execFileAsync('open', ['-R', resolved], { timeout: 2000 });
    return { ok: true, path: resolved };
  } catch (err) {
    return {
      ok: false,
      path: resolved,
      error: err instanceof Error ? err.message : 'Failed to open Finder',
    };
  }
}
