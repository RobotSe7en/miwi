import { expect, test } from 'vitest'
import { mentions } from '../src/ui/mentions.ts'
import { initialSnapshot } from '../src/app/ports.ts'

const { members, rooms } = initialSnapshot()
const room = rooms[0]!

test('输入不存在的成员或尚未绑定的角色时须先选人，原文不会交给默认主控', () => {
  for (const name of ['未知成员', '执行', '不存在的模型']) {
    const pending = mentions('@' + name + ' 核对这段材料', room, members)
    expect(pending.pick).toBeUndefined()
    expect(pending.ambiguous).toBe(true)
    expect(pending.body).toBe('核对这段材料')
    expect(pending.matches.map((item) => item.member.id)).toEqual(['sage', 'forge'])
  }
})

test('存在唯一明确收件人时选中，正文里的点名不触发路由', () => {
  expect(mentions('@执行 目标', { ...room, executorId: 'forge' }, members).pick).toBe('forge')
  expect(mentions('请参考 @Forge 的建议', room, members).pick).toBeUndefined()
  expect(mentions('@Forge 讨论', room, members).body).toBe('讨论')
})
