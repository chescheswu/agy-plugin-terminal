import { copyFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');
const distDir = join(rootDir, 'dist');

mkdirSync(distDir, { recursive: true });

// 1. Build single-file MCP App UI (dist/app.html)
execFileSync(process.execPath, [join(rootDir, 'ui', 'build.mjs')], {
  cwd: rootDir,
  stdio: 'inherit',
});

// 2. Bundle MCP server into a zero-dependency ESM file (dist/server.mjs)
await esbuild.build({
  entryPoints: [join(rootDir, 'server', 'index.mjs')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['node:*'],
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  outfile: join(distDir, 'server.mjs'),
  minify: false,
});

// 3. The PTY helper is spawned as a separate process and must sit next to the bundle.
copyFileSync(join(rootDir, 'server', 'pty_helper.py'), join(distDir, 'pty_helper.py'));

console.log(`Built ${join(distDir, 'server.mjs')}`);
