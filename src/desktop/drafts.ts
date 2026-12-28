import { randomUUID } from 'node:crypto'
import { renameSync, unlinkSync } from 'node:fs'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { storedDraftsSchema, type StoredDrafts } from '../app/requests.ts'

export interface SafeStorage {
  isAsyncEncryptionAvailable(): Promise<boolean>
  getSelectedStorageBackend?(): string
  encryptStringAsync(text: string): Promise<Buffer>
  decryptStringAsync(bytes: Buffer): Promise<{ result: string }>
}

export class DraftVault {
  private latest = 0
  private unreadable = false
  private readonly file: string
  private readonly storage: SafeStorage

  constructor(file: string, storage: SafeStorage) {
    this.file = file
    this.storage = storage
  }

  get sequence() { return this.latest }

  private async available() {
    if (!await this.storage.isAsyncEncryptionAvailable()) return false
    const backend = this.storage.getSelectedStorageBackend?.()
    return backend === undefined || ['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(backend)
  }

  async load(): Promise<{ data: StoredDrafts; failed: boolean }> {
    let bytes: Buffer
    try {
      bytes = await readFile(this.file)
    } catch (error) {
      this.unreadable = (error as NodeJS.ErrnoException).code !== 'ENOENT'
      return { data: {}, failed: this.unreadable }
    }
    try {
      if (!await this.available()) throw Error()
      const { result } = await this.storage.decryptStringAsync(bytes)
      const data = storedDraftsSchema.parse(JSON.parse(result))
      this.unreadable = false
      return { data, failed: false }
    } catch {
      this.unreadable = true
      return { data: {}, failed: true }
    }
  }

  async save(seq: number, input: unknown) {
    if (!Number.isSafeInteger(seq) || seq <= this.latest || this.unreadable) return { saved:false }
    this.latest = seq
    const parsed = storedDraftsSchema.safeParse(input)
    if (!parsed.success) return { saved:false }
    let temp: string | undefined
    try {
      if (!await this.available() || seq !== this.latest || this.unreadable) return { saved:false }
      if (!Object.keys(parsed.data).length) {
        try { unlinkSync(this.file) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
        return { saved:true }
      }
      const text = JSON.stringify(parsed.data)
      const bytes = await this.storage.encryptStringAsync(text)
      if (seq !== this.latest || !bytes.length || bytes.equals(Buffer.from(text))) return { saved:false }
      temp = this.file + '.' + randomUUID()
      await writeFile(temp, bytes, {mode:0o600, flag:'wx'})
      if (seq !== this.latest || this.unreadable) return { saved:false }
      // No await between the sequence check and commit.
      renameSync(temp, this.file)
      temp = undefined
      return { saved:true }
    } catch {
      return { saved:false }
    } finally {
      if (temp) await unlink(temp).catch(() => {})
    }
  }
}
