import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { Member } from '../src/app/public.ts'
import { MemberDetails, PersonaEditor } from '../src/ui/MemberDialog.tsx'
import { approvalField } from '../src/ui/ModelPicker.tsx'

function dialogs(driver: Member['driver'], approval?: string, description = '') {
  const member: Member = { driver, description, id: 'one', name: '开发', canWrite: true,
    ...(description==='Antigravity' ? {executable:'/local/agy',args:['acp']}:{}),
    persona: { instructions: '', originalName: '开发', version: 1, approval } }
  const props = { member, members: [member], dispatch: async () => '', onClose: vi.fn() }
  const editor = (mode: 'create' | 'edit') =>
    renderToStaticMarkup(<PersonaEditor {...props} mode={mode} back={vi.fn()} />)
  return { details: renderToStaticMarkup(<MemberDetails {...props} reviewUsage={()=>null} />), edit: editor('edit'), create: editor('create') }
}

test.each([
  ['codex', 'auto_review', '帮我批准'],
  ['codex','full_access','完全访问'],
  ['claude', 'acceptEdits', '接受编辑'],
  ['copilot', 'assisted', '辅助审批'],
] as const)('角色详情与编辑文案一致，新建不继承 %s', (driver, approval, label) => {
  const { details, create, edit } = dialogs(driver, approval)
  expect(details).toContain(' · ' + label + ' · 项目目录')
  expect(details).toContain('角色详情')
  const standard = {codex:'帮我批准',claude:'默认',copilot:'手动审批'}[driver]
  expect(dialogs(driver).details).toContain(' · '+standard+' · 项目目录')
  for (const html of [edit, create]) {
    expect(html).toMatch(/审批方式<span class="select-control"><select aria-label="审批方式"[^>]*disabled/)
    expect(html).toContain(label)
    expect(html).not.toContain('<small')
  }
  expect(edit).toContain('selected="">' + label)
  expect(create).toContain('selected="">'+standard)
  expect(create+edit+details).not.toMatch(/跟随程序|跟随角色/)
})

test('详情不探测程序，未加载 ACP 模式不编造选项，不支持的成员仅为历史值显示控件', () => {
  const agy = dialogs('acp', undefined, 'Antigravity')
  expect(agy.details).toContain(' · Auto · 项目目录')
  expect(agy.create).toContain('selected="">Auto')
  const manual = dialogs('acp', 'default', 'Antigravity')
  expect(manual.details).toContain(' · Request Review · 项目目录')
  expect(manual.edit).toContain('selected="">Request Review')
  expect(manual.create).toContain('selected="">Auto')
  expect(agy.create).toContain('>Turbo<')
  expect(agy.create).not.toMatch(/跟随程序|接受编辑|仅规划/)
  expect(dialogs('acp', 'plan').details).toContain(' · plan · 项目目录')
  for (const driver of ['pi', 'local'] as const) {
    const { details, edit, create } = dialogs(driver)
    expect(details + edit + create).not.toContain('审批')
    expect(dialogs(driver, 'old').edit).toContain('审批方式')
  }
})

test('加载后失效的审批标为不可用并拦截保存，切换或恢复默认后解除', () => {
  const catalog = { models: [], approvalCurrent: 'team', approvals: [{ id: 'team', label: '团队模式' }] }
  const field = (value: string) => approvalField('acp', value, catalog, false, vi.fn())
  const missing = field('plan')
  expect(missing.invalid).toBe(true)
  const html = renderToStaticMarkup(missing.controls)
  expect(html).toContain('aria-invalid="true"')
  expect(html).toMatch(/<option [^>]*disabled[^>]*>plan · 不可用/)
  expect(html).toContain('>团队模式<')
  expect(html).not.toMatch(/跟随程序|跟随角色/)
  expect(renderToStaticMarkup(field('').controls)).toContain('selected="">团队模式')
  expect(field('').invalid).toBe(false)
  expect(field('team').invalid).toBe(false)
})

test('静态选项仅在目录未返回时回退，成功加载的目录可撤销选项', () => {
  const fallback = approvalField('codex', 'user', undefined, false, vi.fn())
  expect(fallback.invalid).toBe(false)
  expect(renderToStaticMarkup(fallback.controls)).toContain('请求批准')
  expect(approvalField('codex', 'user', { models: [] }, false, vi.fn()).invalid).toBe(true)
  expect(approvalField('acp', 'auto', undefined, false, vi.fn()).invalid).toBe(false)
  expect(approvalField('acp', 'bypassPermissions', {models:[]}, false, vi.fn()).invalid).toBe(true)
  expect(approvalField('acp', 'auto', { models:[] }, false, vi.fn()).invalid).toBe(true)
})
