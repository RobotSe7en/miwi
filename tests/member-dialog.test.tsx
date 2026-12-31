import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { Member } from '../src/app/public.ts'
import { PersonaEditor } from '../src/ui/MemberDialog.tsx'
import { approvalField } from '../src/ui/ModelPicker.tsx'

function dialogs(driver: Member['driver'], approval?: string, description = '') {
  const member: Member = {
    driver,
    description,
    id: 'one',
    name: '开发',
    canWrite: true,
    ...(description === 'Antigravity' ? { executable: '/local/agy', args: ['acp'] } : {}),
    persona: { instructions: '', originalName: '开发', version: 1, approval },
  }
  const props = { member, members: [member], dispatch: async () => '', onClose: vi.fn() }
  return {
    details: renderToStaticMarkup(<PersonaEditor {...props} mode="edit" reviewUsage={() => null} />),
    create: renderToStaticMarkup(<PersonaEditor {...props} mode="create" />),
  }
}

test('角色详情直接编辑，保留归档、程序与账号和检测连接', () => {
  const { details, create } = dialogs('acp', 'default', 'Antigravity')
  expect(details).toContain('aria-label="角色名称"')
  expect(details).toContain('aria-label="职责"')
  expect(details).toContain('保存角色')
  expect(details).toContain('程序与账号')
  expect(details).toContain('/local/agy')
  expect(details).toContain('检测连接')
  expect(details).toContain('归档角色')
  expect(details).not.toContain('新建角色')
  expect(create).toContain('创建角色')
  expect(create).not.toContain('归档角色')
})

test.each([
  ['codex', 'auto_review', '帮我批准'],
  ['codex', 'full_access', '完全访问'],
  ['claude', 'acceptEdits', '接受编辑'],
  ['copilot', 'assisted', '辅助审批'],
] as const)('角色详情选中已有审批，新建不继承 %s', (driver, approval, label) => {
  const { details, create } = dialogs(driver, approval)
  expect(details).toContain('selected="">' + label)
  expect(details).toContain('编辑角色')
  const standard = { codex: '帮我批准', claude: '默认', copilot: '手动审批' }[driver]
  expect(dialogs(driver).details).toContain('selected="">' + standard)
  for (const html of [details, create]) {
    expect(html).toMatch(/审批方式<span class="select-control"><select aria-label="审批方式"[^>]*disabled/)
    expect(html).toContain(label)
    expect(html).not.toContain('<small')
  }
  expect(create).toContain('selected="">' + standard)
  expect(create + details).not.toMatch(/跟随程序|跟随角色/)
})

test('未加载 ACP 模式不编造选项，不支持的成员仅为历史值显示控件', () => {
  const agy = dialogs('acp', undefined, 'Antigravity')
  expect(agy.details).toContain('selected="">Auto')
  expect(agy.create).toContain('selected="">Auto')
  const manual = dialogs('acp', 'default', 'Antigravity')
  expect(manual.details).toContain('selected="">Request Review')
  expect(manual.create).toContain('selected="">Auto')
  expect(agy.create).toContain('>Turbo<')
  expect(agy.create).not.toMatch(/跟随程序|接受编辑|仅规划/)
  expect(dialogs('acp', 'plan').details).toContain('selected="">plan')
  for (const driver of ['pi', 'local'] as const) {
    const { details, create } = dialogs(driver)
    expect(details + create).not.toContain('审批')
    expect(dialogs(driver, 'old').details).toContain('审批方式')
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
