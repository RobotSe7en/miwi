import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

const [platform = process.platform, arch = process.arch] = process.argv.slice(2)
if (!['darwin', 'linux'].includes(platform) || !['arm64', 'x64'].includes(arch)) {
  throw new Error('Usage: node scripts/package.mjs <darwin|linux> <arm64|x64>')
}
const root = resolve(import.meta.dirname, '..')
const out = resolve(root, process.env.WIM_OUT || 'release')
const { name, productName, version, description, type, main, devDependencies } = JSON.parse(
  await readFile(join(root, 'package.json'), 'utf8'),
)

function macSigning() {
  if (platform !== 'darwin') return {}
  const {
    APPLE_SIGN_IDENTITY: identity,
    APPLE_ID: appleId,
    APPLE_APP_SPECIFIC_PASSWORD: appleIdPassword,
    APPLE_TEAM_ID: teamId,
    WIM_NOTARIZE,
  } = process.env
  const notarize = WIM_NOTARIZE === '1'
  if (!identity && !notarize) {
    if (process.platform !== 'darwin') return {}
    // The renamed helpers and bundle need new resource seals. Sign local
    // builds inside out without selecting a personal certificate or profile.
    return {
      osxSign: {
        identity: '-',
        identityValidation: false,
        preAutoEntitlements: false,
        preEmbedProvisioningProfile: false,
        optionsForFile: () => ({ timestamp: 'none', hardenedRuntime: false, entitlements: [] }),
        continueOnError: false,
      },
    }
  }
  if (process.platform !== 'darwin' || !identity) {
    throw new Error('Signing requires macOS and APPLE_SIGN_IDENTITY')
  }
  if (notarize && !(appleId && appleIdPassword && teamId)) {
    throw new Error('Notarization requires APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID')
  }
  return {
    osxSign: { identity, continueOnError: false },
    osxNotarize: notarize ? { appleId, appleIdPassword, teamId } : undefined,
  }
}

await mkdir(out, { recursive: true })
const stage = await mkdtemp(join(out, '.stage-'))
try {
  // Build a standalone dependency tree without copying the working directory or pnpm symlinks.
  for (const file of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
    await cp(join(root, file), join(stage, file))
  }
  execFileSync(
    'pnpm',
    [
      'install',
      '--prod',
      '--offline',
      '--frozen-lockfile',
      '--ignore-scripts',
      '--config.node-linker=hoisted',
      '--reporter=append-only',
    ],
    { cwd: stage, stdio: 'inherit' },
  )
  await chmod(stage, 0o755)
  await writeFile(
    join(stage, 'package.json'),
    JSON.stringify({ name, productName, version, description, type, main }),
  )
  await cp(join(root, 'dist'), join(stage, 'dist'), { recursive: true })

  const [folder] = await packager({
    dir: stage,
    out,
    platform,
    arch,
    name: productName,
    appVersion: version,
    appBundleId: 'app.wim.desktop',
    // Linux uses BrowserWindow for its dock icon. Also expose the PNG to launchers.
    icon: platform === 'darwin' ? join(root, 'resources', 'wim.icns') : undefined,
    extraResource: platform === 'linux' ? join(root, 'public', 'icon-512.png') : undefined,
    electronVersion: devDependencies.electron,
    overwrite: true,
    prune: false,
    tmpdir: false,
    // The MCP process runs dist/host/tools.cjs with a separate Node executable.
    asar: false,
    // Vite bundles the UI. Copilot uses the external CLI over stdio, never the native FFI.
    ignore: [
      /^\/pnpm-/,
      /^\/node_modules\/\./,
      /^\/node_modules\/(koffi|@koromix)(\/|$)/,
      /^\/node_modules\/(react|react-dom|scheduler)\/(?!LICENSE)/,
      /\.(map|[cm]?ts)$/,
    ],
    ...macSigning(),
  })
  const archive = join(out, `${productName}-${version}-${platform}-${arch}.zip`)
  await rm(archive, { force: true })
  const mac = platform === 'darwin'
  const entry = mac ? productName + '.app' : basename(folder)
  if (mac && process.platform === 'darwin') {
    execFileSync('codesign', ['--verify', '--deep', '--strict', entry], {
      cwd: folder,
      stdio: 'inherit',
    })
    execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', entry, archive], {
      cwd: folder,
    })
  } else {
    execFileSync('zip', ['-qry', archive, entry], { cwd: mac ? folder : out })
  }
  console.log(archive)
} finally {
  await rm(stage, { recursive: true, force: true })
}
