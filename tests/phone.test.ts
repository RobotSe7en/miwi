import { test, expect } from 'vitest'
import { address, phoneCommand, redact } from '../src/desktop/phone.ts'
import { initialSnapshot } from '../src/app/ports.ts'

test('公网直连仅允许 HTTPS，IPv6 和 IPv4 可分别指定', () => {
  expect(() => address('http://203.0.113.7:41782')).toThrow()
  expect(address('https://[2001:db8::1]:44080').host).toBe('::')
  expect(address('https://203.0.113.7').port).toBe(41782)
  expect(address('http://127.0.0.1:42000').host).toBe('127.0.0.1')
})
test('手机只有被授权项目，不能启动本地程序、清理或操作另一个项目', () => {
  expect(phoneCommand({ type: 'archive', memberId: 'test' }, 'demo')).toBe(false)
  expect(phoneCommand({ type: 'chat', memberId: 'test', text: 'OK', roomId: 'demo' }, 'demo')).toBe(true)
  expect(phoneCommand({ type: 'chat', memberId: 'test', text: 'OK', roomId: 'second' }, 'demo')).toBe(
    false,
  )
  expect(phoneCommand({ type: 'apply', roomId: 'demo', entryId: 'e', version: 1 }, 'demo')).toBe(false)
  const state = initialSnapshot()
  state.rooms.push({ ...state.rooms[0]!, id: 'private' })
  state.members[0]!.home = '/private/path'
  const view = redact(state, 'demo')
  expect(view.rooms.map((r) => r.id)).toEqual(['demo'])
  expect('members' in view && view.members[0]?.home).toBeUndefined()
})

test('直连拒绝误填的低端口、路径或带账号的地址', () => {
  for (const value of [
    'https://203.0.113.7:443',
    'https://203.0.113.7:81',
    'https://203.0.113.7/path',
    'https://me@203.0.113.7',
  ]) {
    expect(() => address(value)).toThrow()
  }
})
