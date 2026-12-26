// Each command reuses the original MCP line. An atomic rename publishes it to
// the host, even when several CLI subprocesses use the same lead turn.
import { existsSync, readFileSync, renameSync, unlinkSync, watch, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'

const dir = process.argv[2]!
async function main() {
  let reply = '',
    ready: () => void = () => {}
  const changes = watch(dir, (_, name) => {
    if (!existsSync(dir)) process.exit()
    if (name === reply || (!name && existsSync(join(dir, reply)))) ready()
  })
  try {
    for await (const line of createInterface({ input: process.stdin })) {
      const id = randomUUID()
      const path = join(dir, id)
      reply = id + '.reply'
      const pending = new Promise<void>((resolve) => {
        ready = resolve
      })
      writeFileSync(path, line)
      renameSync(path, path + '.request')
      const timeout = setTimeout(() => process.exit(1), 15000)
      await pending
      clearTimeout(timeout)
      const response = readFileSync(path + '.reply', 'utf8')
      unlinkSync(path + '.reply')
      if (response) process.stdout.write(response + '\n')
    }
  } finally {
    changes.close()
  }
}
void main().catch(() => {
  process.exitCode = 1
})
