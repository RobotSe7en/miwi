import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

const script = fileURLToPath(new URL('../scripts/boundaries.mjs', import.meta.url))

function check(files) {
  const cwd = mkdtempSync(join(tmpdir(), 'miwi-imports-'))
  try {
    writeFileSync(
      join(cwd, 'tsconfig.json'),
      `{
      "compilerOptions": { "moduleResolution": "bundler", "paths": { "@/*": ["./src/*"] } }
    }`,
    )
    for (const [name, content] of Object.entries(files)) {
      const path = join(cwd, 'src', name)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
    }
    return spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

test('类型导入和路径别名可指向公开接口，适配器可共享协议代码', () => {
  const result = check({
    'core/tasks/index.ts': 'export type { Task } from "./types"',
    'core/tasks/types.ts': 'export type Task = string',
    'app/public.ts': 'import type { Task } from "@/core/tasks"',
    'ui/main.tsx': 'import "@/app/public"; import "react-dom/client"',
    'harnesses/acp/worker.ts': 'import "../shared/events"',
    'harnesses/shared/events.ts': 'import "node:events"',
  })
  expect(result.status, result.stderr).toBe(0)
})

test('拒绝跨层类型导入、内部路径、互调、系统库和循环依赖', () => {
  const result = check({
    'core/task.ts': 'import "node:fs"; import "react"',
    'core/routing/state.ts': 'export type State = string',
    'app/public.ts': 'import type { State } from "@/core/routing/state"',
    'app/a.ts': 'export * from "./b"',
    'app/b.ts': 'type Unwanted = import("./a").T',
    'app/requests.ts': 'import "zod"',
    'desktop/main.ts': 'import "@/app/requests"',
    'ui/view.tsx': 'import("@/storage/db"); import "@/app/requests"',
    'storage/db.ts': 'export {}',
    'harnesses/acp/worker.ts': 'import "../another/session"',
    'harnesses/another/session.ts': 'export {}',
  })
  expect(result.status).toBe(1)
  for (const message of [
    'node:fs',
    'react',
    'core/routing/state.ts',
    'storage/db.ts',
    'ui/view.tsx:1 → app/requests.ts',
    'harnesses/another/session.ts',
    '循环依赖 app/a.ts → app/b.ts → app/a.ts',
  ]) {
    expect(result.stderr).toContain(message)
  }
})
