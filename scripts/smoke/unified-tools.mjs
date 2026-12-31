import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

export async function checkAssistantRoles({ page, snapshot, capture }) {
  const before = await snapshot()
  await page.getByRole('button', { name: '小维', exact: true }).click()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('创建独立架构师')
  await input.press('Enter')
  const question = page.getByRole('alert').filter({ hasText: 'Codex 架构师' })
  await question.waitFor()
  assert.match(await question.innerText(), /完全访问/)
  assert.deepEqual((await snapshot()).members, before.members)
  await capture('assistant-role-approval')
  await question.getByRole('button', { name: '创建并开启', exact: true }).click()
  await page.getByText('已创建独立架构师', { exact: true }).waitFor()
  const { rooms, members } = await snapshot()
  assert.deepEqual(rooms, before.rooms)
  assert.equal(members.length, before.members.length + 1)
  const role = members.find((m) => m.name === 'Codex 架构师')
  assert.equal(role.model, 'fixture')
  assert.equal(role.persona.effort, 'high')
  assert.equal(role.persona.approval, 'full_access')
  assert.equal(role.persona.createdBy, 'installed-codex')
  const adjust = async (text) => {
    await input.fill('调整架构师' + text)
    await input.press('Enter')
  }
  await adjust('的思考强度为极高')
  await page.getByText('已调整到极高', { exact: true }).waitFor()
  const edited = await snapshot()
  assert.deepEqual(edited.members.find(m => m.id === role.id), {
    ...role,
    persona: { ...role.persona, effort: 'xhigh', version: role.persona.version + 1 },
  })
  await adjust('为请求批准')
  await page.getByText('已保存审批 user', { exact: true }).waitFor()
  await adjust('为完全访问')
  await question.waitFor()
  assert.match(await question.innerText(), /请求扩大角色权限/)
  assert.equal((await snapshot()).members.find(m => m.id === role.id).persona.approval, 'user')
  await capture('assistant-role-update')
  await question.getByRole('button', { name: '保存并开启', exact: true }).click()
  await page.getByText('已保存审批 full_access', { exact: true }).waitFor()
  const final = await snapshot()
  assert.equal(final.members.find(m => m.id === role.id).persona.approval, 'full_access')
  assert.deepEqual(final.rooms, before.rooms)
}

export async function checkUnifiedTools({ page, project, roomId, snapshot, dispatch, capture }) {
  const memberId = 'installed-codex'
  await dispatch({ type: 'setLead', roomId, memberId })
  await page.getByRole('button', { name: '拾光', exact: true }).click()
  const id = await dispatch({ type: 'chat', roomId, memberId, text: '统一工具验收' })
  async function until(test) {
    for (let i = 0; i < 160; i++) {
      const { entries } = await snapshot()
      if (test(entries)) return entries
      await pause(75)
    }
    assert.fail(
      JSON.stringify(
        (await snapshot()).entries.map((e) => [
          e.actor?.name,
          e.status,
          e.error,
          e.result?.slice(0, 70),
        ]),
      ),
    )
  }
  const first = await until(
    (rows) => rows.length === 4 && rows.every((e) => ['failed', 'done'].includes(e.status)),
  )
  const [caller, a, b, c] = first
  assert.equal(caller.waitingBatchId, id)
  assert.deepEqual(
    first.map((e) => e.status),
    ['done', 'done', 'failed', 'failed'],
  )
  assert.ok(
    first
      .slice(1)
      .every((e) => e.blindBatchId === a.blindBatchId && e.fresh && e.readOnly && e.batchId === id),
  )
  const { members, rooms } = await snapshot()
  assert.ok(
    members.slice(-3).every((m) => m.persona.createdBy === memberId && m.model === 'fixture'),
  )
  assert.equal(rooms.find((r) => r.id === a.roomId).note.version, 1)
  await page.locator('.delivery-link').filter({ hasText: '评估乙' }).first().click()
  const row = (e) => page.locator('#entry-' + e.id)
  await row(b).getByText('重试', { exact: true }).waitFor()
  await capture('review-fault')
  await writeFile(join(project, '.review-retry'), 'ready')
  await row(b).getByText('重试', { exact: true }).click()
  const retry = (await until((rows) => rows[4]?.status === 'done'))[4]
  assert.equal(retry.slotId, b.id)
  assert.notEqual(retry.sessionKey, b.sessionKey)
  assert.equal(retry.blindBatchId, b.blindBatchId)
  await row(c).getByText('跳过并继续', { exact: true }).click()
  const waiting = await until((rows) => rows[5]?.status === 'running')
  assert.equal(waiting[5].sessionKey, caller.sessionKey)
  assert.equal(waiting[5].resumesEntryId, id)
  assert.equal(waiting[3].absent, 'skipped')
  await page.locator('.source-link').first().click()
  const question = page.getByRole('form', { name: '回复Codex', exact: true })
  await question.waitFor()
  await capture('review-question')
  await question.getByRole('radio', { name: '采用并行方案' }).check()
  await question.getByRole('button', { name: '答复并继续' }).click()
  const final = await until((rows) => rows.at(-1)?.result === '已按用户选择完成汇总')
  assert.equal(final.length, 6)
  assert.equal(final.at(-1).id, waiting[5].id)
  assert.deepEqual(final.at(-1).inputs, [{ question: '是否采用并行方案？', answer: '采用并行方案' }])
  assert.equal(final.at(-1).sessionKey, caller.sessionKey)
  await page.getByText('已按用户选择完成汇总', { exact: true }).waitFor()
  await capture('review-resume')
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = async (text) => {
    await input.fill(text)
    await input.press('Enter')
  }
  await send('再确认一次方案')
  await question.waitFor()
  const current = (await snapshot()).entries.at(-1)
  await page.reload()
  await question.waitFor()
  await send('先把两个方案的成本列出来')
  await question.waitFor({ state: 'detached' })
  const typed = await until(rows => rows.at(-1)?.result === '继续比较成本')
  assert.equal(typed.length, 7)
  assert.equal(typed.at(-1).id, current.id)
  assert.equal(typed.at(-1).sessionKey, caller.sessionKey)
  assert.equal(typed.at(-1).inputs[0].answer, '先把两个方案的成本列出来')
  await send('正文询问上线日期')
  await page.getByText('哪天上线？', { exact: true }).waitFor()
  await send('周五上线')
  const plain = await until(rows => rows.at(-1)?.result === '已沿用原会话记录日期')
  assert.equal(plain.length, 9)
  assert.equal(plain.at(-1).sessionKey, plain.at(-2).sessionKey)
}
