import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { Member } from '../src/app/public.ts'
import { useModelPicker } from '../src/ui/ModelPicker.tsx'

function Picker({ driver, effort }: { driver: Member['driver']; effort?: string }) {
  const member: Member = {
    id: 'developer', driver, name: '开发', description: '', canWrite: true,
    persona: { version: 1, instructions: '', originalName: '开发', effort },
  }
  return useModelPicker(member, 'edit').controls
}

test('等待目录时展示实际保存的思考强度或默认强度，不猜测可选项', () => {
  const cold = renderToStaticMarkup(<Picker driver="codex" />)
  const saved = renderToStaticMarkup(<Picker driver="acp" effort="xhigh" />)
  for (const html of [cold, saved]) {
    const field = html.match(/<select aria-label="思考强度".*?<\/select>/)?.[0]
    expect(field).toContain('aria-busy="true"')
    expect(field).toContain('disabled')
    expect(field).not.toContain('value="low"')
    expect(field).not.toContain('不可用')
  }
  expect(cold).toContain('selected="">默认强度')
  expect(saved).toContain('selected="">极高')
  for (const driver of ['pi', 'local'] as const)
    expect(renderToStaticMarkup(<Picker driver={driver} />)).not.toContain('思考强度')
})
