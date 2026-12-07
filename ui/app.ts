import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';

type ThemeMode = 'auto' | 'dark' | 'light';
type SessionStatus = 'running' | 'exited';
type RightTab = 'prompt' | 'files' | 'sessions' | 'notes';
type FilesMode = 'all' | 'recent' | 'git';
type CmdModeOverride = 'auto' | 'shell' | 'codebuddy';

interface CmdSuggestionItem {
  cmd: string;
  label: string;
  group: string;
  badge?: string;
  name?: string;
}

interface CmdSuggestionsData {
  detectedMode: 'shell' | 'codebuddy';
  activeMode: 'shell' | 'codebuddy';
  liveCwd?: string;
  isGitRepo: boolean;
  gitChangedCount: number;
  commands: CmdSuggestionItem[];
  skills?: CmdSuggestionItem[];
}

interface SessionInfo {
  id: string;
  kind: 'zsh' | 'codebuddy';
  preset: string;
  title: string;
  cwd: string;
  cols: number;
  rows: number;
  status: SessionStatus;
  pid: number | null;
  exitCode: number | null;
  exitSignal: number | null;
  createdAtMs: number;
  seq: number;
}

interface PresetInfo {
  id: string;
  label: string;
  commandLabel: string;
}

interface SnippetItem {
  id: string;
  title: string;
  content: string;
  updatedAtMs: number;
}

interface PrefsInfo {
  lastCwd: string;
  recentDirs: string[];
  presetDirs: Array<{ label: string; path: string }>;
  themeMode: ThemeMode;
  activeSessionId: string | null;
  splitRatio: number;
  rightCollapsed: boolean;
  rightTab: RightTab;
  snippets: SnippetItem[];
  notes: string;
  termFontSize: number;
}

interface BootstrapPayload {
  sessions: SessionInfo[];
  activeSessionId: string | null;
  prefs: PrefsInfo;
  presets: PresetInfo[];
  ws: {
    url: string;
    token: string;
  };
}

interface TermInstance {
  id: string;
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  container: HTMLDivElement;
  attached: boolean;
  cursor: number;
}

interface FileEntry {
  name: string;
  relPath: string;
  path: string;
  isDir: boolean;
  size: number;
  mtimeMs: number;
  gitStatus: string | null;
  exists?: boolean;
}

interface FilePreviewData {
  ok: boolean;
  path: string;
  name: string;
  ext: string;
  size: number;
  truncated: boolean;
  isBinary: boolean;
  content: string;
  lineCount: number;
  error?: string;
}

interface CbSessionsData {
  live: Array<{
    pid: number | null;
    name: string | null;
    sessionId: string | null;
    cwd: string;
    kind: string;
    startedAt: number;
  }>;
  history: Array<{
    sessionId: string;
    title: string;
    cwd: string;
    updatedAtMs: number;
    sizeBytes: number;
  }>;
  recentPrompts: Array<{
    text: string;
    project: string;
    timestamp: number;
  }>;
}

const LIGHT_ANSI = {
  foreground: '#262522',
  cursor: '#262522',
  cursorAccent: '#FAF9F6',
  selectionBackground: 'rgba(180, 120, 70, 0.22)',
  black: '#2C2A26',
  red: '#B83A2D',
  green: '#2A7243',
  yellow: '#9A6315',
  blue: '#255F9E',
  magenta: '#7C489E',
  cyan: '#1E757A',
  white: '#6F6C65',
  brightBlack: '#5B5852',
  brightRed: '#9F2A1E',
  brightGreen: '#1E5B33',
  brightYellow: '#7D4E0D',
  brightBlue: '#1B4B80',
  brightMagenta: '#663886',
  brightCyan: '#185D61',
  brightWhite: '#8A867E',
};

const DARK_ANSI = {
  foreground: '#E8E6E1',
  cursor: '#E8E6E1',
  cursorAccent: '#1B1A18',
  selectionBackground: 'rgba(218, 175, 130, 0.22)',
  black: '#504E49',
  red: '#E87B6C',
  green: '#6BB87A',
  yellow: '#D9A75A',
  blue: '#7AA8E5',
  magenta: '#C094E2',
  cyan: '#66C2C4',
  white: '#B8B5AD',
  brightBlack: '#75726B',
  brightRed: '#F29C90',
  brightGreen: '#85CA92',
  brightYellow: '#E4BD7B',
  brightBlue: '#97BDF0',
  brightMagenta: '#D1AEEC',
  brightCyan: '#85D2D4',
  brightWhite: '#F4F2ED',
};

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function shortDirLabel(path: string): string {
  if (!path) return '~';
  const parts = path.split('/').filter(Boolean);
  if (parts.length <= 2 && path.startsWith('/Users/')) return '~';
  return parts[parts.length - 1] || path;
}

function shellEscapeSingle(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

function formatRelativeTime(ms: number): string {
  if (!ms) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderSafeMarkdown(raw: string): string {
  const lines = escapeHtml(raw).split('\n');
  const out: string[] = [];
  let inCode = false;
  let inList = false;

  const formatInline = (s: string) =>
    s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

  for (const line of lines) {
    if (line.startsWith('```')) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      if (!inCode) {
        inCode = true;
        out.push('<pre><code>');
      } else {
        inCode = false;
        out.push('</code></pre>');
      }
      continue;
    }
    if (inCode) {
      out.push(`${line}\n`);
      continue;
    }
    if (line.startsWith('### ')) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<h3>${formatInline(line.slice(4))}</h3>`);
    } else if (line.startsWith('## ')) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<h2>${formatInline(line.slice(3))}</h2>`);
    } else if (line.startsWith('# ')) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<h1>${formatInline(line.slice(2))}</h1>`);
    } else if (/^[-*] /.test(line)) {
      if (!inList) {
        inList = true;
        out.push('<ul>');
      }
      out.push(`<li>${formatInline(line.slice(2))}</li>`);
    } else if (!line.trim()) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
    } else {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<p>${formatInline(line)}</p>`);
    }
  }
  if (inList) out.push('</ul>');
  if (inCode) out.push('</code></pre>');
  return out.join('');
}

async function copyText(text: string): Promise<void> {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Fallback below
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } finally {
    ta.remove();
  }
}

const app = new App({ name: 'Terminal', version: '1.0.0' }, {});

const sysDarkMq = window.matchMedia?.('(prefers-color-scheme: dark)');
let hostTheme: 'light' | 'dark' = sysDarkMq?.matches ? 'dark' : 'light';
let hasExplicitHostTheme = false;
let sessions: SessionInfo[] = [];
let activeSessionId: string | null = null;
let prefs: PrefsInfo = {
  lastCwd: '~',
  recentDirs: [],
  presetDirs: [],
  themeMode: 'auto',
  activeSessionId: null,
  splitRatio: 0.66,
  rightCollapsed: false,
  rightTab: 'prompt',
  snippets: [],
  notes: '',
  termFontSize: 13.5,
};
let presets: PresetInfo[] = [];
let wsInfo: { url: string; token: string } | null = null;
let ws: WebSocket | null = null;
let transportMode: 'ws' | 'poll' = 'ws';
let pollLoopToken = 0;
let initialized = false;
let renamingId: string | null = null;
let openPopover: 'cwd' | 'cb' | null = null;
let cwdError = '';
const isMobileViewport = () => window.innerWidth < 768;
let autoCollapsed = window.innerWidth < 900;
let mobileCompanionOpen = false;
let ctrlArmed = false;

// Companion state
let promptDraft = '';
let snippetSearch = '';
let showSnippetSaveBox = false;
let editingSnippetId: string | null = null;
let cmdModeOverride: CmdModeOverride = 'auto';
let cmdSuggestionsData: CmdSuggestionsData | null = null;
let cmdFilterQuery = '';
let commandsExpanded = false;
let skillsExpanded = false;
let snippetsExpanded = false;
let historyExpanded = false;
let lastCmdSignature = '';
let filesDir = '';
let filesMode: FilesMode = 'all';
let filesListData: {
  ok: boolean;
  dir: string;
  parentDir: string | null;
  isGitRepo: boolean;
  gitChangedCount: number;
  entries: FileEntry[];
  error?: string;
} | null = null;
let filePreview: FilePreviewData | null = null;
let previewMode: 'file' | 'diff' = 'file';
let fileDiffData: { ok: boolean; diff: string; empty: boolean; truncated?: boolean; error?: string } | null = null;
let cbQuery = '';
let cbSessionsData: CbSessionsData | null = null;
let recentPromptsData: Array<{ text: string; project: string; timestamp: number }> = [];
let bgLogsView: { target: string; content: string; error?: string } | null = null;
let notesSaveStatus = '';
let notesSaveTimer: number | null = null;

const terms = new Map<string, TermInstance>();

const rootEl = document.getElementById('app') as HTMLDivElement;
rootEl.innerHTML = `
  <div class="app-root">
    <header class="topbar">
      <div class="tab-strip" id="tab-strip" role="tablist"></div>
      <div class="topbar-controls">
        <div class="popover-anchor">
          <button class="btn btn-cwd" id="btn-cwd" title="Working directory">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 3.5A1.5 1.5 0 0 1 3 2h3l1.5 1.5H13A1.5 1.5 0 0 1 14.5 5v7.5A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5V3.5Z"/></svg>
            <span class="btn-cwd-label" id="cwd-label">~</span>
          </button>
          <div class="popover cwd-popover hidden" id="cwd-popover"></div>
        </div>
        <button class="btn btn-icon btn-ghost" id="btn-new-zsh" title="New Shell Tab (⌘T)">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3v10M3 8h10"/></svg>
        </button>
        <div class="popover-anchor">
          <div class="split-btn">
            <button class="split-main" id="btn-cb-main" title="New CodeBuddy Tab">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 5.5 7 8l-2.5 2.5M8.5 10.5H12"/><rect x="1.5" y="2.5" width="13" height="11" rx="2"/></svg>
              <span>CodeBuddy</span>
            </button>
            <button class="split-caret" id="btn-cb-caret" title="CodeBuddy Presets">
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m4 6 4 4 4-4"/></svg>
            </button>
          </div>
          <div class="popover hidden" id="cb-popover"></div>
        </div>
        <button class="btn btn-icon btn-ghost btn-danger-soft" id="btn-interrupt" title="Interrupt active process (^C)">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="8" height="8" rx="1.5"/></svg>
        </button>
        <button class="btn btn-icon btn-ghost" id="btn-theme" title="Terminal Theme: Auto">
          <span id="theme-icon"></span>
        </button>
        <button class="btn btn-icon btn-ghost" id="btn-toggle-right" title="Toggle Side Panel (⌘B)">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M10.5 2.5v11"/></svg>
        </button>
      </div>
    </header>
    <div class="workspace" id="workspace">
      <section class="terminal-column" id="terminal-column">
        <main class="stage" id="stage">
          <div class="term-search-bar hidden" id="term-search-bar">
            <input class="term-search-input" id="term-search-input" placeholder="Find in terminal..." />
            <button class="btn btn-sm" id="term-search-prev" title="Previous (⇧Enter)">↑</button>
            <button class="btn btn-sm" id="term-search-next" title="Next (Enter)">↓</button>
            <button class="btn btn-sm" id="term-search-close" title="Close (Esc)">×</button>
          </div>
          <div class="term-host" id="term-host"></div>
          <button class="btn btn-sm selection-pill hidden" id="btn-save-selection" title="Append selection to Notes (⌘⇧N)">Save to Notes</button>
          <div class="empty-state hidden" id="empty-state">
            <div>No active terminal sessions</div>
            <div style="display:flex;gap:8px;">
              <button class="btn" id="empty-new-zsh">New Shell</button>
              <button class="btn" id="empty-new-cb">Launch CodeBuddy</button>
            </div>
          </div>
          <footer class="status-bar hidden" id="status-bar">
            <span id="status-text">Process exited</span>
            <div class="status-bar-actions">
              <button class="btn" id="btn-restart">Restart</button>
              <button class="btn" id="btn-close-exited">Close</button>
            </div>
          </footer>
        </main>
        <div class="mobile-keybar" id="mobile-keybar" role="toolbar" aria-label="Terminal shortcut keys">
          <button type="button" class="mkey" data-seq="&#x1b;">Esc</button>
          <button type="button" class="mkey" data-seq="&#x09;">Tab</button>
          <button type="button" class="mkey" id="mkey-ctrl">Ctrl</button>
          <button type="button" class="mkey" data-seq="&#x03;">^C</button>
          <button type="button" class="mkey" data-seq="&#x1b;[A" aria-label="Up">↑</button>
          <button type="button" class="mkey" data-seq="&#x1b;[B" aria-label="Down">↓</button>
          <button type="button" class="mkey" data-seq="&#x1b;[D" aria-label="Left">←</button>
          <button type="button" class="mkey" data-seq="&#x1b;[C" aria-label="Right">→</button>
          <button type="button" class="mkey" data-seq="|">|</button>
          <button type="button" class="mkey" data-seq="/">/</button>
          <button type="button" class="mkey" data-seq="-">-</button>
          <button type="button" class="mkey" data-seq="~">~</button>
          <button type="button" class="mkey" id="mkey-paste">Paste</button>
        </div>
      </section>
      <div class="companion-backdrop hidden" id="companion-backdrop"></div>
      <div class="splitter" id="splitter" title="Drag to resize"></div>
      <aside class="companion-panel" id="companion-panel">
        <div class="companion-tabs" id="companion-tabs" role="tablist">
          <button class="ctab" data-rtab="prompt">Prompt</button>
          <button class="ctab" data-rtab="files">Files</button>
          <button class="ctab" data-rtab="sessions">Sessions</button>
          <button class="ctab" data-rtab="notes">Notes</button>
          <button type="button" class="btn btn-icon btn-ghost companion-close-btn" id="btn-close-companion" aria-label="Close panel">×</button>
        </div>
        <div class="companion-body" id="companion-body"></div>
      </aside>
    </div>
  </div>
`;

const tabStripEl = document.getElementById('tab-strip') as HTMLDivElement;
const btnCwdEl = document.getElementById('btn-cwd') as HTMLButtonElement;
const cwdLabelEl = document.getElementById('cwd-label') as HTMLSpanElement;
const cwdPopoverEl = document.getElementById('cwd-popover') as HTMLDivElement;
const btnNewZshEl = document.getElementById('btn-new-zsh') as HTMLButtonElement;
const btnCbMainEl = document.getElementById('btn-cb-main') as HTMLButtonElement;
const btnCbCaretEl = document.getElementById('btn-cb-caret') as HTMLButtonElement;
const cbPopoverEl = document.getElementById('cb-popover') as HTMLDivElement;
const btnInterruptEl = document.getElementById('btn-interrupt') as HTMLButtonElement;
const btnThemeEl = document.getElementById('btn-theme') as HTMLButtonElement;
const themeIconEl = document.getElementById('theme-icon') as HTMLSpanElement;
const btnToggleRightEl = document.getElementById('btn-toggle-right') as HTMLButtonElement;
const termSearchBarEl = document.getElementById('term-search-bar') as HTMLDivElement;
const termSearchInputEl = document.getElementById('term-search-input') as HTMLInputElement;
const btnSaveSelectionEl = document.getElementById('btn-save-selection') as HTMLButtonElement;
const workspaceEl = document.getElementById('workspace') as HTMLDivElement;
const termColEl = document.getElementById('terminal-column') as HTMLElement;
const splitterEl = document.getElementById('splitter') as HTMLDivElement;
const companionPanelEl = document.getElementById('companion-panel') as HTMLElement;
const companionBackdropEl = document.getElementById('companion-backdrop') as HTMLDivElement;
const btnCloseCompanionEl = document.getElementById('btn-close-companion') as HTMLButtonElement;
const mobileKeybarEl = document.getElementById('mobile-keybar') as HTMLDivElement;
const mkeyCtrlEl = document.getElementById('mkey-ctrl') as HTMLButtonElement;
const companionTabsEl = document.getElementById('companion-tabs') as HTMLDivElement;
const companionBodyEl = document.getElementById('companion-body') as HTMLDivElement;
const stageEl = document.getElementById('stage') as HTMLElement;
const termHostEl = document.getElementById('term-host') as HTMLDivElement;
const emptyStateEl = document.getElementById('empty-state') as HTMLDivElement;
const statusBarEl = document.getElementById('status-bar') as HTMLElement;
const statusTextEl = document.getElementById('status-text') as HTMLSpanElement;

function getEffectiveTermTheme(): 'light' | 'dark' {
  if (prefs.themeMode === 'light' || prefs.themeMode === 'dark') {
    return prefs.themeMode;
  }
  return hostTheme;
}

function buildXtermTheme() {
  const effective = getEffectiveTermTheme();
  if (effective === 'dark') {
    return { ...DARK_ANSI, background: '#1B1A18' };
  }
  return { ...LIGHT_ANSI, background: '#FAF9F6' };
}

function applyAllThemes() {
  const xtermTheme = buildXtermTheme();
  stageEl.style.setProperty('--term-bg', xtermTheme.background);
  for (const inst of terms.values()) {
    inst.term.options.theme = xtermTheme;
  }
  renderThemeButton();
}

function renderThemeButton() {
  const mode = prefs.themeMode;
  btnThemeEl.title = `Terminal Theme: ${mode === 'auto' ? 'Auto' : mode === 'dark' ? 'Dark' : 'Light'}`;
  if (mode === 'dark') {
    themeIconEl.innerHTML = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 9.8A5.5 5.5 0 0 1 6.2 2.5a5.5 5.5 0 1 0 7.3 7.3Z"/></svg>`;
  } else if (mode === 'light') {
    themeIconEl.innerHTML = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.3M8 13.2v1.3M1.5 8h1.3M13.2 8h1.3M3.4 3.4l.9.9M11.7 11.7l.9.9M12.6 3.4l-.9.9M4.3 11.7l-.9.9"/></svg>`;
  } else {
    themeIconEl.innerHTML = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.5"/><path d="M8 2.5v11a5.5 5.5 0 0 0 0-11Z" fill="currentColor"/></svg>`;
  }
}

async function callTool<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await app.callServerTool({ name, arguments: args });
  if (res.isError) {
    const msg = res.content?.find((c: any) => c.type === 'text')?.text || `Tool ${name} failed`;
    throw new Error(msg);
  }
  return (res.structuredContent ?? {}) as T;
}

function sendPtyInput(sessionId: string, bytes: Uint8Array) {
  if (bytes.length === 0) return;
  const b64 = bytesToBase64(bytes);
  if (transportMode === 'ws' && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'input', sessionId, data: b64 }));
  } else {
    void callTool('terminal_write', { sessionId, data: b64, encoding: 'base64' });
  }
}

function sendPtyResize(sessionId: string, cols: number, rows: number) {
  if (transportMode === 'ws' && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'resize', sessionId, cols, rows }));
  } else {
    void callTool('terminal_resize', { sessionId, cols, rows });
  }
}

/**
 * Unified safe insert helper: pastes text into active terminal without pressing Enter,
 * using xterm.js bracketed paste support when active, then focuses the terminal.
 */
function insertIntoActiveTerminal(rawText: string) {
  if (!activeSessionId) return;
  const inst = terms.get(activeSessionId);
  if (!inst) return;
  const cleaned = rawText.replace(/[\r\n]+$/, '');
  if (!cleaned) {
    inst.term.focus();
    return;
  }
  inst.term.paste(cleaned);
  inst.term.focus();
}

function isRightVisible(): boolean {
  if (isMobileViewport()) return mobileCompanionOpen;
  return !prefs.rightCollapsed && !autoCollapsed;
}

function applySplitLayout() {
  const mobile = isMobileViewport();
  const visible = isRightVisible();
  splitterEl.classList.toggle('hidden', mobile || !visible);
  companionPanelEl.classList.toggle('hidden', !visible);
  companionPanelEl.classList.toggle('is-mobile-drawer', mobile);
  companionBackdropEl.classList.toggle('hidden', !(mobile && visible));
  btnToggleRightEl.classList.toggle('is-active', visible);

  if (mobile || !visible) {
    termColEl.style.width = '100%';
    termColEl.style.flex = '1 1 auto';
    if (mobile) companionPanelEl.style.width = '';
  } else {
    const ratio = Math.max(0.45, Math.min(0.80, prefs.splitRatio || 0.66));
    const rightPct = ((1 - ratio) * 100).toFixed(2);
    termColEl.style.width = '';
    termColEl.style.flex = '1 1 0%';
    companionPanelEl.style.width = `${rightPct}%`;
  }
  requestAnimationFrame(() => fitActiveTerminal());
}

function toggleRightPanel() {
  if (isMobileViewport()) {
    mobileCompanionOpen = !mobileCompanionOpen;
    applySplitLayout();
    return;
  }
  if (window.innerWidth < 900 && autoCollapsed) {
    autoCollapsed = false;
    prefs.rightCollapsed = false;
  } else {
    prefs.rightCollapsed = !prefs.rightCollapsed;
  }
  applySplitLayout();
  void callTool('terminal_set_prefs', { rightCollapsed: prefs.rightCollapsed });
}

let enterRefreshTimer: number | null = null;

function updateInterruptButton() {
  const active = sessions.find((s) => s.id === activeSessionId);
  btnInterruptEl.disabled = !active || active.status !== 'running';
}

function updateSelectionPill() {
  const inst = activeSessionId ? terms.get(activeSessionId) : null;
  const hasSel = Boolean(inst && inst.term.hasSelection() && inst.term.getSelection().trim());
  btnSaveSelectionEl.classList.toggle('hidden', !hasSel);
}

async function saveSelectionToNotes() {
  if (!activeSessionId) return;
  const inst = terms.get(activeSessionId);
  const sel = inst?.term.getSelection()?.trim() || '';
  if (!sel) return;
  const sep = prefs.notes.trim() ? '\n\n' : '';
  prefs.notes = `${prefs.notes}${sep}${sel}`.slice(0, 100000);
  inst?.term.clearSelection();
  updateSelectionPill();
  if (prefs.rightTab === 'notes') {
    const ta = document.getElementById('notes-textarea') as HTMLTextAreaElement | null;
    if (ta) ta.value = prefs.notes;
    const statusEl = document.getElementById('notes-status');
    if (statusEl) statusEl.textContent = 'Saved from selection';
  }
  await callTool('terminal_set_prefs', { notes: prefs.notes });
}

function setTermFontSize(nextSize: number) {
  const clamped = Math.max(11, Math.min(20, Math.round(nextSize * 2) / 2));
  if (clamped === prefs.termFontSize) return;
  prefs.termFontSize = clamped;
  for (const inst of terms.values()) {
    inst.term.options.fontSize = clamped;
  }
  fitActiveTerminal();
  void callTool('terminal_set_prefs', { termFontSize: clamped });
}

function hexToXtermRgb(color: string): string {
  const c = color.trim();
  const hex6 = /^#([0-9a-f]{6})$/i.exec(c);
  if (hex6) {
    const h = hex6[1];
    return `rgb:${h.slice(0, 2)}${h.slice(0, 2)}/${h.slice(2, 4)}${h.slice(2, 4)}/${h.slice(4, 6)}${h.slice(4, 6)}`;
  }
  const hex3 = /^#([0-9a-f]{3})$/i.exec(c);
  if (hex3) {
    const [r, g, b] = hex3[1];
    return `rgb:${r}${r}${r}${r}/${g}${g}${g}${g}/${b}${b}${b}${b}`;
  }
  const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(c);
  if (rgbMatch) {
    const to4 = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0').repeat(2);
    return `rgb:${to4(rgbMatch[1])}/${to4(rgbMatch[2])}/${to4(rgbMatch[3])}`;
  }
  return 'rgb:1212/1414/1717';
}

function openTermSearch() {
  termSearchBarEl.classList.remove('hidden');
  requestAnimationFrame(() => {
    termSearchInputEl.focus();
    termSearchInputEl.select();
  });
}

function closeTermSearch() {
  termSearchBarEl.classList.add('hidden');
  if (activeSessionId) terms.get(activeSessionId)?.term.focus();
}

function ensureTermInstance(session: SessionInfo): TermInstance {
  const existing = terms.get(session.id);
  if (existing) return existing;

  const container = document.createElement('div');
  container.className = 'term-pane hidden';
  termHostEl.appendChild(container);

  const term = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    cursorStyle: 'bar',
    cursorWidth: 2,
    fontSize: prefs.termFontSize || 13.5,
    lineHeight: 1.18,
    letterSpacing: 0,
    fontFamily: '"JetBrains Mono", "Google Sans Code", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    scrollback: 5000,
    macOptionIsMeta: true,
    theme: buildXtermTheme(),
  });

  const fit = new FitAddon();
  term.loadAddon(fit);
  const search = new SearchAddon();
  term.loadAddon(search);
  const unicode11 = new Unicode11Addon();
  term.loadAddon(unicode11);
  term.unicode.activeVersion = '11';
  term.loadAddon(
    new WebLinksAddon((_event, uri) => {
      void app.openLink({ url: uri });
    })
  );

  term.open(container);

  term.parser.registerOscHandler(10, (data) => {
    if (data.trim() === '?') {
      const theme = buildXtermTheme();
      sendPtyInput(session.id, new TextEncoder().encode(`\x1b]10;${hexToXtermRgb(theme.foreground)}\x1b\\`));
      return true;
    }
    return false;
  });

  term.parser.registerOscHandler(11, (data) => {
    if (data.trim() === '?') {
      const theme = buildXtermTheme();
      sendPtyInput(session.id, new TextEncoder().encode(`\x1b]11;${hexToXtermRgb(theme.background)}\x1b\\`));
      return true;
    }
    return false;
  });

  term.onSelectionChange(() => {
    if (activeSessionId === session.id) updateSelectionPill();
  });

  term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
    if (ev.type !== 'keydown') return true;
    const isCmd = ev.metaKey && !ev.ctrlKey && !ev.altKey;
    if (!isCmd) return true;

    const key = ev.key.toLowerCase();
    if (key === 'c') {
      if (term.hasSelection()) {
        void copyText(term.getSelection());
        term.clearSelection();
        return false;
      }
      return true;
    }
    if (key === 'v') {
      if (navigator.clipboard?.readText) {
        navigator.clipboard
          .readText()
          .then((txt) => {
            if (txt) term.paste(txt);
          })
          .catch(() => {});
        return false;
      }
      return true;
    }
    if (key === 'f') {
      openTermSearch();
      return false;
    }
    if (key === 'k') {
      term.clear();
      return false;
    }
    if (key === 't') {
      void createTab('zsh');
      return false;
    }
    if (key === 'w') {
      if (activeSessionId) void closeTab(activeSessionId);
      return false;
    }
    if (key === 'b') {
      toggleRightPanel();
      return false;
    }
    if (ev.shiftKey && key === 'n') {
      void saveSelectionToNotes();
      return false;
    }
    if (ev.key === '=' || ev.key === '+') {
      setTermFontSize((prefs.termFontSize || 13.5) + 0.5);
      return false;
    }
    if (ev.key === '-') {
      setTermFontSize((prefs.termFontSize || 13.5) - 0.5);
      return false;
    }
    if (ev.key === '0') {
      setTermFontSize(13.5);
      return false;
    }
    if (ev.shiftKey && (ev.key === '[' || ev.key === '{')) {
      cycleTab(-1);
      return false;
    }
    if (ev.shiftKey && (ev.key === ']' || ev.key === '}')) {
      cycleTab(1);
      return false;
    }
    return true;
  });

  term.onData((data) => {
    let payload = data;
    if (ctrlArmed && data.length === 1) {
      const code = data.toUpperCase().charCodeAt(0);
      if (code >= 65 && code <= 90) {
        payload = String.fromCharCode(code - 64);
      }
      ctrlArmed = false;
      mkeyCtrlEl?.classList.remove('is-armed');
    }
    sendPtyInput(session.id, new TextEncoder().encode(payload));
    if (payload.includes('\r')) {
      if (enterRefreshTimer) window.clearTimeout(enterRefreshTimer);
      enterRefreshTimer = window.setTimeout(() => {
        if (activeSessionId === session.id) void refreshCmdSuggestions();
      }, 650);
    }
  });

  term.onBinary((data) => {
    const bytes = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i) & 0xff;
    sendPtyInput(session.id, bytes);
  });

  const inst: TermInstance = {
    id: session.id,
    term,
    fit,
    search,
    container,
    attached: false,
    cursor: 0,
  };
  terms.set(session.id, inst);
  return inst;
}

function disposeMissingTerms() {
  const valid = new Set(sessions.map((s) => s.id));
  for (const [id, inst] of terms.entries()) {
    if (!valid.has(id)) {
      inst.term.dispose();
      inst.container.remove();
      terms.delete(id);
    }
  }
}

function fitActiveTerminal() {
  if (!activeSessionId) return;
  const inst = terms.get(activeSessionId);
  if (!inst) return;
  try {
    inst.fit.fit();
    const { cols, rows } = inst.term;
    if (cols > 0 && rows > 0) {
      sendPtyResize(inst.id, cols, rows);
    }
  } catch {
    // Ignore layout transitions
  }
}

function applySessionStatusFromServer(sessionId: string, status?: string, exitCode?: number | null) {
  if (!sessionId || !status) return;
  const target = sessions.find((s) => s.id === sessionId);
  if (!target) return;
  const nextStatus: SessionStatus = status === 'running' ? 'running' : 'exited';
  if (target.status !== nextStatus) {
    target.status = nextStatus;
    if (nextStatus === 'exited') {
      target.exitCode = exitCode ?? target.exitCode ?? 0;
    } else {
      target.exitCode = null;
    }
    renderTabs();
    renderStatusBar();
    updateInterruptButton();
  }
}

let syncingSessions = false;
let lastSyncAtMs = 0;

async function syncSessionsStatus(opts?: { reconnectWs?: boolean; force?: boolean }) {
  if (!initialized || syncingSessions) return;
  const now = Date.now();
  if (!opts?.force && now - lastSyncAtMs < 2000) return;
  syncingSessions = true;
  lastSyncAtMs = now;
  try {
    const res = await callTool<{ sessions?: SessionInfo[]; ws?: { url: string; token: string } }>('terminal_list');
    if (Array.isArray(res.sessions)) {
      sessions = res.sessions;
      disposeMissingTerms();
      renderTabs();
      renderStatusBar();
      updateInterruptButton();
    }
    if (res.ws?.url && res.ws?.token) {
      wsInfo = res.ws;
    }
    if (opts?.reconnectWs && (!ws || ws.readyState !== WebSocket.OPEN)) {
      connectWebSocket();
    }
  } catch {
    // Ignore transient sync errors when server is unreachable
  } finally {
    syncingSessions = false;
  }
}

function attachActiveStream() {
  if (!activeSessionId) return;
  const session = sessions.find((s) => s.id === activeSessionId);
  if (!session) return;
  const inst = ensureTermInstance(session);

  if (transportMode === 'ws' && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'attach', sessionId: session.id }));
    return;
  }
  startPollLoop(inst);
}

async function startPollLoop(inst: TermInstance) {
  const token = ++pollLoopToken;
  try {
    if (!inst.attached) {
      const replay = await callTool<any>('terminal_replay', { sessionId: inst.id });
      if (token !== pollLoopToken) return;
      inst.term.reset();
      if (replay.data) inst.term.write(base64ToBytes(replay.data));
      inst.cursor = replay.seq || 0;
      inst.attached = true;
      applySessionStatusFromServer(inst.id, replay.status, replay.exitCode);
    }

    while (token === pollLoopToken && activeSessionId === inst.id && transportMode === 'poll') {
      const res = await callTool<any>('terminal_poll', {
        sessionId: inst.id,
        cursor: inst.cursor,
        waitMs: 250,
      });
      if (token !== pollLoopToken) return;
      if (res.data) {
        inst.term.write(base64ToBytes(res.data));
      }
      inst.cursor = res.seq ?? inst.cursor;
      if (res.status === 'exited') {
        const target = sessions.find((s) => s.id === inst.id);
        if (target && target.status !== 'exited') {
          target.status = 'exited';
          target.exitCode = res.exitCode ?? 0;
          renderTabs();
          renderStatusBar();
        }
        break;
      }
    }
  } catch {
    // Session may have been closed mid-poll
    void syncSessionsStatus({ reconnectWs: true });
  }
}

function connectWebSocket() {
  if (!wsInfo?.url || !wsInfo?.token) {
    transportMode = 'poll';
    attachActiveStream();
    return;
  }

  const targetUrl = `${wsInfo.url}?token=${encodeURIComponent(wsInfo.token)}`;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) && ws.url === targetUrl) {
    return;
  }
  if (ws) {
    const prev = ws;
    ws = null;
    try {
      prev.close();
    } catch {}
  }

  let settled = false;
  const socket = new WebSocket(targetUrl);
  ws = socket;

  const fallbackTimer = setTimeout(() => {
    if (settled || ws !== socket) return;
    settled = true;
    transportMode = 'poll';
    ws = null;
    try {
      socket.close();
    } catch {}
    attachActiveStream();
  }, 1500);

  socket.addEventListener('open', () => {
    if (settled || ws !== socket) return;
    settled = true;
    clearTimeout(fallbackTimer);
    transportMode = 'ws';
    pollLoopToken++;
    attachActiveStream();
  });

  socket.addEventListener('message', (ev) => {
    if (ws !== socket) return;
    let msg: any;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (msg.type === 'sessions' && Array.isArray(msg.sessions)) {
      sessions = msg.sessions;
      disposeMissingTerms();
      renderTabs();
      renderStatusBar();
      updateInterruptButton();
      return;
    }
    if (msg.type === 'replay') {
      const inst = terms.get(msg.sessionId);
      if (!inst) return;
      if (msg.data) {
        inst.term.reset();
        inst.term.write(base64ToBytes(msg.data));
      }
      inst.cursor = msg.seq || 0;
      inst.attached = true;
      applySessionStatusFromServer(msg.sessionId, msg.status, msg.exitCode);
      fitActiveTerminal();
      return;
    }
    if (msg.type === 'output') {
      const inst = terms.get(msg.sessionId);
      if (!inst) return;
      if (msg.data) inst.term.write(base64ToBytes(msg.data));
      inst.cursor = msg.seq || inst.cursor;
      return;
    }
    if (msg.type === 'exit') {
      const target = sessions.find((s) => s.id === msg.sessionId);
      if (target) {
        target.status = 'exited';
        target.exitCode = msg.code ?? 0;
        renderTabs();
        renderStatusBar();
        updateInterruptButton();
      }
    }
  });

  socket.addEventListener('error', () => {
    if (!settled && ws === socket) {
      settled = true;
      clearTimeout(fallbackTimer);
      ws = null;
      transportMode = 'poll';
      attachActiveStream();
    }
  });

  socket.addEventListener('close', () => {
    if (ws !== socket) return;
    ws = null;
    if (transportMode === 'ws' && settled) {
      transportMode = 'poll';
      attachActiveStream();
      window.setTimeout(() => {
        if (initialized && document.visibilityState === 'visible') {
          void syncSessionsStatus({ reconnectWs: true, force: true });
        }
      }, 3000);
    }
  });
}

function selectSession(
  sessionId: string | null,
  opts?: { skipAttach?: boolean; skipPrefs?: boolean; skipSuggestions?: boolean }
) {
  activeSessionId = sessionId;
  const target = sessionId ? sessions.find((s) => s.id === sessionId) : null;
  if (target) {
    ensureTermInstance(target);
  }
  for (const [id, inst] of terms.entries()) {
    if (id === sessionId) {
      inst.container.classList.remove('hidden');
    } else {
      inst.container.classList.add('hidden');
    }
  }
  emptyStateEl.classList.toggle('hidden', sessions.length > 0);
  renderTabs();
  renderStatusBar();
  updateInterruptButton();
  updateSelectionPill();
  if (sessionId && target) {
    if (target.cwd && target.cwd !== filesDir) {
      filesDir = target.cwd;
      filePreview = null;
      if (prefs.rightTab === 'files' && isRightVisible()) {
        void refreshFilesList();
      }
    }
    if (!opts?.skipSuggestions && prefs.rightTab === 'prompt' && isRightVisible()) {
      void refreshCmdSuggestions();
    }
    requestAnimationFrame(() => {
      fitActiveTerminal();
      terms.get(sessionId)?.term.focus();
    });
    if (!opts?.skipAttach) {
      attachActiveStream();
    }
    if (!opts?.skipPrefs) {
      void callTool('terminal_set_prefs', { activeSessionId: sessionId });
    }
  }
}

function cycleTab(delta: number) {
  if (sessions.length < 2 || !activeSessionId) return;
  const idx = sessions.findIndex((s) => s.id === activeSessionId);
  if (idx === -1) return;
  const nextIdx = (idx + delta + sessions.length) % sessions.length;
  selectSession(sessions[nextIdx].id);
}

function renderTabs() {
  tabStripEl.innerHTML = '';
  for (const s of sessions) {
    const tab = document.createElement('div');
    tab.className = `tab${s.id === activeSessionId ? ' active' : ''}`;
    tab.setAttribute('role', 'tab');
    tab.title = `${s.title}\n${s.cwd}`;

    const icon = document.createElement('span');
    icon.className = 'tab-icon';
    icon.innerHTML =
      s.kind === 'codebuddy'
        ? `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m8 1.5 1.6 4.1 4.1 1.6-4.1 1.6L8 12.9 6.4 8.8 2.3 7.2l4.1-1.6L8 1.5Z"/></svg>`
        : `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m4 5 3.5 3L4 11M8.5 11H12"/></svg>`;
    tab.appendChild(icon);

    const dot = document.createElement('span');
    dot.className = `tab-dot${s.status !== 'running' ? ' exited' : ''}`;
    tab.appendChild(dot);

    if (renamingId === s.id) {
      const input = document.createElement('input');
      input.className = 'tab-rename-input';
      input.value = s.title;
      const commit = async () => {
        const nextTitle = input.value.trim();
        renamingId = null;
        if (nextTitle && nextTitle !== s.title) {
          const res = await callTool<any>('terminal_rename', { sessionId: s.id, title: nextTitle });
          if (res.sessions) sessions = res.sessions;
        }
        renderTabs();
      };
      input.addEventListener('blur', () => void commit());
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') void commit();
        if (e.key === 'Escape') {
          renamingId = null;
          renderTabs();
        }
      });
      tab.appendChild(input);
      requestAnimationFrame(() => {
        input.focus();
        input.select();
      });
    } else {
      const title = document.createElement('span');
      title.className = 'tab-title';
      title.textContent = s.title;
      title.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        renamingId = s.id;
        renderTabs();
      });
      tab.appendChild(title);
    }

    const closeBtn = document.createElement('button');
    closeBtn.className = 'tab-close';
    closeBtn.textContent = '×';
    closeBtn.title = 'Close Tab';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void closeTab(s.id);
    });
    tab.appendChild(closeBtn);

    tab.addEventListener('click', () => {
      if (activeSessionId !== s.id) selectSession(s.id);
    });

    tabStripEl.appendChild(tab);
  }
}

function renderStatusBar() {
  const s = sessions.find((item) => item.id === activeSessionId);
  if (!s || s.status !== 'exited') {
    statusBarEl.classList.add('hidden');
    return;
  }
  statusTextEl.textContent = `Process exited (code ${s.exitCode ?? 0})`;
  statusBarEl.classList.remove('hidden');
}

function renderCwdLabel() {
  cwdLabelEl.textContent = shortDirLabel(prefs.lastCwd);
  btnCwdEl.title = `Working directory: ${prefs.lastCwd}`;
}

function closePopovers() {
  openPopover = null;
  cwdPopoverEl.classList.add('hidden');
  cbPopoverEl.classList.add('hidden');
}

function renderCwdPopover() {
  const active = sessions.find((s) => s.id === activeSessionId);
  const canCdActive = active && active.kind === 'zsh' && active.status === 'running';

  const presetItems = (prefs.presetDirs || [])
    .map(
      (d) => `
      <button class="popover-item${d.path === prefs.lastCwd ? ' active' : ''}" data-cwd="${escapeHtml(d.path)}">
        <span>${escapeHtml(d.label)}</span>
        <span class="popover-item-sub">${escapeHtml(shortDirLabel(d.path))}</span>
      </button>`
    )
    .join('');

  const presetPaths = new Set((prefs.presetDirs || []).map((d) => d.path));
  const recentOnly = (prefs.recentDirs || []).filter((p) => !presetPaths.has(p)).slice(0, 6);
  const recentItems = recentOnly
    .map(
      (p) => `
      <button class="popover-item${p === prefs.lastCwd ? ' active' : ''}" data-cwd="${escapeHtml(p)}">
        <span>${escapeHtml(shortDirLabel(p))}</span>
        <span class="popover-item-sub">${escapeHtml(p)}</span>
      </button>`
    )
    .join('');

  cwdPopoverEl.innerHTML = `
    <div class="popover-section-label">Presets</div>
    ${presetItems}
    ${recentItems ? `<div class="popover-divider"></div><div class="popover-section-label">Recent</div>${recentItems}` : ''}
    <div class="popover-divider"></div>
    <div class="popover-section-label">Custom Path</div>
    <div class="cwd-input-row">
      <input class="cwd-input" id="cwd-custom-input" placeholder="~/path/to/folder" value="${escapeHtml(prefs.lastCwd)}" />
      <button class="btn" id="cwd-apply-btn">Set</button>
    </div>
    ${cwdError ? `<div class="cwd-error">${escapeHtml(cwdError)}</div>` : ''}
    ${canCdActive ? `<div class="popover-divider"></div><button class="popover-item" id="cwd-cd-active"><span>Run cd in current shell</span><span class="popover-item-sub">${escapeHtml(shortDirLabel(prefs.lastCwd))}</span></button>` : ''}
  `;

  cwdPopoverEl.querySelectorAll<HTMLButtonElement>('[data-cwd]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = btn.getAttribute('data-cwd') || '';
      await applySelectedCwd(target);
    });
  });

  const inputEl = document.getElementById('cwd-custom-input') as HTMLInputElement | null;
  const applyBtn = document.getElementById('cwd-apply-btn') as HTMLButtonElement | null;
  const submitCustom = async () => {
    if (!inputEl) return;
    await applySelectedCwd(inputEl.value);
  };
  applyBtn?.addEventListener('click', () => void submitCustom());
  inputEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void submitCustom();
    if (e.key === 'Escape') closePopovers();
  });

  const cdBtn = document.getElementById('cwd-cd-active');
  cdBtn?.addEventListener('click', () => {
    if (activeSessionId) {
      sendPtyInput(activeSessionId, new TextEncoder().encode(`cd ${shellEscapeSingle(prefs.lastCwd)}\r`));
      closePopovers();
      terms.get(activeSessionId)?.term.focus();
    }
  });
}

async function applySelectedCwd(rawPath: string) {
  cwdError = '';
  const res = await callTool<any>('terminal_set_prefs', { validatePath: rawPath });
  if (!res.ok) {
    cwdError = res.error || 'Invalid directory';
    renderCwdPopover();
    return;
  }
  if (res.prefs) prefs = res.prefs;
  renderCwdLabel();
  filesDir = prefs.lastCwd;
  filePreview = null;
  if (prefs.rightTab === 'files' && isRightVisible()) {
    void refreshFilesList();
  } else if (prefs.rightTab === 'prompt' && isRightVisible()) {
    void refreshCmdSuggestions();
  }
  closePopovers();
}

function renderCbPopover() {
  const list = presets.length
    ? presets
    : [
        { id: 'default', label: 'CodeBuddy', commandLabel: 'codebuddy' },
        { id: 'continue', label: 'Continue Last (-c)', commandLabel: 'codebuddy -c' },
        { id: 'plan', label: 'Plan Mode', commandLabel: 'codebuddy --permission-mode plan' },
        { id: 'acceptEdits', label: 'Accept Edits', commandLabel: 'codebuddy --permission-mode acceptEdits' },
      ];

  cbPopoverEl.innerHTML = list
    .map(
      (p) => `
      <button class="popover-item" data-preset="${p.id}">
        <span>${escapeHtml(p.label)}</span>
        <span class="popover-item-sub">${escapeHtml(p.commandLabel)}</span>
      </button>`
    )
    .join('');

  cbPopoverEl.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.getAttribute('data-preset') || 'default';
      closePopovers();
      void createTab('codebuddy', preset);
    });
  });
}

async function createTab(
  kind: 'zsh' | 'codebuddy',
  preset = 'default',
  extra?: { cwd?: string; resumeSessionId?: string; title?: string }
) {
  const activeInst = activeSessionId ? terms.get(activeSessionId) : null;
  const cols = activeInst?.term.cols || 100;
  const rows = activeInst?.term.rows || 30;
  const res = await callTool<any>('terminal_create', {
    kind,
    preset,
    cwd: extra?.cwd || prefs.lastCwd,
    cols,
    rows,
    ...(extra?.resumeSessionId ? { resumeSessionId: extra.resumeSessionId } : {}),
    ...(extra?.title ? { title: extra.title } : {}),
  });
  if (res.sessions) sessions = res.sessions;
  if (res.prefs) prefs = res.prefs;
  renderCwdLabel();
  if (res.session?.id) {
    selectSession(res.session.id);
  } else {
    renderTabs();
  }
}

async function closeTab(sessionId: string) {
  const res = await callTool<any>('terminal_close', { sessionId });
  if (res.sessions) sessions = res.sessions;
  disposeMissingTerms();
  if (activeSessionId === sessionId) {
    selectSession(res.activeSessionId || (sessions.length ? sessions[sessions.length - 1].id : null));
  } else {
    renderTabs();
    renderStatusBar();
  }
}

async function restartActiveTab() {
  if (!activeSessionId) return;
  const inst = terms.get(activeSessionId);
  const cols = inst?.term.cols || 100;
  const rows = inst?.term.rows || 30;
  if (inst) {
    inst.term.reset();
    inst.attached = false;
    inst.cursor = 0;
  }
  const res = await callTool<any>('terminal_restart', { sessionId: activeSessionId, cols, rows });
  if (res.sessions) sessions = res.sessions;
  renderTabs();
  renderStatusBar();
  attachActiveStream();
  inst?.term.focus();
}

// ---------- Companion Panel Rendering & Actions ----------

function setRightTab(tab: RightTab) {
  prefs.rightTab = tab;
  renderCompanionTabs();
  renderCompanionBody();
  void callTool('terminal_set_prefs', { rightTab: tab });
  if (tab === 'files' && !filesListData) {
    void refreshFilesList();
  } else if (tab === 'sessions' && !cbSessionsData) {
    void refreshCbSessions();
  } else if (tab === 'prompt') {
    if (recentPromptsData.length === 0) void refreshRecentPrompts();
    void refreshCmdSuggestions();
  }
}

async function refreshRecentPrompts() {
  const res = await callTool<{ recentPrompts?: Array<{ text: string; project: string; timestamp: number }> }>(
    'terminal_recent_prompts'
  );
  if (Array.isArray(res?.recentPrompts)) {
    recentPromptsData = res.recentPrompts;
    if (prefs.rightTab === 'prompt') {
      renderPromptPanel();
    }
  }
}

function renderCompanionTabs() {
  companionTabsEl.querySelectorAll<HTMLButtonElement>('.ctab').forEach((btn) => {
    const t = btn.getAttribute('data-rtab');
    btn.classList.toggle('active', t === prefs.rightTab);
  });
}

function renderCompanionBody() {
  if (prefs.rightTab === 'prompt') renderPromptPanel();
  else if (prefs.rightTab === 'files') renderFilesPanel();
  else if (prefs.rightTab === 'sessions') renderSessionsPanel();
  else renderNotesPanel();
}

async function refreshCmdSuggestions(forceRender = false) {
  const active = sessions.find((s) => s.id === activeSessionId);
  const next = await callTool<CmdSuggestionsData>('terminal_cmd_suggestions', {
    sessionId: activeSessionId || undefined,
    cwd: active?.cwd || prefs.lastCwd,
    modeOverride: cmdModeOverride,
  });

  if (active && next.liveCwd && next.liveCwd !== active.cwd) {
    const prevCwd = active.cwd;
    active.cwd = next.liveCwd;
    if (filesDir === prevCwd && !filePreview) {
      filesDir = next.liveCwd;
      if (prefs.rightTab === 'files' && isRightVisible()) {
        void refreshFilesList();
      }
    }
    renderTabs();
  }

  cmdSuggestionsData = next;
  const sig = `${next.detectedMode}|${next.activeMode}|${next.gitChangedCount}|${next.commands.length}|${next.skills?.length || 0}`;
  if (prefs.rightTab === 'prompt' && (forceRender || sig !== lastCmdSignature)) {
    lastCmdSignature = sig;
    renderCommandsSection();
  }
}

function buildCommandsHtml(): string {
  const activeMode = cmdSuggestionsData?.activeMode || 'shell';
  const q = cmdFilterQuery.trim().toLowerCase();
  const allCmds = cmdSuggestionsData?.commands || [];
  const allSkills = cmdSuggestionsData?.skills || [];
  const showCommandsBody = commandsExpanded || Boolean(q);

  const cmds = q
    ? allCmds.filter((c) => c.cmd.toLowerCase().includes(q) || c.label.toLowerCase().includes(q))
    : allCmds;
  const skills = q
    ? allSkills.filter((s) => s.cmd.toLowerCase().includes(q) || s.label.toLowerCase().includes(q))
    : allSkills;
  const showSkills = Boolean(q) || skillsExpanded;
  const modeTitle = activeMode === 'codebuddy' ? 'CodeBuddy' : 'Shell';

  return `
    <div class="section-header">
      <button class="section-toggle" id="btn-toggle-commands">
        <span>${showCommandsBody ? '▾' : '▸'}</span>
        <span>Commands · ${modeTitle} (${allCmds.length})</span>
      </button>
      ${
        showCommandsBody
          ? `<div class="pill-bar">
               <button class="pill-tab${cmdModeOverride === 'auto' ? ' active' : ''}" data-cmode="auto" title="Auto-detect Shell or CodeBuddy">Auto</button>
               <button class="pill-tab${cmdModeOverride === 'shell' ? ' active' : ''}" data-cmode="shell">Shell</button>
               <button class="pill-tab${cmdModeOverride === 'codebuddy' ? ' active' : ''}" data-cmode="codebuddy">CodeBuddy</button>
               <button class="btn btn-sm" id="btn-refresh-cmds" title="Refresh command suggestions">↻</button>
             </div>`
          : ''
      }
    </div>
    ${
      showCommandsBody
        ? `<input class="input-box" id="cmd-filter-input" placeholder="Filter commands or skills..." value="${escapeHtml(cmdFilterQuery)}" />
           <div class="cmd-list">
             ${
               cmds.length
                 ? cmds
                     .map(
                       (c) => `
                     <button class="cmd-row" data-cmd-text="${escapeHtml(c.cmd)}" title="Insert into terminal (no Enter)">
                       <div class="cmd-main">
                         <span class="cmd-code">${escapeHtml(c.cmd)}</span>
                         <span class="cmd-desc">${escapeHtml(c.label)}</span>
                       </div>
                       <div class="cmd-right">
                         ${c.badge ? `<span class="cmd-badge">${escapeHtml(c.badge)}</span>` : ''}
                         <span class="cmd-badge">${escapeHtml(c.group)}</span>
                       </div>
                     </button>`
                     )
                     .join('')
                 : `<div class="muted-empty">${allCmds.length ? 'No matching commands' : `Loading ${activeMode} commands...`}</div>`
             }
           </div>
           ${
             allSkills.length
               ? `<div class="section-header" style="margin-top:2px;">
                    <button class="skills-toggle" id="btn-toggle-skills">
                      <span>${showSkills ? '▾' : '▸'}</span>
                      <span>Skills (${skills.length}${q ? `/${allSkills.length}` : ''})</span>
                    </button>
                  </div>
                  ${
                    showSkills
                      ? `<div class="cmd-list">
                          ${
                            skills.length
                              ? skills
                                  .map(
                                    (s) => `
                                  <button class="cmd-row" data-cmd-text="${escapeHtml(s.cmd)}" title="Insert skill command (no Enter)">
                                    <div class="cmd-main">
                                      <span class="cmd-code">${escapeHtml(s.cmd.trim())}</span>
                                      <span class="cmd-desc">${escapeHtml(s.label)}</span>
                                    </div>
                                    <div class="cmd-right">
                                      <span class="cmd-badge">Skill</span>
                                    </div>
                                  </button>`
                                  )
                                  .join('')
                              : `<div class="muted-empty">No matching skills</div>`
                          }
                        </div>`
                      : ''
                  }`
               : ''
           }`
        : ''
    }
  `;
}

function bindCommandsSectionEvents(container: HTMLElement) {
  document.getElementById('btn-toggle-commands')?.addEventListener('click', () => {
    commandsExpanded = !commandsExpanded;
    renderCommandsSection();
  });

  container.querySelectorAll<HTMLButtonElement>('[data-cmode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-cmode') as CmdModeOverride | null;
      if (!mode) return;
      cmdModeOverride = mode;
      void refreshCmdSuggestions(true);
    });
  });

  document.getElementById('btn-refresh-cmds')?.addEventListener('click', () => {
    void refreshCmdSuggestions(true);
  });

  document.getElementById('btn-toggle-skills')?.addEventListener('click', () => {
    skillsExpanded = !skillsExpanded;
    renderCommandsSection();
  });

  const filterEl = document.getElementById('cmd-filter-input') as HTMLInputElement | null;
  filterEl?.addEventListener('input', () => {
    cmdFilterQuery = filterEl.value;
    renderCommandsSection();
    const reInput = document.getElementById('cmd-filter-input') as HTMLInputElement | null;
    if (reInput) {
      reInput.focus();
      reInput.setSelectionRange(cmdFilterQuery.length, cmdFilterQuery.length);
    }
  });

  container.querySelectorAll<HTMLButtonElement>('[data-cmd-text]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cmdText = btn.getAttribute('data-cmd-text');
      if (cmdText !== null) insertIntoActiveTerminal(cmdText);
    });
  });
}

function renderCommandsSection() {
  const el = document.getElementById('commands-section');
  if (!el) return;
  el.innerHTML = buildCommandsHtml();
  bindCommandsSectionEvents(el);
}

function renderPromptPanel() {
  const filteredSnippets = prefs.snippets.filter((s) => {
    if (!snippetSearch.trim()) return true;
    const q = snippetSearch.trim().toLowerCase();
    return s.title.toLowerCase().includes(q) || s.content.toLowerCase().includes(q);
  });

  const editingSnippet = editingSnippetId
    ? prefs.snippets.find((s) => s.id === editingSnippetId) || null
    : null;

  const recentPrompts = recentPromptsData.length
    ? recentPromptsData
    : cbSessionsData?.recentPrompts || [];

  const showSnippetsBody =
    snippetsExpanded || showSnippetSaveBox || Boolean(snippetSearch.trim());

  companionBodyEl.innerHTML = `
    <div class="companion-scroll">
      <div class="section-header">
        <span class="section-title">Prompt Composer</span>
        <span class="card-sub">⌘Enter to insert</span>
      </div>
      <textarea class="textarea-box composer-textarea" id="prompt-textarea" rows="2" placeholder="Write a multi-line prompt or command...">${escapeHtml(promptDraft)}</textarea>
      <div class="row-actions">
        <div class="row-group">
          <button class="btn btn-primary btn-sm" id="btn-prompt-insert">Insert</button>
          <button class="btn btn-sm" id="btn-prompt-save-toggle">${showSnippetSaveBox ? 'Cancel' : 'Save Snippet'}</button>
        </div>
        <button class="btn btn-sm" id="btn-prompt-clear">Clear</button>
      </div>
      ${
        showSnippetSaveBox
          ? `<div class="inline-save-box">
              <input class="input-box" id="snippet-title-input" placeholder="Snippet name (e.g. Code Review)" value="${escapeHtml(editingSnippet?.title || '')}" />
              <button class="btn btn-primary btn-sm" id="btn-snippet-commit">Save</button>
            </div>`
          : ''
      }
      <div class="popover-divider"></div>
      <div id="commands-section" style="display:flex;flex-direction:column;gap:8px;">
        ${buildCommandsHtml()}
      </div>
      <div class="popover-divider"></div>
      <div class="section-header">
        <button class="section-toggle" id="btn-toggle-snippets">
          <span>${showSnippetsBody ? '▾' : '▸'}</span>
          <span>Snippets (${prefs.snippets.length})</span>
        </button>
      </div>
      ${
        showSnippetsBody
          ? `<input class="input-box" id="snippet-search-input" placeholder="Filter snippets..." value="${escapeHtml(snippetSearch)}" />
             <div class="card-list" id="snippets-list">
               ${
                 filteredSnippets.length
                   ? filteredSnippets
                       .map(
                         (s) => `
                         <div class="card-item" data-snippet-id="${escapeHtml(s.id)}">
                           <div class="card-top">
                             <span class="card-title">${escapeHtml(s.title)}</span>
                             <div class="card-actions">
                               <button class="btn btn-sm" data-snip-insert="${escapeHtml(s.id)}">Insert</button>
                               <button class="btn btn-sm" data-snip-edit="${escapeHtml(s.id)}">Edit</button>
                               <button class="btn btn-sm" data-snip-del="${escapeHtml(s.id)}">Delete</button>
                             </div>
                           </div>
                           <div class="card-preview">${escapeHtml(s.content)}</div>
                         </div>`
                       )
                       .join('')
                   : `<div class="muted-empty">${prefs.snippets.length ? 'No matching snippets' : 'No saved snippets yet. Type above and click Save Snippet.'}</div>`
               }
             </div>`
          : ''
      }
      ${
        recentPrompts.length
          ? `<div class="popover-divider"></div>
             <div class="section-header">
               <button class="section-toggle" id="btn-toggle-history">
                 <span>${historyExpanded ? '▾' : '▸'}</span>
                 <span>Recent History (${recentPrompts.length})</span>
               </button>
               ${historyExpanded ? `<button class="btn btn-sm" id="btn-refresh-prompts">Refresh</button>` : ''}
             </div>
             ${
               historyExpanded
                 ? `<div class="card-list">
                     ${recentPrompts
                       .map(
                         (p, i) => `
                         <div class="card-item">
                           <div class="card-top">
                             <span class="card-sub">${escapeHtml(shortDirLabel(p.project))} · ${formatRelativeTime(p.timestamp)}</span>
                             <div class="card-actions">
                               <button class="btn btn-sm" data-hist-load="${i}">Load</button>
                               <button class="btn btn-sm" data-hist-insert="${i}">Insert</button>
                             </div>
                           </div>
                           <div class="card-preview">${escapeHtml(p.text)}</div>
                         </div>`
                       )
                       .join('')}
                   </div>`
                 : ''
             }`
          : ''
      }
    </div>
  `;

  const cmdSection = document.getElementById('commands-section');
  if (cmdSection) bindCommandsSectionEvents(cmdSection);

  document.getElementById('btn-toggle-snippets')?.addEventListener('click', () => {
    snippetsExpanded = !snippetsExpanded;
    renderPromptPanel();
  });

  document.getElementById('btn-toggle-history')?.addEventListener('click', () => {
    historyExpanded = !historyExpanded;
    renderPromptPanel();
  });

  const ta = document.getElementById('prompt-textarea') as HTMLTextAreaElement | null;
  ta?.addEventListener('input', () => {
    promptDraft = ta.value;
  });
  ta?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      insertIntoActiveTerminal(promptDraft);
    }
  });

  document.getElementById('btn-prompt-insert')?.addEventListener('click', () => {
    insertIntoActiveTerminal(promptDraft);
  });
  document.getElementById('btn-prompt-clear')?.addEventListener('click', () => {
    promptDraft = '';
    editingSnippetId = null;
    if (ta) {
      ta.value = '';
      ta.focus();
    }
  });
  document.getElementById('btn-prompt-save-toggle')?.addEventListener('click', () => {
    showSnippetSaveBox = !showSnippetSaveBox;
    if (!showSnippetSaveBox) editingSnippetId = null;
    renderPromptPanel();
  });

  const titleInput = document.getElementById('snippet-title-input') as HTMLInputElement | null;
  const commitSnippet = async () => {
    const title = titleInput?.value.trim() || '';
    const content = promptDraft.trim();
    if (!title || !content) return;
    let next: SnippetItem[];
    if (editingSnippetId) {
      next = prefs.snippets.map((s) =>
        s.id === editingSnippetId ? { ...s, title, content, updatedAtMs: Date.now() } : s
      );
    } else {
      next = [
        { id: `sn_${Date.now()}`, title, content, updatedAtMs: Date.now() },
        ...prefs.snippets,
      ];
    }
    prefs.snippets = next;
    showSnippetSaveBox = false;
    editingSnippetId = null;
    renderPromptPanel();
    await callTool('terminal_set_prefs', { snippets: next });
  };
  document.getElementById('btn-snippet-commit')?.addEventListener('click', () => void commitSnippet());
  titleInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void commitSnippet();
  });
  if (showSnippetSaveBox) requestAnimationFrame(() => titleInput?.focus());

  const searchInput = document.getElementById('snippet-search-input') as HTMLInputElement | null;
  searchInput?.addEventListener('input', () => {
    snippetSearch = searchInput.value;
    renderPromptPanel();
    const reInput = document.getElementById('snippet-search-input') as HTMLInputElement | null;
    if (reInput) {
      reInput.focus();
      reInput.setSelectionRange(snippetSearch.length, snippetSearch.length);
    }
  });

  companionBodyEl.querySelectorAll<HTMLButtonElement>('[data-snip-insert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-snip-insert');
      const item = prefs.snippets.find((s) => s.id === id);
      if (item) insertIntoActiveTerminal(item.content);
    });
  });

  companionBodyEl.querySelectorAll<HTMLButtonElement>('[data-snip-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-snip-edit');
      const item = prefs.snippets.find((s) => s.id === id);
      if (!item) return;
      promptDraft = item.content;
      editingSnippetId = item.id;
      showSnippetSaveBox = true;
      renderPromptPanel();
    });
  });

  companionBodyEl.querySelectorAll<HTMLButtonElement>('[data-snip-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-snip-del');
      prefs.snippets = prefs.snippets.filter((s) => s.id !== id);
      renderPromptPanel();
      await callTool('terminal_set_prefs', { snippets: prefs.snippets });
    });
  });

  companionBodyEl.querySelectorAll<HTMLButtonElement>('[data-hist-insert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-hist-insert'));
      const item = recentPrompts[idx];
      if (item) insertIntoActiveTerminal(item.text);
    });
  });

  companionBodyEl.querySelectorAll<HTMLButtonElement>('[data-hist-load]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-hist-load'));
      const item = recentPrompts[idx];
      if (item) {
        promptDraft = item.text;
        renderPromptPanel();
      }
    });
  });

  document.getElementById('btn-refresh-prompts')?.addEventListener('click', () => {
    void refreshRecentPrompts();
  });
}

async function refreshFilesList() {
  const active = sessions.find((s) => s.id === activeSessionId);
  const targetDir = filesDir || active?.cwd || prefs.lastCwd;
  filesDir = targetDir;
  filesListData = await callTool('terminal_files_list', {
    dir: targetDir,
    mode: filesMode,
  });
  if (prefs.rightTab === 'files') renderFilesPanel();
}

async function openFilePreview(filePath: string, preferDiff = false) {
  previewMode = preferDiff ? 'diff' : 'file';
  fileDiffData = null;
  const active = sessions.find((s) => s.id === activeSessionId);
  const diffDir = filesListData?.dir || filesDir || active?.cwd || prefs.lastCwd;

  if (preferDiff && filesListData?.isGitRepo) {
    const [prevRes, diffRes] = await Promise.all([
      callTool<FilePreviewData>('terminal_file_read', { filePath }),
      callTool<any>('terminal_file_diff', { dir: diffDir, filePath }),
    ]);
    filePreview = prevRes;
    fileDiffData = diffRes;
    if (!diffRes?.ok || diffRes.empty) {
      previewMode = 'file';
    }
  } else {
    filePreview = await callTool<FilePreviewData>('terminal_file_read', { filePath });
  }
  if (prefs.rightTab === 'files') renderFilesPanel();
}

function isCodeBuddyActive(): boolean {
  if (cmdModeOverride === 'codebuddy') return true;
  if (cmdModeOverride === 'shell') return false;
  if (cmdSuggestionsData?.detectedMode === 'codebuddy') return true;
  const active = sessions.find((s) => s.id === activeSessionId);
  return Boolean(active && active.kind === 'codebuddy' && active.status === 'running');
}

function formatInsertPath(absPath: string): string {
  const active = sessions.find((s) => s.id === activeSessionId);
  const base = active?.cwd || prefs.lastCwd;
  const rel =
    base && absPath.startsWith(`${base}/`) ? absPath.slice(base.length + 1) : absPath;

  if (isCodeBuddyActive()) {
    return `@${rel.replace(/ /g, '\\ ')}`;
  }
  return /[\s"'`$()]/.test(rel) ? shellEscapeSingle(rel) : rel;
}

function renderDiffHtml(diffText: string): string {
  return diffText
    .split('\n')
    .map((line) => {
      let cls = 'diff-line';
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) {
        cls += ' diff-meta';
      } else if (line.startsWith('@@')) {
        cls += ' diff-hunk';
      } else if (line.startsWith('+')) {
        cls += ' diff-add';
      } else if (line.startsWith('-')) {
        cls += ' diff-del';
      }
      return `<span class="${cls}">${escapeHtml(line)}</span>`;
    })
    .join('');
}

function renderFilesPanel() {
  const currentDir = filesListData?.dir || filesDir || prefs.lastCwd;

  if (filePreview) {
    let bodyHtml = '';
    if (previewMode === 'diff') {
      if (!fileDiffData?.ok) {
        bodyHtml = `<div class="muted-empty">${escapeHtml(fileDiffData?.error || 'Unable to load git diff')}</div>`;
      } else if (fileDiffData.empty) {
        bodyHtml = `<div class="muted-empty">No unstaged or staged diff for this file</div>`;
      } else {
        bodyHtml = `<pre class="diff-view">${renderDiffHtml(fileDiffData.diff)}</pre>`;
      }
    } else {
      bodyHtml = !filePreview.ok
        ? `<div class="muted-empty">${escapeHtml(filePreview.error || 'Unable to read file')}</div>`
        : filePreview.isBinary
          ? `<div class="muted-empty">Binary file (${formatSize(filePreview.size)}) — preview unavailable</div>`
          : filePreview.ext === '.md' || filePreview.ext === '.markdown'
            ? `<div class="preview-md">${renderSafeMarkdown(filePreview.content)}</div>`
            : `<pre class="preview-code">${escapeHtml(filePreview.content)}</pre>`;
    }

    companionBodyEl.innerHTML = `
      <div class="companion-scroll" style="height:100%;">
        <div class="preview-box">
          <div class="row-actions">
            <div class="row-group">
              <button class="btn btn-sm" id="btn-preview-back">← Back</button>
              <span class="card-title">${escapeHtml(filePreview.name || '')}</span>
            </div>
            <div class="row-group">
              ${
                filesListData?.isGitRepo
                  ? `<div class="pill-bar">
                      <button class="pill-tab${previewMode === 'file' ? ' active' : ''}" data-pmode="file">File</button>
                      <button class="pill-tab${previewMode === 'diff' ? ' active' : ''}" data-pmode="diff">Diff</button>
                    </div>`
                  : ''
              }
              ${
                filePreview.ok
                  ? `<button class="btn btn-sm" id="btn-preview-reveal" title="Reveal in Finder">Reveal</button>
                     <button class="btn btn-sm" id="btn-preview-insert">Insert Path</button>`
                  : ''
              }
            </div>
          </div>
          ${
            filePreview.ok
              ? `<div class="card-sub">${formatSize(filePreview.size)} · ${filePreview.lineCount} lines${filePreview.truncated ? ' (first 128 KiB)' : ''}</div>`
              : ''
          }
          <div class="preview-content">${bodyHtml}</div>
        </div>
      </div>
    `;
    document.getElementById('btn-preview-back')?.addEventListener('click', () => {
      filePreview = null;
      fileDiffData = null;
      renderFilesPanel();
    });
    document.getElementById('btn-preview-reveal')?.addEventListener('click', () => {
      if (filePreview?.path) void callTool('terminal_reveal_finder', { targetPath: filePreview.path });
    });
    document.getElementById('btn-preview-insert')?.addEventListener('click', () => {
      if (filePreview?.path) insertIntoActiveTerminal(formatInsertPath(filePreview.path));
    });
    companionBodyEl.querySelectorAll<HTMLButtonElement>('[data-pmode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextMode = (btn.getAttribute('data-pmode') as 'file' | 'diff') || 'file';
        previewMode = nextMode;
        if (nextMode === 'diff' && !fileDiffData && filePreview?.path) {
          fileDiffData = await callTool('terminal_file_diff', {
            dir: currentDir,
            filePath: filePreview.path,
          });
        }
        renderFilesPanel();
      });
    });
    return;
  }

  const parts = currentDir.split('/').filter(Boolean);
  const crumbs: Array<{ label: string; path: string }> = [{ label: '/', path: '/' }];
  let acc = '';
  for (const p of parts) {
    acc += `/${p}`;
    crumbs.push({ label: p, path: acc });
  }

  const entries = filesListData?.entries || [];
  const gitCount = filesListData?.gitChangedCount || 0;

  companionBodyEl.innerHTML = `
    <div class="companion-scroll">
      <div class="row-actions">
        <div class="pill-bar">
          <button class="pill-tab${filesMode === 'all' ? ' active' : ''}" data-fmode="all">All</button>
          <button class="pill-tab${filesMode === 'recent' ? ' active' : ''}" data-fmode="recent">Recent</button>
          <button class="pill-tab${filesMode === 'git' ? ' active' : ''}" data-fmode="git">Git${gitCount ? ` (${gitCount})` : ''}</button>
        </div>
        <div class="row-group">
          <button class="btn btn-sm" id="btn-files-reveal" title="Reveal folder in Finder">Reveal</button>
          <button class="btn btn-sm" id="btn-files-sync" title="Sync to active terminal cwd">Sync cwd</button>
          <button class="btn btn-sm" id="btn-files-refresh" title="Refresh">↻</button>
        </div>
      </div>
      <div class="breadcrumbs">
        ${crumbs
          .slice(-4)
          .map(
            (c, idx) =>
              `${idx > 0 ? '<span>/</span>' : ''}<button class="crumb-btn" data-crumb="${escapeHtml(c.path)}">${escapeHtml(c.label)}</button>`
          )
          .join('')}
      </div>
      <div class="card-list">
        ${
          filesListData && !filesListData.ok
            ? `<div class="muted-empty">${escapeHtml(filesListData.error || 'Directory unreadable')}</div>`
            : entries.length
              ? entries
                  .map(
                    (e) => `
                  <div class="file-row" data-file-path="${escapeHtml(e.path)}" data-is-dir="${e.isDir ? '1' : '0'}">
                    <div class="file-main">
                      <span class="file-icon">${
                        e.isDir
                          ? `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 3.5A1.5 1.5 0 0 1 3 2h3l1.5 1.5H13A1.5 1.5 0 0 1 14.5 5v7.5A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5V3.5Z"/></svg>`
                          : `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 1.5H4A1.5 1.5 0 0 0 2.5 3v10A1.5 1.5 0 0 0 4 14.5h8a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 1.5Z"/><path d="M9.5 1.5v4h4"/></svg>`
                      }</span>
                      <span class="file-name">${escapeHtml(filesMode === 'all' ? e.name : e.relPath)}</span>
                      ${e.gitStatus ? `<span class="git-badge">${escapeHtml(e.gitStatus)}</span>` : ''}
                    </div>
                    <div class="row-group">
                      ${!e.isDir && e.size ? `<span class="file-meta">${formatSize(e.size)}</span>` : ''}
                      <button class="btn btn-sm file-insert-btn" data-insert-path="${escapeHtml(e.path)}" title="Insert path into terminal">Insert</button>
                    </div>
                  </div>`
                  )
                  .join('')
              : `<div class="muted-empty">${filesMode === 'git' ? (filesListData?.isGitRepo ? 'Working tree clean' : 'Not a git repository') : 'Empty directory'}</div>`
        }
      </div>
    </div>
  `;

  companionBodyEl.querySelectorAll<HTMLButtonElement>('[data-fmode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      filesMode = (btn.getAttribute('data-fmode') as FilesMode) || 'all';
      void refreshFilesList();
    });
  });

  document.getElementById('btn-files-reveal')?.addEventListener('click', () => {
    void callTool('terminal_reveal_finder', { targetPath: currentDir });
  });

  document.getElementById('btn-files-sync')?.addEventListener('click', () => {
    const active = sessions.find((s) => s.id === activeSessionId);
    filesDir = active?.cwd || prefs.lastCwd;
    filePreview = null;
    void refreshFilesList();
  });

  document.getElementById('btn-files-refresh')?.addEventListener('click', () => {
    void refreshFilesList();
  });

  companionBodyEl.querySelectorAll<HTMLButtonElement>('[data-crumb]').forEach((btn) => {
    btn.addEventListener('click', () => {
      filesDir = btn.getAttribute('data-crumb') || filesDir;
      filesMode = 'all';
      void refreshFilesList();
    });
  });

  companionBodyEl.querySelectorAll<HTMLButtonElement>('[data-insert-path]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const p = btn.getAttribute('data-insert-path') || '';
      if (p) insertIntoActiveTerminal(formatInsertPath(p));
    });
  });

  companionBodyEl.querySelectorAll<HTMLDivElement>('.file-row').forEach((row) => {
    row.addEventListener('click', () => {
      const p = row.getAttribute('data-file-path') || '';
      const isDir = row.getAttribute('data-is-dir') === '1';
      if (!p) return;
      if (isDir) {
        filesDir = p;
        filesMode = 'all';
        void refreshFilesList();
      } else {
        void openFilePreview(p, filesMode === 'git');
      }
    });
  });
}

async function refreshCbSessions(silentIfNotSessions = false) {
  cbSessionsData = await callTool<CbSessionsData>('terminal_cb_sessions', { query: cbQuery });
  if (prefs.rightTab === 'sessions') renderSessionsPanel();
  else if (!silentIfNotSessions || prefs.rightTab === 'prompt') renderPromptPanel();
}

function renderSessionsPanel() {
  if (bgLogsView) {
    companionBodyEl.innerHTML = `
      <div class="companion-scroll" style="height:100%;">
        <div class="preview-box">
          <div class="row-actions">
            <div class="row-group">
              <button class="btn btn-sm" id="btn-logs-back">← Back</button>
              <span class="card-title">Logs · ${escapeHtml(bgLogsView.target)}</span>
            </div>
            <button class="btn btn-sm" id="btn-logs-refresh">Refresh</button>
          </div>
          <div class="preview-content">
            <pre class="preview-code">${escapeHtml(bgLogsView.error || bgLogsView.content || '(no output)')}</pre>
          </div>
        </div>
      </div>
    `;
    document.getElementById('btn-logs-back')?.addEventListener('click', () => {
      bgLogsView = null;
      renderSessionsPanel();
    });
    document.getElementById('btn-logs-refresh')?.addEventListener('click', async () => {
      if (!bgLogsView) return;
      const res = await callTool<any>('terminal_cb_bg_logs', { target: bgLogsView.target });
      bgLogsView = { target: bgLogsView.target, content: res.content || '', error: res.error };
      renderSessionsPanel();
    });
    return;
  }

  const live = cbSessionsData?.live || [];
  const history = cbSessionsData?.history || [];

  companionBodyEl.innerHTML = `
    <div class="companion-scroll">
      <div class="row-actions">
        <span class="section-title">Running (${live.length})</span>
        <button class="btn btn-sm" id="btn-cb-refresh">↻ Refresh</button>
      </div>
      <div class="card-list">
        ${
          live.length
            ? live
                .map((p) => {
                  const target = p.name || (p.pid ? String(p.pid) : '');
                  const isBg = p.kind !== 'interactive';
                  return `
                  <div class="card-item">
                    <div class="card-top">
                      <span class="card-title">${escapeHtml(p.name || p.kind)} ${p.pid ? `(${p.pid})` : ''}</span>
                      <div class="card-actions">
                        ${
                          isBg && target
                            ? `<button class="btn btn-sm" data-bg-logs="${escapeHtml(target)}">Logs</button>
                               <button class="btn btn-sm" data-bg-stop="${escapeHtml(target)}">Stop</button>`
                            : ''
                        }
                      </div>
                    </div>
                    <div class="card-sub">${escapeHtml(p.cwd)} · ${formatRelativeTime(p.startedAt)}</div>
                  </div>`;
                })
                .join('')
            : `<div class="muted-empty">No active CodeBuddy processes</div>`
        }
      </div>
      <div class="popover-divider"></div>
      <div class="section-header">
        <span class="section-title">History (${history.length})</span>
      </div>
      <input class="input-box" id="cb-query-input" placeholder="Filter by title, folder, or ID..." value="${escapeHtml(cbQuery)}" />
      <div class="card-list">
        ${
          history.length
            ? history
                .map(
                  (h) => `
                  <div class="card-item">
                    <div class="card-top">
                      <span class="card-title">${escapeHtml(h.title)}</span>
                      <button class="btn btn-sm" data-resume-id="${escapeHtml(h.sessionId)}" data-resume-cwd="${escapeHtml(h.cwd)}" data-resume-title="${escapeHtml(h.title)}">Resume</button>
                    </div>
                    <div class="card-sub">${escapeHtml(shortDirLabel(h.cwd))} · ${formatRelativeTime(h.updatedAtMs)}</div>
                  </div>`
                )
                .join('')
            : `<div class="muted-empty">No matching sessions</div>`
        }
      </div>
    </div>
  `;

  document.getElementById('btn-cb-refresh')?.addEventListener('click', () => {
    void refreshCbSessions();
  });

  const qInput = document.getElementById('cb-query-input') as HTMLInputElement | null;
  let queryTimer: number | null = null;
  qInput?.addEventListener('input', () => {
    cbQuery = qInput.value;
    if (queryTimer) window.clearTimeout(queryTimer);
    queryTimer = window.setTimeout(() => {
      void refreshCbSessions().then(() => {
        const reInput = document.getElementById('cb-query-input') as HTMLInputElement | null;
        if (reInput) {
          reInput.focus();
          reInput.setSelectionRange(cbQuery.length, cbQuery.length);
        }
      });
    }, 200);
  });

  companionBodyEl.querySelectorAll<HTMLButtonElement>('[data-bg-logs]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = btn.getAttribute('data-bg-logs') || '';
      if (!target) return;
      const res = await callTool<any>('terminal_cb_bg_logs', { target });
      bgLogsView = { target, content: res.content || '', error: res.error };
      renderSessionsPanel();
    });
  });

  companionBodyEl.querySelectorAll<HTMLButtonElement>('[data-bg-stop]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = btn.getAttribute('data-bg-stop') || '';
      if (!target) return;
      await callTool('terminal_cb_stop_bg', { target });
      void refreshCbSessions();
    });
  });

  companionBodyEl.querySelectorAll<HTMLButtonElement>('[data-resume-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sessionId = btn.getAttribute('data-resume-id') || '';
      const cwd = btn.getAttribute('data-resume-cwd') || prefs.lastCwd;
      const title = btn.getAttribute('data-resume-title') || '';
      if (!sessionId) return;
      void createTab('codebuddy', 'default', {
        cwd,
        resumeSessionId: sessionId,
        title: title ? `Resume · ${title.slice(0, 28)}` : undefined,
      });
    });
  });
}

function renderNotesPanel() {
  companionBodyEl.innerHTML = `
    <div class="notes-wrap">
      <div class="section-header">
        <span class="section-title">Scratchpad</span>
        <span class="card-sub" id="notes-status">${escapeHtml(notesSaveStatus || 'Auto-saved')}</span>
      </div>
      <textarea class="textarea-box notes-textarea" id="notes-textarea" placeholder="Jot down notes, command outputs, or reference text...">${escapeHtml(prefs.notes)}</textarea>
      <div class="row-actions">
        <button class="btn btn-sm" id="btn-notes-insert-sel">Insert Selection</button>
        <button class="btn btn-sm" id="btn-notes-copy">Copy All</button>
      </div>
    </div>
  `;

  const ta = document.getElementById('notes-textarea') as HTMLTextAreaElement | null;
  const statusEl = document.getElementById('notes-status') as HTMLSpanElement | null;

  ta?.addEventListener('input', () => {
    prefs.notes = ta.value;
    notesSaveStatus = 'Saving...';
    if (statusEl) statusEl.textContent = notesSaveStatus;
    if (notesSaveTimer) window.clearTimeout(notesSaveTimer);
    notesSaveTimer = window.setTimeout(async () => {
      await callTool('terminal_set_prefs', { notes: prefs.notes });
      notesSaveStatus = 'Saved';
      const curStatus = document.getElementById('notes-status');
      if (curStatus) curStatus.textContent = notesSaveStatus;
    }, 400);
  });

  document.getElementById('btn-notes-insert-sel')?.addEventListener('click', () => {
    if (!ta) return;
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    const text = end > start ? ta.value.slice(start, end) : ta.value;
    insertIntoActiveTerminal(text);
  });

  document.getElementById('btn-notes-copy')?.addEventListener('click', () => {
    void copyText(prefs.notes);
    if (statusEl) statusEl.textContent = 'Copied';
  });
}

function hydrateBootstrap(data: BootstrapPayload) {
  if (!data || typeof data !== 'object') return;
  const wasInitialized = initialized;
  initialized = true;
  sessions = Array.isArray(data.sessions) ? data.sessions : [];
  if (data.prefs) prefs = { ...prefs, ...data.prefs };
  if (Array.isArray(data.presets)) presets = data.presets;
  if (data.ws) wsInfo = data.ws;

  renderCwdLabel();
  renderThemeButton();
  applyAllThemes();
  renderCompanionTabs();
  renderCompanionBody();
  applySplitLayout();

  for (const s of sessions) {
    ensureTermInstance(s);
  }
  disposeMissingTerms();

  const targetId =
    data.activeSessionId && sessions.some((s) => s.id === data.activeSessionId)
      ? data.activeSessionId
      : sessions[0]?.id || null;

  if (wasInitialized) {
    selectSession(targetId, { skipPrefs: true, skipSuggestions: true });
    connectWebSocket();
    return;
  }

  selectSession(targetId, { skipAttach: true, skipPrefs: true, skipSuggestions: true });
  connectWebSocket();

  window.setTimeout(() => {
    if (prefs.rightTab === 'files') void refreshFilesList();
    else if (prefs.rightTab === 'sessions') void refreshCbSessions();
    else if (prefs.rightTab === 'prompt') {
      void refreshRecentPrompts();
      void refreshCmdSuggestions(true);
    }
  }, 80);
}

// ---------- Splitter Drag & Responsive Auto-Collapse ----------

let draggingSplit = false;
splitterEl.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  draggingSplit = true;
  splitterEl.classList.add('dragging');
  splitterEl.setPointerCapture(e.pointerId);
});

splitterEl.addEventListener('pointermove', (e) => {
  if (!draggingSplit) return;
  const rect = workspaceEl.getBoundingClientRect();
  if (rect.width <= 0) return;
  const ratio = Math.max(0.45, Math.min(0.80, (e.clientX - rect.left) / rect.width));
  prefs.splitRatio = ratio;
  applySplitLayout();
});

const endDrag = () => {
  if (!draggingSplit) return;
  draggingSplit = false;
  splitterEl.classList.remove('dragging');
  void callTool('terminal_set_prefs', { splitRatio: prefs.splitRatio });
};
splitterEl.addEventListener('pointerup', endDrag);
splitterEl.addEventListener('pointercancel', endDrag);

let wasMobileView = isMobileViewport();
window.addEventListener('resize', () => {
  const nextAuto = window.innerWidth < 900;
  const nowMobileView = isMobileViewport();
  if (nextAuto !== autoCollapsed || nowMobileView !== wasMobileView) {
    autoCollapsed = nextAuto;
    wasMobileView = nowMobileView;
    if (!nowMobileView) mobileCompanionOpen = false;
    applySplitLayout();
  }
});

companionBackdropEl?.addEventListener('click', () => {
  mobileCompanionOpen = false;
  applySplitLayout();
});

btnCloseCompanionEl?.addEventListener('click', () => {
  mobileCompanionOpen = false;
  applySplitLayout();
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && isMobileViewport() && mobileCompanionOpen) {
    mobileCompanionOpen = false;
    applySplitLayout();
  }
});

mobileKeybarEl?.addEventListener('pointerdown', (e) => {
  const btn = (e.target as HTMLElement | null)?.closest('.mkey') as HTMLButtonElement | null;
  if (!btn) return;
  e.preventDefault();
  if (btn.id === 'mkey-ctrl') {
    ctrlArmed = !ctrlArmed;
    btn.classList.toggle('is-armed', ctrlArmed);
    return;
  }
  if (btn.id === 'mkey-paste') {
    void (async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text) insertIntoActiveTerminal(text);
      } catch {
        // Ignore clipboard permission errors on restricted contexts
      }
    })();
    return;
  }
  const seq = btn.dataset.seq;
  if (seq && activeSessionId) {
    if (ctrlArmed) {
      ctrlArmed = false;
      mkeyCtrlEl?.classList.remove('is-armed');
    }
    sendPtyInput(activeSessionId, new TextEncoder().encode(seq));
    terms.get(activeSessionId)?.term.focus();
  }
});

if (window.visualViewport) {
  let vvTimer: number | null = null;
  const updateVisualViewport = () => {
    const vv = window.visualViewport;
    if (!vv) return;
    document.documentElement.style.setProperty('--app-vh', `${vv.height}px`);
    if (vvTimer !== null) window.clearTimeout(vvTimer);
    vvTimer = window.setTimeout(() => {
      fitActiveTerminal();
    }, 60);
  };
  window.visualViewport.addEventListener('resize', updateVisualViewport);
  window.visualViewport.addEventListener('scroll', updateVisualViewport);
}

window.addEventListener('keydown', (e) => {
  if (!e.metaKey || e.ctrlKey || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key === 'b') {
    e.preventDefault();
    toggleRightPanel();
  } else if (key === 'f') {
    e.preventDefault();
    openTermSearch();
  } else if (e.shiftKey && key === 'n') {
    e.preventDefault();
    void saveSelectionToNotes();
  } else if (e.key === '=' || e.key === '+') {
    e.preventDefault();
    setTermFontSize((prefs.termFontSize || 13.5) + 0.5);
  } else if (e.key === '-') {
    e.preventDefault();
    setTermFontSize((prefs.termFontSize || 13.5) - 0.5);
  } else if (e.key === '0') {
    e.preventDefault();
    setTermFontSize(13.5);
  }
});

// Search bar events
termSearchInputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    closeTermSearch();
    return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    const inst = activeSessionId ? terms.get(activeSessionId) : null;
    if (!inst || !termSearchInputEl.value) return;
    if (e.shiftKey) inst.search.findPrevious(termSearchInputEl.value);
    else inst.search.findNext(termSearchInputEl.value);
  }
});

termSearchInputEl.addEventListener('input', () => {
  const inst = activeSessionId ? terms.get(activeSessionId) : null;
  if (!inst || !termSearchInputEl.value) return;
  inst.search.findNext(termSearchInputEl.value);
});

document.getElementById('term-search-prev')?.addEventListener('click', () => {
  const inst = activeSessionId ? terms.get(activeSessionId) : null;
  if (inst && termSearchInputEl.value) inst.search.findPrevious(termSearchInputEl.value);
});
document.getElementById('term-search-next')?.addEventListener('click', () => {
  const inst = activeSessionId ? terms.get(activeSessionId) : null;
  if (inst && termSearchInputEl.value) inst.search.findNext(termSearchInputEl.value);
});
document.getElementById('term-search-close')?.addEventListener('click', () => closeTermSearch());

btnSaveSelectionEl.addEventListener('click', () => {
  void saveSelectionToNotes();
});

btnInterruptEl.addEventListener('click', () => {
  if (!activeSessionId) return;
  sendPtyInput(activeSessionId, new Uint8Array([3]));
  terms.get(activeSessionId)?.term.focus();
});

window.setInterval(() => {
  if (initialized && document.visibilityState === 'visible') {
    void refreshCmdSuggestions();
  }
}, 3500);

window.setInterval(() => {
  if (initialized && document.visibilityState === 'visible') {
    const needReconnect = !ws || ws.readyState !== WebSocket.OPEN;
    void syncSessionsStatus({ reconnectWs: needReconnect, force: true });
  }
}, 15000);

document.addEventListener('visibilitychange', () => {
  if (initialized && document.visibilityState === 'visible') {
    void syncSessionsStatus({ reconnectWs: true, force: true });
  }
});

window.addEventListener('focus', () => {
  if (initialized) {
    void syncSessionsStatus({ reconnectWs: true });
  }
});

// Companion tabs click
companionTabsEl.querySelectorAll<HTMLButtonElement>('.ctab').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.getAttribute('data-rtab') as RightTab | null;
    if (tab && tab !== prefs.rightTab) setRightTab(tab);
  });
});

// Topbar button handlers
btnToggleRightEl.addEventListener('click', () => {
  closePopovers();
  toggleRightPanel();
});

btnNewZshEl.addEventListener('click', () => {
  closePopovers();
  void createTab('zsh');
});

btnCbMainEl.addEventListener('click', () => {
  closePopovers();
  void createTab('codebuddy', 'default');
});

btnCbCaretEl.addEventListener('click', (e) => {
  e.stopPropagation();
  const next = openPopover === 'cb' ? null : 'cb';
  closePopovers();
  if (next === 'cb') {
    openPopover = 'cb';
    renderCbPopover();
    cbPopoverEl.classList.remove('hidden');
  }
});

btnCwdEl.addEventListener('click', (e) => {
  e.stopPropagation();
  const next = openPopover === 'cwd' ? null : 'cwd';
  closePopovers();
  if (next === 'cwd') {
    openPopover = 'cwd';
    cwdError = '';
    renderCwdPopover();
    cwdPopoverEl.classList.remove('hidden');
  }
});

btnThemeEl.addEventListener('click', async () => {
  closePopovers();
  const order: ThemeMode[] = ['auto', 'dark', 'light'];
  const next = order[(order.indexOf(prefs.themeMode) + 1) % order.length];
  prefs.themeMode = next;
  applyAllThemes();
  await callTool('terminal_set_prefs', { themeMode: next });
});

document.getElementById('btn-restart')?.addEventListener('click', () => void restartActiveTab());
document.getElementById('btn-close-exited')?.addEventListener('click', () => {
  if (activeSessionId) void closeTab(activeSessionId);
});
document.getElementById('empty-new-zsh')?.addEventListener('click', () => void createTab('zsh'));
document
  .getElementById('empty-new-cb')
  ?.addEventListener('click', () => void createTab('codebuddy', 'default'));

document.addEventListener('click', (e) => {
  if (!openPopover) return;
  const target = e.target as HTMLElement;
  if (!target.closest('.popover-anchor')) closePopovers();
});

let resizeTimer: number | null = null;
const resizeObserver = new ResizeObserver(() => {
  if (resizeTimer !== null) window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    fitActiveTerminal();
  }, 50);
});
resizeObserver.observe(termHostEl);

// Register MCP App handlers BEFORE connect()
app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    hydrateBootstrap(result.structuredContent as unknown as BootstrapPayload);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme === 'dark' || ctx.theme === 'light') {
    hasExplicitHostTheme = true;
    hostTheme = ctx.theme;
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  requestAnimationFrame(() => applyAllThemes());
};

sysDarkMq?.addEventListener('change', (ev) => {
  if (!hasExplicitHostTheme) {
    hostTheme = ev.matches ? 'dark' : 'light';
    applyDocumentTheme(hostTheme);
    applyAllThemes();
  }
});

void (async () => {
  applyDocumentTheme(hostTheme);
  applyAllThemes();
  await app.connect();
  const initialCtx = app.getHostContext();
  if (initialCtx?.theme === 'dark' || initialCtx?.theme === 'light') {
    hasExplicitHostTheme = true;
    hostTheme = initialCtx.theme;
    applyDocumentTheme(initialCtx.theme);
  }
  if (initialCtx?.styles?.variables) {
    applyHostStyleVariables(initialCtx.styles.variables);
  }
  applyAllThemes();

  window.setTimeout(async () => {
    if (!initialized) {
      const boot = await callTool<BootstrapPayload>('terminal_bootstrap');
      hydrateBootstrap(boot);
    }
  }, 300);
})();
