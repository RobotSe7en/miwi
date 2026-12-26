// Relay MCP lines as bytes. No message files, directory watchers or polling.
import { readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'

const [port, key] = readFileSync(join(process.argv[2]!, 'endpoint'), 'utf8').split('\n')
const host = createConnection(Number(port), '127.0.0.1')
host.once('error', () => {
  process.exitCode = 1
})
host.once('close', () => process.stdin.destroy())
host.write(key + '\n')
process.stdin.pipe(host).pipe(process.stdout)
