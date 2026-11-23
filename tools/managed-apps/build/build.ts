import { build, type Plugin } from 'esbuild'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const GENERATED_IMPORTS = new Set([
  'react', 'react/jsx-runtime', 'react/jsx-dev-runtime',
  '@microsoft/managed-apps/auth', '@microsoft/managed-apps/app', './styles.css',
])

export function isGeneratedImportAllowed(path: string): boolean {
  return GENERATED_IMPORTS.has(path)
}

function within(directory: string, path: string) {
  const value = relative(directory, path)
  return value !== '..' && !value.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(value)
}

export function sourceBoundary(source: string, modules: string): Plugin {
  return {
    name: 'fixed-source-boundary',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, async args => {
        if (args.pluginData?.resolvedByBoundary) return undefined
        const generated = within(source, args.importer)
        if (generated && !isGeneratedImportAllowed(args.path)) {
          return { errors: [{ text: 'Unsupported generated import' }] }
        }
        if (args.kind === 'url-token' || (args.kind === 'import-rule' && args.path !== './styles.css')) {
          return { errors: [{ text: 'External CSS resources are not supported' }] }
        }
        const path = generated && args.path === './styles.css'
          ? join(source, 'styles.css') : args.path
        const result = await builder.resolve(path, {
          kind: args.kind, resolveDir: generated ? dirname(modules) : args.resolveDir,
          importer: args.importer, pluginData: { resolvedByBoundary: true },
        })
        if (result.errors.length) return result
        if (result.external || !result.path) return { errors: [{ text: 'External imports are not supported' }] }
        const actual = await realpath(result.path)
        if (actual !== join(source, 'App.tsx') && actual !== join(source, 'styles.css')
          && !within(modules, actual)) {
          return { errors: [{ text: 'Import is outside the fixed build boundary' }] }
        }
        return { path: actual }
      })
    },
  }
}

const ENTRY = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { getUser } from '@microsoft/managed-apps/auth';
import App from '/source/App.tsx';
import '/source/styles.css';
const root = createRoot(document.getElementById('root'));
getUser().then(user => root.render(<App user={{
  fullName: user.fullName, objectId: user.objectId, tenantId: user.tenantId
}} />)).catch(() => root.render(<main><h1>Sign-in required</h1><p>Reopen this app from Managed Apps.</p></main>));
`

export async function buildApp(
  source = '/source', output = '/output', modules = '/opt/builder/node_modules',
) {
  const app = join(source, 'App.tsx')
  const css = join(source, 'styles.css')
  for (const [path, limit] of [[app, 480_000], [css, 160_000]] as const) {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) throw new Error('Invalid build source')
  }
  // Reject dynamic loading that esbuild deliberately leaves unresolved at runtime.
  const sourceText = await readFile(app, 'utf8')
  if (/\b(?:import|require)(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*(?:\r?\n|$))*\(/.test(sourceText)) {
    throw new Error('Dynamic imports are not supported')
  }
  await build({
    stdin: {
      contents: ENTRY.replaceAll('/source/', `${source.replaceAll('\\', '/')}/`),
      loader: 'tsx', resolveDir: dirname(modules), sourcefile: 'portal-entry.tsx',
    },
    outfile: join(output, 'app.js'), bundle: true, format: 'esm', platform: 'browser',
    target: 'es2022', jsx: 'automatic', minify: true, sourcemap: false, logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [sourceBoundary(source, modules)],
  })
  await writeFile(join(output, 'index.html'),
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Managed App</title><link rel="stylesheet" href="./app.css"></head><body><div id="root"></div><script type="module" src="./app.js"></script></body></html>')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077)
  buildApp().catch(() => {
    process.stderr.write('Managed app build failed.\n')
    process.exitCode = 1
  })
}
