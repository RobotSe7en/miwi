import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DraftVault, type SafeStorage } from '../src/desktop/drafts.ts'

let dir: string, file: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wim-drafts-'))
  file = join(dir, 'drafts.bin')
})
afterEach(() => rmSync(dir, {recursive:true, force:true}))
const data = { ['home\0coder']: {text:'最后一字', quote:{entryId:'reply',version:2,part:'result',text:'片段'}, recipientVersion:0} }
const storage: SafeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptStringAsync: async value => Buffer.from(value).reverse(),
  decryptStringAsync: async bytes => ({result:bytes.reverse().toString()}),
}

test('仅写受限密文，重开后可读，清空后删除', async () => {
  const vault = new DraftVault(file, storage)
  expect(await vault.save(1,data)).toEqual({saved:true})
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(readFileSync(file).includes('最后一字')).toBe(false)
  expect(await new DraftVault(file, storage).load()).toEqual({data,failed:false})
  expect(await vault.save(2,{})).toEqual({saved:true})
  expect(readdirSync(dir)).toEqual([])
})
test.each([
  { isAsyncEncryptionAvailable: async () => false },
  { getSelectedStorageBackend: () => 'basic_text' },
  { getSelectedStorageBackend: () => 'unknown' },
  { encryptStringAsync: async () => { throw Error('cancel') } },
  { encryptStringAsync: async (value:string) => Buffer.from(value) },
])('拒绝不安全后端、取消与明文 %#', async change => {
  const vault = new DraftVault(file, {...storage,...change})
  expect(await vault.save(1,data)).toEqual({saved:false})
  expect(readdirSync(dir)).toEqual([])
})
test.each([JSON.stringify(data), 'broken', {text:'a',quote:{id:'b',version:1,result:'泄漏'}},
  {text:'c',home:'path'}, {text:'@a b',mentions:[{memberId:'a',start:3,end:9,version:0}]},
  {text:'@a b',mentions:[{memberId:'a',start:3,end:1,version:0}]}, {text:4}, {text:'d',recipientVersion:-1}])('损坏或多余字段不可恢复 %#', async payload => {
  writeFileSync(file, typeof payload === 'string' ? payload :
    await storage.encryptStringAsync(JSON.stringify({['home\0coder']:payload})))
  const vault = new DraftVault(file, storage)
  expect(await vault.load()).toEqual({data:{},failed:true})
  expect((await vault.save(1, {['home\0coder']:{text:'x',path:'bad'}})).saved).toBe(false)
})
test('加密尚未完成时清空，迟到和乱序请求都不能复活旧稿', async () => {
  let finish!: (bytes:Buffer) => void
  const slow = new Promise<Buffer>(resolve => { finish = resolve })
  const encryptStringAsync = vi.fn(() => slow)
  const vault = new DraftVault(file, {...storage,encryptStringAsync})
  const old = vault.save(2,data)
  await vi.waitFor(() => expect(encryptStringAsync).toHaveBeenCalled())
  expect((await vault.save(3,{})).saved).toBe(true)
  finish(Buffer.from('old'))
  expect((await old).saved).toBe(false)
  expect((await vault.save(1,data)).saved).toBe(false)
  expect(readdirSync(dir)).toEqual([])
})

test('空白、解锁失败与重试成功分开处理，期间不覆盖或删除原文件', async () => {
  let available = true
  const vault = new DraftVault(file,{...storage,isAsyncEncryptionAvailable:async () => available})
  expect(await vault.load()).toEqual({data:{},failed:false})
  expect((await vault.save(1,data)).saved).toBe(true)
  const before = readFileSync(file)
  available = false
  expect(await vault.load()).toEqual({data:{},failed:true})
  available = true
  expect((await vault.save(2,{})).saved).toBe(false)
  expect((await vault.save(3,{['home\0other']:{text:'另写'}})).saved).toBe(false)
  expect(readFileSync(file)).toEqual(before)
  expect(await vault.load()).toEqual({data,failed:false})
  expect((await vault.save(4,{})).saved).toBe(true)
})

test('解密阶段的取消或文件错误都不能误判为没有草稿', async () => {
  writeFileSync(file,'protected')
  const vault = new DraftVault(file,{...storage, decryptStringAsync:async () => {
    throw Object.assign(Error('cancel'),{code:'ENOENT'})
  }})
  expect(await vault.load()).toEqual({data:{},failed:true})
  expect((await vault.save(1,{})).saved).toBe(false)
  expect(readFileSync(file,'utf8')).toBe('protected')
})
