import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { CODEBUDDY_PRESETS, PtyManager } from './pty_manager.mjs';
import { WsBridge } from './ws_bridge.mjs';
import {
  getCodeBuddyBgLogs,
  getCommandSuggestions,
  listCodeBuddySessions,
  listFiles,
  readFileDiff,
  readFilePreview,
  readRecentPrompts,
  revealInFinder,
  stopCodeBuddyBg,
} from './companion.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..');
const APP_URI = 'ui://terminal/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

function parseDataDirArg() {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (val) return val;
    }
  }
  return join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'terminal');
}

function resolveAppHtmlPath() {
  const override = process.env.TERMINAL_APP_HTML;
  if (override && existsSync(override)) return override;
  return join(PLUGIN_ROOT, 'dist', 'app.html');
}

const dataDir = parseDataDirArg();
const ptyManager = new PtyManager(dataDir);
const wsBridge = new WsBridge(ptyManager);
await wsBridge.start();

function buildBootstrapPayload() {
  const sessions = ptyManager.listSessions();
  const prefs = ptyManager.getPrefsPayload();
  let activeSessionId = prefs.activeSessionId;
  if (!activeSessionId || !sessions.some((s) => s.id === activeSessionId)) {
    activeSessionId = sessions.length ? sessions[0].id : null;
  }
  return {
    sessions,
    activeSessionId,
    prefs,
    presets: CODEBUDDY_PRESETS,
    ws: {
      url: wsBridge.url,
      token: wsBridge.token,
    },
  };
}

function buildResourceMeta() {
  return {
    ui: {
      prefersBorder: false,
      csp: {
        connectDomains: [wsBridge.url],
      },
    },
  };
}

const TOOLS = [
  {
    name: 'open_terminal',
    title: 'Terminal',
    description:
      'Open the native full-page interactive Terminal view for running zsh shells and interactive CodeBuddy CLI sessions.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: {
          type: 'string',
          description: 'Optional initial working directory for a new session.',
        },
        preset: {
          type: 'string',
          enum: ['default', 'continue', 'plan', 'acceptEdits'],
          description: 'Optional CodeBuddy CLI preset to launch immediately.',
        },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [{ type: 'global', title: 'Terminal' }],
      },
    },
  },
  {
    name: 'terminal_bootstrap',
    title: 'Bootstrap Terminal State',
    description: 'App-only tool to fetch active sessions, preferences, and WebSocket details.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_list',
    title: 'List Terminal Sessions',
    description: 'App-only tool to fetch live reconciled terminal session statuses without creating new sessions.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_create',
    title: 'Create Terminal Session',
    description: 'App-only tool to spawn a new zsh or CodeBuddy PTY session.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['zsh', 'codebuddy'] },
        preset: { type: 'string', enum: ['default', 'continue', 'plan', 'acceptEdits'] },
        cwd: { type: 'string' },
        cols: { type: 'number' },
        rows: { type: 'number' },
        title: { type: 'string' },
        resumeSessionId: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_close',
    title: 'Close Terminal Session',
    description: 'App-only tool to close and terminate a PTY session.',
    inputSchema: {
      type: 'object',
      properties: { sessionId: { type: 'string' } },
      required: ['sessionId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_restart',
    title: 'Restart Terminal Session',
    description: 'App-only tool to restart a PTY session.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        cols: { type: 'number' },
        rows: { type: 'number' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_rename',
    title: 'Rename Terminal Session',
    description: 'App-only tool to rename a terminal tab.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        title: { type: 'string' },
      },
      required: ['sessionId', 'title'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_set_prefs',
    title: 'Update Terminal Preferences',
    description: 'App-only tool to update layout, theme, snippets, notes, or validate/save cwd.',
    inputSchema: {
      type: 'object',
      properties: {
        themeMode: { type: 'string', enum: ['auto', 'dark', 'light'] },
        activeSessionId: { type: ['string', 'null'] },
        cwd: { type: 'string' },
        validatePath: { type: 'string' },
        splitRatio: { type: 'number' },
        rightCollapsed: { type: 'boolean' },
        rightTab: { type: 'string', enum: ['prompt', 'files', 'sessions', 'notes'] },
        snippets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              content: { type: 'string' },
              updatedAtMs: { type: 'number' },
            },
            required: ['id', 'title', 'content'],
            additionalProperties: false,
          },
        },
        notes: { type: 'string' },
        termFontSize: { type: 'number' },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_replay',
    title: 'Replay Terminal Buffer',
    description: 'App-only tool to fetch the 256 KiB ring buffer replay for a session.',
    inputSchema: {
      type: 'object',
      properties: { sessionId: { type: 'string' } },
      required: ['sessionId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_poll',
    title: 'Poll Terminal Output',
    description: 'App-only long-poll fallback for terminal output.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        cursor: { type: 'number' },
        waitMs: { type: 'number' },
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_write',
    title: 'Write Terminal Input',
    description: 'App-only fallback to write input bytes to a PTY session.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        data: { type: 'string' },
        encoding: { type: 'string', enum: ['base64', 'utf8'] },
      },
      required: ['sessionId', 'data'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_resize',
    title: 'Resize Terminal PTY',
    description: 'App-only fallback to resize a PTY session.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        cols: { type: 'number' },
        rows: { type: 'number' },
      },
      required: ['sessionId', 'cols', 'rows'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_files_list',
    title: 'List Directory Files',
    description: 'App-only tool to list files, recent edits, and git status for the Files companion panel.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string' },
        mode: { type: 'string', enum: ['all', 'recent', 'git'] },
        showHidden: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_file_read',
    title: 'Read File Preview',
    description: 'App-only tool to read a bounded read-only file preview for the Files companion panel.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
      },
      required: ['filePath'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_cb_sessions',
    title: 'List CodeBuddy Sessions',
    description: 'App-only tool to list live/history CodeBuddy sessions and recent prompts.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_cb_bg_logs',
    title: 'Get CodeBuddy Background Logs',
    description: 'App-only tool to read logs for a CodeBuddy background job.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_cb_stop_bg',
    title: 'Stop CodeBuddy Background Job',
    description: 'App-only tool to stop a CodeBuddy background job.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_cmd_suggestions',
    title: 'Get Smart Command Suggestions',
    description: 'App-only tool to get context-aware shell and CodeBuddy CLI command suggestions.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        cwd: { type: 'string' },
        modeOverride: { type: 'string', enum: ['auto', 'shell', 'codebuddy'] },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_file_diff',
    title: 'Get File Git Diff',
    description: 'App-only tool to compute git diff for a file in the current repository.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string' },
        filePath: { type: 'string' },
      },
      required: ['filePath'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_reveal_finder',
    title: 'Reveal Path in Finder',
    description: 'App-only tool to reveal a file or directory in macOS Finder.',
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: { type: 'string' },
      },
      required: ['targetPath'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'terminal_recent_prompts',
    title: 'Get Recent Prompts',
    description: 'App-only lightweight tool to read recent prompts from history.jsonl.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: { ui: { visibility: ['app'] } },
  },
];

const server = new Server(
  { name: 'terminal', version: '1.0.0' },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Terminal',
      description: 'Native interactive terminal for Antigravity',
      mimeType: APP_MIME,
      _meta: buildResourceMeta(),
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${request.params.uri}`);
  }
  const htmlPath = resolveAppHtmlPath();
  if (!existsSync(htmlPath)) {
    throw new Error(`Built UI bundle not found at ${htmlPath}. Run "npm run build:ui".`);
  }
  const html = readFileSync(htmlPath, 'utf-8');
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: html,
        _meta: buildResourceMeta(),
      },
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: rawArgs } = request.params;
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  try {
    if (name === 'open_terminal') {
      if (typeof args.preset === 'string') {
        ptyManager.createSession({
          kind: 'codebuddy',
          preset: args.preset,
          cwd: args.cwd,
        });
      } else if (ptyManager.listSessions().length === 0) {
        ptyManager.createSession({
          kind: 'zsh',
          cwd: args.cwd,
        });
      }
      const payload = buildBootstrapPayload();
      return {
        content: [
          {
            type: 'text',
            text: `Terminal ready (${payload.sessions.length} session${payload.sessions.length === 1 ? '' : 's'}).`,
          },
        ],
        structuredContent: payload,
      };
    }

    if (name === 'terminal_bootstrap') {
      if (ptyManager.listSessions().length === 0) {
        ptyManager.createSession({ kind: 'zsh' });
      }
      const payload = buildBootstrapPayload();
      return {
        content: [{ type: 'text', text: `Loaded ${payload.sessions.length} sessions.` }],
        structuredContent: payload,
      };
    }

    if (name === 'terminal_list') {
      const list = ptyManager.listSessions();
      return {
        content: [{ type: 'text', text: `Listed ${list.length} sessions.` }],
        structuredContent: {
          sessions: list,
          ws: { url: wsBridge.url, token: wsBridge.token },
        },
      };
    }

    if (name === 'terminal_create') {
      const session = ptyManager.createSession(args);
      return {
        content: [{ type: 'text', text: `Created ${session.id}` }],
        structuredContent: {
          session,
          sessions: ptyManager.listSessions(),
          prefs: ptyManager.getPrefsPayload(),
        },
      };
    }

    if (name === 'terminal_close') {
      const res = ptyManager.closeSession(args.sessionId);
      return {
        content: [{ type: 'text', text: `Closed ${args.sessionId}` }],
        structuredContent: res,
      };
    }

    if (name === 'terminal_restart') {
      const session = ptyManager.restartSession(args.sessionId, args);
      return {
        content: [{ type: 'text', text: `Restarted ${args.sessionId}` }],
        structuredContent: {
          session,
          sessions: ptyManager.listSessions(),
        },
      };
    }

    if (name === 'terminal_rename') {
      const session = ptyManager.renameSession(args.sessionId, args.title);
      return {
        content: [{ type: 'text', text: `Renamed ${args.sessionId}` }],
        structuredContent: {
          session,
          sessions: ptyManager.listSessions(),
        },
      };
    }

    if (name === 'terminal_set_prefs') {
      const res = ptyManager.setPrefs(args);
      return {
        content: [{ type: 'text', text: res.ok ? 'Updated prefs' : res.error || 'Invalid path' }],
        structuredContent: res,
      };
    }

    if (name === 'terminal_replay') {
      const replay = ptyManager.getReplay(args.sessionId);
      return {
        content: [{ type: 'text', text: `Replay ${replay.seq}` }],
        structuredContent: replay,
      };
    }

    if (name === 'terminal_poll') {
      const polled = await ptyManager.poll(args.sessionId, args.cursor || 0, args.waitMs ?? 250);
      return {
        content: [{ type: 'text', text: `Poll ${polled.seq}` }],
        structuredContent: polled,
      };
    }

    if (name === 'terminal_write') {
      const res = ptyManager.write(args.sessionId, args.data, args.encoding || 'base64');
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: res,
      };
    }

    if (name === 'terminal_resize') {
      const res = ptyManager.resize(args.sessionId, args.cols, args.rows);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: res,
      };
    }

    if (name === 'terminal_files_list') {
      const res = await listFiles(args);
      return {
        content: [{ type: 'text', text: res.ok ? `Listed ${res.entries.length} entries` : res.error }],
        structuredContent: res,
      };
    }

    if (name === 'terminal_file_read') {
      const res = readFilePreview(args);
      return {
        content: [{ type: 'text', text: res.ok ? `Read ${res.name}` : res.error }],
        structuredContent: res,
      };
    }

    if (name === 'terminal_cb_sessions') {
      const res = await listCodeBuddySessions({
        codebuddyBin: ptyManager.codebuddyBin,
        query: args.query,
      });
      return {
        content: [
          {
            type: 'text',
            text: `Sessions: ${res.live.length} live, ${res.history.length} history`,
          },
        ],
        structuredContent: res,
      };
    }

    if (name === 'terminal_cb_bg_logs') {
      const res = await getCodeBuddyBgLogs({
        codebuddyBin: ptyManager.codebuddyBin,
        target: args.target,
      });
      return {
        content: [{ type: 'text', text: res.ok ? 'Loaded logs' : res.error }],
        structuredContent: res,
      };
    }

    if (name === 'terminal_cb_stop_bg') {
      const res = await stopCodeBuddyBg({
        codebuddyBin: ptyManager.codebuddyBin,
        target: args.target,
      });
      return {
        content: [{ type: 'text', text: res.ok ? 'Stopped job' : res.error }],
        structuredContent: res,
      };
    }

    if (name === 'terminal_cmd_suggestions') {
      const session =
        typeof args.sessionId === 'string' ? ptyManager.sessions.get(args.sessionId) : null;
      const res = await getCommandSuggestions({
        cwd: args.cwd || session?.cwd || ptyManager.prefs.lastCwd,
        sessionKind: session?.kind || 'zsh',
        sessionPid: session?.pid ?? null,
        sessionStatus: session?.status || 'running',
        modeOverride: args.modeOverride || 'auto',
      });
      if (session && res.liveCwd) {
        ptyManager.updateSessionCwd(session.id, res.liveCwd);
      }
      return {
        content: [
          {
            type: 'text',
            text: `Suggested ${res.commands.length} ${res.activeMode} commands`,
          },
        ],
        structuredContent: res,
      };
    }

    if (name === 'terminal_file_diff') {
      const res = await readFileDiff(args);
      return {
        content: [{ type: 'text', text: res.ok ? 'Loaded diff' : res.error }],
        structuredContent: res,
      };
    }

    if (name === 'terminal_reveal_finder') {
      const res = await revealInFinder(args);
      return {
        content: [{ type: 'text', text: res.ok ? 'Revealed in Finder' : res.error }],
        structuredContent: res,
      };
    }

    if (name === 'terminal_recent_prompts') {
      return {
        content: [{ type: 'text', text: 'Loaded recent prompts' }],
        structuredContent: { recentPrompts: readRecentPrompts() },
      };
    }

    return {
      isError: true,
      content: [{ type: 'text', text: `Unknown tool: ${name}` }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
    };
  }
});

async function shutdown() {
  ptyManager.disposeAll();
  await wsBridge.close();
}

process.on('SIGINT', async () => {
  await shutdown();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  await shutdown();
  process.exit(0);
});
process.on('exit', () => {
  ptyManager.disposeAll();
});

const transport = new StdioServerTransport();
await server.connect(transport);
