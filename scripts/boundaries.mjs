// Use the project's TypeScript resolver, including paths aliases and type-only edges.
import { isBuiltin } from 'node:module'
import { relative, resolve, sep } from 'node:path'
import ts from 'typescript'

const src = resolve('src')
const local = (path) => relative(src, path).split(sep).join('/')
const { options, fileNames } = ts.getParsedCommandLineOfConfigFile(
  resolve('tsconfig.json'),
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      throw Error(String(diagnostic.messageText))
    },
  },
)

const adapters = ['storage', 'harnesses', 'git']
const packages = {
  core: [],
  app: ['zod'],
  ui: ['react', 'react-dom'],
  desktop: ['electron', 'qrcode'],
  host: ['electron'],
  storage: [],
  harnesses: ['zod', '@anthropic-ai/claude-agent-sdk', '@microsoft/copilot-sdk'],
  git: [],
}

function allowsPackage(layer, name, from) {
  // Only the shared reply parser may use the Markdown grammar and its AST types.
  if (from === 'core/message-text.ts')
    return [
      'mdast', 'mdast-util-from-markdown', 'mdast-util-gfm', 'micromark-extension-gfm',
      'micromark-extension-cjk-friendly', 'micromark-extension-cjk-friendly-gfm-strikethrough',
    ].includes(name)
  if (isBuiltin(name)) return ['desktop', 'host', ...adapters].includes(layer)
  return packages[layer].some((pkg) => name === pkg || name.startsWith(pkg + '/'))
}

function allowsSource(from, to) {
  const [layer, unit] = from.split('/')
  const [target, destination] = to.split('/')
  if (target === 'core') {
    const sameUnit = layer === 'core' && unit.replace(/\.ts$/, '') === destination
    return (
      sameUnit || (['core', 'app', 'host'].includes(layer) && /^core\/[^/]+(?:\/index)?\.ts$/.test(to))
    )
  }
  if (layer === 'host') return ['host', 'app', ...adapters].includes(target)
  if (layer === 'harnesses' && target === layer) {
    return unit === destination || destination === 'shared'
  }
  if (layer === target) return true
  if (adapters.includes(layer)) return to === 'app/public.ts' || to === 'app/ports.ts'
  if (layer === 'desktop' && to === 'app/requests.ts') return true
  return ['ui', 'desktop'].includes(layer) && to === 'app/public.ts'
}

const edges = new Map()
const errors = []
const files = fileNames.filter((file) => !local(file).startsWith('../'))
if (!files.length) throw Error('tsconfig 未包含 src 文件')
for (const file of files) {
  const from = local(file)
  const layer = from.split('/')[0]
  if (!Object.hasOwn(packages, layer)) throw Error('未定义依赖规则的目录 ' + layer)
  edges.set(from, [])
  const text = ts.sys.readFile(file)
  const imports = ts.preProcessFile(text, true, true).importedFiles
  for (const { fileName: name, pos } of imports) {
    if (layer === 'ui' && name.endsWith('.css')) continue
    const { resolvedModule } = ts.resolveModuleName(name, file, options, ts.sys)
    const to =
      resolvedModule && !resolvedModule.isExternalLibraryImport
        ? local(resolvedModule.resolvedFileName)
        : null
    if (to) edges.get(from).push(to)
    if (to ? allowsSource(from, to) : allowsPackage(layer, name, from)) continue
    const line = text.slice(0, pos).split('\n').length
    errors.push(`越界依赖 ${from}:${line} → ${to || name}`)
  }
}

const done = new Set()
function visit(file, path = []) {
  if (done.has(file)) return
  if (path.includes(file)) {
    errors.push('循环依赖 ' + [...path.slice(path.indexOf(file)), file].join(' → '))
    return
  }
  for (const next of edges.get(file) ?? []) visit(next, [...path, file])
  done.add(file)
}
for (const file of edges.keys()) visit(file)
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else {
  console.log(`模块依赖检查通过（${files.length} 个文件）`)
}
