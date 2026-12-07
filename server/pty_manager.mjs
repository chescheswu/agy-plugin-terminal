import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HELPER_PATH = join(__dirname, 'pty_helper.py');
const RING_BUFFER_MAX_BYTES = 256 * 1024;
const MAX_RECENT_DIRS = 10;

export const CODEBUDDY_PRESETS = [
  { id: 'default', label: 'CodeBuddy', commandLabel: 'codebuddy', args: [] },
  { id: 'continue', label: 'Continue Last (-c)', commandLabel: 'codebuddy -c', args: ['-c'] },
  {
    id: 'plan',
    label: 'Plan Mode',
    commandLabel: 'codebuddy --permission-mode plan',
    args: ['--permission-mode', 'plan'],
  },
  {
    id: 'acceptEdits',
    label: 'Accept Edits',
    commandLabel: 'codebuddy --permission-mode acceptEdits',
    args: ['--permission-mode', 'acceptEdits'],
  },
];

const PRESET_MAP = new Map(CODEBUDDY_PRESETS.map((p) => [p.id, p]));

function resolvePythonBin() {
  if (existsSync('/usr/bin/python3')) return '/usr/bin/python3';
  return 'python3';
}

function resolveCodeBuddyBin() {
  const candidates = [
    join(homedir(), '.npm-global', 'bin', 'codebuddy'),
    '/opt/homebrew/bin/codebuddy',
    '/usr/local/bin/codebuddy',
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return 'codebuddy';
}

export function expandHome(inputPath) {
  const raw = typeof inputPath === 'string' ? inputPath.trim() : '';
  if (!raw || raw === '~') return homedir();
  if (raw.startsWith('~/')) return join(homedir(), raw.slice(2));
  return resolve(raw);
}

export function resolveValidDir(inputPath) {
  const expanded = expandHome(inputPath);
  try {
    const st = statSync(expanded);
    if (!st.isDirectory()) return { ok: false, path: expanded, error: 'Not a directory' };
    return { ok: true, path: expanded };
  } catch {
    return { ok: false, path: expanded, error: 'Directory does not exist' };
  }
}

export function getPresetDirectories() {
  const home = homedir();
  const candidates = [
    { label: '~', path: home },
    { label: 'Documents', path: join(home, 'Documents') },
    { label: 'Desktop', path: join(home, 'Desktop') },
    { label: 'Downloads', path: join(home, 'Downloads') },
  ];
  return candidates.filter((d, idx) => idx === 0 || resolveValidDir(d.path).ok);
}

const VALID_RIGHT_TABS = new Set(['prompt', 'files', 'sessions', 'notes']);
const RESUME_ID_RE = /^[a-zA-Z0-9_-]{6,80}$/;

function clampSplitRatio(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0.66;
  return Math.max(0.45, Math.min(0.80, num));
}

function clampFontSize(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 13.5;
  return Math.max(11, Math.min(20, Math.round(num * 2) / 2));
}

function sanitizeSnippets(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 48) : '';
    const title = typeof item.title === 'string' ? item.title.trim().slice(0, 80) : '';
    const content = typeof item.content === 'string' ? item.content.slice(0, 20000) : '';
    if (!id || !title || !content) continue;
    out.push({
      id,
      title,
      content,
      updatedAtMs: typeof item.updatedAtMs === 'number' ? item.updatedAtMs : Date.now(),
    });
  }
  return out;
}

function defaultTitle(kind, preset, cwd, resumeSessionId = null) {
  const dirLabel = cwd === homedir() ? '~' : basename(cwd) || cwd;
  if (kind === 'codebuddy') {
    if (resumeSessionId) return `Resume · ${dirLabel}`;
    const p = PRESET_MAP.get(preset);
    if (p && p.id !== 'default') return `${p.label} · ${dirLabel}`;
    return `CodeBuddy · ${dirLabel}`;
  }
  return `zsh · ${dirLabel}`;
}

export class PtyManager {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.statePath = join(dataDir, 'state.json');
    this.sessions = new Map();
    this.nextId = 1;
    this.listeners = new Set();
    this.pythonBin = resolvePythonBin();
    this.codebuddyBin = resolveCodeBuddyBin();
    this.prefs = this._loadPrefs();
    this._livenessTimer = setInterval(() => {
      for (const s of this.sessions.values()) {
        this._reconcileSessionStatus(s);
      }
    }, 10000);
    this._livenessTimer.unref?.();
  }

  _loadPrefs() {
    const home = homedir();
    const fallback = {
      lastCwd: home,
      recentDirs: [home],
      themeMode: 'auto',
      activeSessionId: null,
      splitRatio: 0.66,
      rightCollapsed: false,
      rightTab: 'prompt',
      snippets: [],
      notes: '',
      termFontSize: 13.5,
    };
    try {
      if (!existsSync(this.statePath)) return fallback;
      const parsed = JSON.parse(readFileSync(this.statePath, 'utf-8'));
      const validLast = resolveValidDir(parsed.lastCwd);
      const lastCwd = validLast.ok ? validLast.path : home;
      const recent = Array.isArray(parsed.recentDirs)
        ? parsed.recentDirs.filter((p) => typeof p === 'string' && resolveValidDir(p).ok)
        : [home];
      if (!recent.includes(lastCwd)) recent.unshift(lastCwd);
      const themeMode =
        parsed.themeMode === 'dark' || parsed.themeMode === 'light' || parsed.themeMode === 'auto'
          ? parsed.themeMode
          : 'auto';
      const rightTab = VALID_RIGHT_TABS.has(parsed.rightTab) ? parsed.rightTab : 'prompt';
      return {
        lastCwd,
        recentDirs: recent.slice(0, MAX_RECENT_DIRS),
        themeMode,
        activeSessionId:
          typeof parsed.activeSessionId === 'string' ? parsed.activeSessionId : null,
        splitRatio: clampSplitRatio(parsed.splitRatio),
        rightCollapsed: Boolean(parsed.rightCollapsed),
        rightTab,
        snippets: sanitizeSnippets(parsed.snippets),
        notes: typeof parsed.notes === 'string' ? parsed.notes.slice(0, 100000) : '',
        termFontSize: clampFontSize(parsed.termFontSize),
      };
    } catch {
      return fallback;
    }
  }

  _savePrefs() {
    try {
      mkdirSync(this.dataDir, { recursive: true });
      const tmp = `${this.statePath}.tmp.${process.pid}`;
      writeFileSync(tmp, JSON.stringify(this.prefs, null, 2), 'utf-8');
      renameSync(tmp, this.statePath);
    } catch {
      // Non-fatal if persistence dir is temporarily unwritable
    }
  }

  _recordRecentDir(dirPath) {
    const deduped = [dirPath, ...this.prefs.recentDirs.filter((d) => d !== dirPath)];
    this.prefs.recentDirs = deduped.slice(0, MAX_RECENT_DIRS);
    this.prefs.lastCwd = dirPath;
    this._savePrefs();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit(event) {
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        // Isolate listener failures
      }
    }
  }

  getPrefsPayload() {
    return {
      lastCwd: this.prefs.lastCwd,
      recentDirs: this.prefs.recentDirs,
      presetDirs: getPresetDirectories(),
      themeMode: this.prefs.themeMode,
      activeSessionId: this.prefs.activeSessionId,
      splitRatio: this.prefs.splitRatio,
      rightCollapsed: this.prefs.rightCollapsed,
      rightTab: this.prefs.rightTab,
      snippets: this.prefs.snippets,
      notes: this.prefs.notes,
      termFontSize: this.prefs.termFontSize,
    };
  }

  setPrefs({
    themeMode,
    activeSessionId,
    cwd,
    validatePath,
    splitRatio,
    rightCollapsed,
    rightTab,
    snippets,
    notes,
    termFontSize,
  } = {}) {
    if (typeof validatePath === 'string') {
      const check = resolveValidDir(validatePath);
      if (!check.ok) {
        return { ok: false, error: check.error, path: check.path, prefs: this.getPrefsPayload() };
      }
      this._recordRecentDir(check.path);
      return { ok: true, path: check.path, prefs: this.getPrefsPayload() };
    }
    let changed = false;
    if (themeMode === 'auto' || themeMode === 'dark' || themeMode === 'light') {
      this.prefs.themeMode = themeMode;
      changed = true;
    }
    if (activeSessionId === null || (typeof activeSessionId === 'string' && this.sessions.has(activeSessionId))) {
      this.prefs.activeSessionId = activeSessionId;
      changed = true;
    }
    if (typeof splitRatio === 'number' && Number.isFinite(splitRatio)) {
      this.prefs.splitRatio = clampSplitRatio(splitRatio);
      changed = true;
    }
    if (typeof rightCollapsed === 'boolean') {
      this.prefs.rightCollapsed = rightCollapsed;
      changed = true;
    }
    if (typeof rightTab === 'string' && VALID_RIGHT_TABS.has(rightTab)) {
      this.prefs.rightTab = rightTab;
      changed = true;
    }
    if (Array.isArray(snippets)) {
      this.prefs.snippets = sanitizeSnippets(snippets);
      changed = true;
    }
    if (typeof notes === 'string') {
      this.prefs.notes = notes.slice(0, 100000);
      changed = true;
    }
    if (typeof termFontSize === 'number' && Number.isFinite(termFontSize)) {
      this.prefs.termFontSize = clampFontSize(termFontSize);
      changed = true;
    }
    if (typeof cwd === 'string') {
      const check = resolveValidDir(cwd);
      if (!check.ok) {
        return { ok: false, error: check.error, path: check.path, prefs: this.getPrefsPayload() };
      }
      this._recordRecentDir(check.path);
      changed = false; // _recordRecentDir already saves
    }
    if (changed) this._savePrefs();
    return { ok: true, prefs: this.getPrefsPayload() };
  }

  _serializeSession(s) {
    return {
      id: s.id,
      kind: s.kind,
      preset: s.preset,
      title: s.title,
      cwd: s.cwd,
      cols: s.cols,
      rows: s.rows,
      status: s.status,
      pid: s.pid,
      exitCode: s.exitCode,
      exitSignal: s.exitSignal,
      createdAtMs: s.createdAtMs,
      seq: s.seqEnd,
    };
  }

  _isPidAlive(pid) {
    if (typeof pid !== 'number' || pid <= 0) return true;
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      if (err && err.code === 'EPERM') return true;
      return false;
    }
  }

  _markSessionExited(session, code = 0, signal = 0) {
    if (!session || session.status !== 'running') return false;
    session.status = 'exited';
    session.exitCode = typeof code === 'number' ? code : 0;
    session.exitSignal = typeof signal === 'number' ? signal : 0;
    this._wakeWaiters(session);
    this._emit({
      type: 'exit',
      sessionId: session.id,
      code: session.exitCode,
      signal: session.exitSignal,
    });
    this._emit({ type: 'sessions', sessions: this.listSessions(false) });
    return true;
  }

  _reconcileSessionStatus(session) {
    if (!session || session.status !== 'running') return;
    const proc = session.proc;
    if (!proc) {
      this._markSessionExited(session, 0, 0);
      return;
    }
    if (proc.exitCode !== null || proc.signalCode !== null) {
      this._markSessionExited(session, proc.exitCode ?? 0, 0);
      return;
    }
    if (proc.killed || !proc.stdin?.writable || proc.stdin?.destroyed) {
      this._markSessionExited(session, 0, 0);
      return;
    }
    if (typeof proc.pid === 'number' && !this._isPidAlive(proc.pid)) {
      this._markSessionExited(session, 0, 0);
      return;
    }
    if (typeof session.pid === 'number' && !this._isPidAlive(session.pid)) {
      this._markSessionExited(session, 0, 0);
    }
  }

  listSessions(reconcile = true) {
    if (reconcile) {
      for (const s of this.sessions.values()) {
        this._reconcileSessionStatus(s);
      }
    }
    return Array.from(this.sessions.values()).map((s) => this._serializeSession(s));
  }

  updateSessionCwd(sessionId, nextCwd) {
    const session = this.sessions.get(sessionId);
    if (!session || typeof nextCwd !== 'string') return false;
    const check = resolveValidDir(nextCwd);
    if (!check.ok || check.path === session.cwd) return false;
    session.cwd = check.path;
    return true;
  }

  _resolveArgv(kind, preset, resumeSessionId = null) {
    if (kind === 'codebuddy') {
      if (resumeSessionId && RESUME_ID_RE.test(resumeSessionId)) {
        return [this.codebuddyBin, '-r', resumeSessionId];
      }
      const p = PRESET_MAP.get(preset) || PRESET_MAP.get('default');
      return [this.codebuddyBin, ...p.args];
    }
    return ['/bin/zsh', '-l'];
  }

  createSession({
    kind = 'zsh',
    preset = 'default',
    cwd,
    cols = 100,
    rows = 30,
    title,
    resumeSessionId = null,
  } = {}) {
    const safeKind = kind === 'codebuddy' ? 'codebuddy' : 'zsh';
    const safePreset = PRESET_MAP.has(preset) ? preset : 'default';
    const safeResumeId =
      safeKind === 'codebuddy' &&
      typeof resumeSessionId === 'string' &&
      RESUME_ID_RE.test(resumeSessionId.trim())
        ? resumeSessionId.trim()
        : null;
    const dirCheck = resolveValidDir(cwd || this.prefs.lastCwd);
    const resolvedCwd = dirCheck.ok ? dirCheck.path : homedir();
    this._recordRecentDir(resolvedCwd);

    const id = `s${this.nextId++}`;
    const sessionTitle =
      typeof title === 'string' && title.trim()
        ? title.trim().slice(0, 64)
        : defaultTitle(safeKind, safePreset, resolvedCwd, safeResumeId);

    const session = {
      id,
      kind: safeKind,
      preset: safePreset,
      resumeSessionId: safeResumeId,
      title: sessionTitle,
      cwd: resolvedCwd,
      cols: Math.max(10, Math.min(500, Number(cols) || 100)),
      rows: Math.max(4, Math.min(200, Number(rows) || 30)),
      status: 'running',
      pid: null,
      exitCode: null,
      exitSignal: null,
      createdAtMs: Date.now(),
      chunks: [],
      bufferBytes: 0,
      seqStart: 0,
      seqEnd: 0,
      proc: null,
      stdoutBuf: '',
      waiters: new Set(),
      customArgv: null,
    };

    this.sessions.set(id, session);
    this.prefs.activeSessionId = id;
    this._savePrefs();
    this._spawnHelper(session);
    this._emit({ type: 'sessions', sessions: this.listSessions() });
    return this._serializeSession(session);
  }

  _spawnHelper(session) {
    const argv =
      session.customArgv ||
      this._resolveArgv(session.kind, session.preset, session.resumeSessionId);
    const cfg = JSON.stringify({
      argv,
      cwd: session.cwd,
      cols: session.cols,
      rows: session.rows,
      env: {},
    });

    const proc = spawn(this.pythonBin, [HELPER_PATH, cfg], {
      cwd: session.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    session.proc = proc;
    session.status = 'running';
    session.exitCode = null;
    session.exitSignal = null;
    session.stdoutBuf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      session.stdoutBuf += chunk;
      let idx;
      while ((idx = session.stdoutBuf.indexOf('\n')) !== -1) {
        const line = session.stdoutBuf.slice(0, idx).trim();
        session.stdoutBuf = session.stdoutBuf.slice(idx + 1);
        if (!line) continue;
        this._handleHelperLine(session, line);
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (errText) => {
      if (!errText) return;
      const buf = Buffer.from(errText, 'utf8');
      this._appendOutput(session, buf);
    });

    proc.on('close', (code) => {
      if (session.proc !== proc) return;
      this._markSessionExited(session, typeof code === 'number' ? code : 0, 0);
    });
  }

  _handleHelperLine(session, line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.t === 's') {
      session.pid = typeof msg.pid === 'number' ? msg.pid : null;
      this._emit({ type: 'sessions', sessions: this.listSessions(false) });
    } else if (msg.t === 'o' && typeof msg.d === 'string') {
      const buf = Buffer.from(msg.d, 'base64');
      if (buf.length > 0) this._appendOutput(session, buf);
    } else if (msg.t === 'x') {
      this._markSessionExited(
        session,
        typeof msg.code === 'number' ? msg.code : 0,
        typeof msg.signal === 'number' ? msg.signal : 0
      );
    }
  }

  _appendOutput(session, buf) {
    const startSeq = session.seqEnd;
    session.seqEnd += buf.length;
    session.chunks.push({ seq: startSeq, buf });
    session.bufferBytes += buf.length;

    while (session.bufferBytes > RING_BUFFER_MAX_BYTES && session.chunks.length > 1) {
      const removed = session.chunks.shift();
      session.bufferBytes -= removed.buf.length;
      session.seqStart = session.chunks[0].seq;
    }

    this._wakeWaiters(session);
    this._emit({
      type: 'output',
      sessionId: session.id,
      seq: session.seqEnd,
      data: buf.toString('base64'),
    });
  }

  _wakeWaiters(session) {
    if (session.waiters.size === 0) return;
    const waiters = Array.from(session.waiters);
    session.waiters.clear();
    for (const wake of waiters) wake();
  }

  _collectSince(session, cursor) {
    const safeCursor = Math.max(session.seqStart, Number(cursor) || 0);
    if (safeCursor >= session.seqEnd) {
      return { data: '', seq: session.seqEnd };
    }
    const parts = [];
    for (const chunk of session.chunks) {
      const chunkEnd = chunk.seq + chunk.buf.length;
      if (chunkEnd <= safeCursor) continue;
      if (chunk.seq >= safeCursor) {
        parts.push(chunk.buf);
      } else {
        parts.push(chunk.buf.subarray(safeCursor - chunk.seq));
      }
    }
    const merged = parts.length === 1 ? parts[0] : Buffer.concat(parts);
    return {
      data: merged.toString('base64'),
      seq: session.seqEnd,
    };
  }

  getReplay(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    this._reconcileSessionStatus(session);
    const { data, seq } = this._collectSince(session, session.seqStart);
    return {
      sessionId,
      seq,
      data,
      status: session.status,
      exitCode: session.exitCode,
      exitSignal: session.exitSignal,
    };
  }

  async poll(sessionId, cursor = 0, waitMs = 250) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    this._reconcileSessionStatus(session);

    const clampedWait = Math.max(0, Math.min(5000, Number(waitMs) || 0));
    if (cursor >= session.seqEnd && session.status === 'running' && clampedWait > 0) {
      await new Promise((resolvePromise) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          session.waiters.delete(finish);
          resolvePromise();
        };
        const timer = setTimeout(finish, clampedWait);
        session.waiters.add(finish);
      });
      this._reconcileSessionStatus(session);
    }

    const collected = this._collectSince(session, cursor);
    return {
      sessionId,
      seq: collected.seq,
      data: collected.data,
      status: session.status,
      exitCode: session.exitCode,
      exitSignal: session.exitSignal,
    };
  }

  write(sessionId, data, encoding = 'base64') {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    this._reconcileSessionStatus(session);
    if (session.status !== 'running' || !session.proc?.stdin?.writable) {
      return { ok: false, status: session.status };
    }
    const b64 =
      encoding === 'base64' ? String(data || '') : Buffer.from(String(data || ''), 'utf8').toString('base64');
    if (!b64) return { ok: true };
    try {
      session.proc.stdin.write(JSON.stringify({ t: 'i', d: b64 }) + '\n');
    } catch {
      this._markSessionExited(session, session.proc?.exitCode ?? 1, 0);
      return { ok: false, status: 'exited' };
    }
    return { ok: true };
  }

  resize(sessionId, cols, rows) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    this._reconcileSessionStatus(session);
    const c = Math.max(10, Math.min(500, Number(cols) || session.cols));
    const r = Math.max(4, Math.min(200, Number(rows) || session.rows));
    session.cols = c;
    session.rows = r;
    if (session.status === 'running' && session.proc?.stdin?.writable) {
      try {
        session.proc.stdin.write(JSON.stringify({ t: 'r', cols: c, rows: r }) + '\n');
      } catch {
        this._markSessionExited(session, session.proc?.exitCode ?? 1, 0);
      }
    }
    return { ok: true, cols: c, rows: r };
  }

  renameSession(sessionId, title) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    const trimmed = typeof title === 'string' ? title.trim().slice(0, 64) : '';
    if (trimmed) {
      session.title = trimmed;
      this._emit({ type: 'sessions', sessions: this.listSessions() });
    }
    return this._serializeSession(session);
  }

  restartSession(sessionId, { cols, rows } = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    if (session.status === 'running') {
      this._terminateProc(session);
    }
    if (cols) session.cols = Math.max(10, Math.min(500, Number(cols)));
    if (rows) session.rows = Math.max(4, Math.min(200, Number(rows)));
    session.chunks = [];
    session.bufferBytes = 0;
    session.seqStart = session.seqEnd;
    this._spawnHelper(session);
    this._emit({ type: 'sessions', sessions: this.listSessions() });
    return this._serializeSession(session);
  }

  _terminateProc(session) {
    const proc = session.proc;
    if (!proc) return;
    try {
      if (proc.stdin?.writable) {
        proc.stdin.write(JSON.stringify({ t: 'k' }) + '\n');
        proc.stdin.end();
      }
    } catch {
      // Ignore write errors during shutdown
    }
    setTimeout(() => {
      try {
        if (!proc.killed) proc.kill('SIGTERM');
      } catch {
        // Ignore
      }
    }, 350).unref?.();
  }

  closeSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return { ok: false, sessions: this.listSessions() };
    this._terminateProc(session);
    this._wakeWaiters(session);
    this.sessions.delete(sessionId);
    if (this.prefs.activeSessionId === sessionId) {
      const remaining = Array.from(this.sessions.keys());
      this.prefs.activeSessionId = remaining.length ? remaining[remaining.length - 1] : null;
      this._savePrefs();
    }
    this._emit({ type: 'sessions', sessions: this.listSessions() });
    return {
      ok: true,
      sessions: this.listSessions(),
      activeSessionId: this.prefs.activeSessionId,
    };
  }

  disposeAll() {
    if (this._livenessTimer) {
      clearInterval(this._livenessTimer);
      this._livenessTimer = null;
    }
    for (const session of this.sessions.values()) {
      this._terminateProc(session);
      this._wakeWaiters(session);
    }
    this.sessions.clear();
  }
}
