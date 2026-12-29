import { expect, test } from 'vitest'
import { replyBlocks, visibleReply } from '../src/core/message-text.ts'
import { quotePreview, relativeFile } from '../src/ui/reply-blocks.ts'

test('引用首行显示可读的文件名和正文，不暴露 Markdown 语法或链接目标', () => {
  const text = '\n### **验收通过** [elapsed.mjs](file:///private/tmp/elapsed.mjs) 已更新\n其余细节'
  expect(quotePreview(text)).toBe('验收通过 elapsed.mjs 已更新')
  expect(quotePreview('**`node --test` 实际运行摘要**')).toBe('node --test 实际运行摘要')
  expect(quotePreview('**[title.mjs](file:///tmp/title.mjs)**')).toBe('title.mjs')
  expect(quotePreview('```ts\nlet x = 1\n```')).toBe('let x = 1')
})

test('分离代码与说明，保留缩进和原始标记。流式输出尚未闭合时仍能阅读代码', () => {
  const text = '建议如下\n```ts\nconst role = {\n  admin: true\n}\n```\n核对角色'
  expect(replyBlocks(text)).toEqual([
    { kind: 'paragraph', parts: ['建议如下'] },
    { kind: 'code', language: 'ts', text: 'const role = {\n  admin: true\n}' },
    { kind: 'paragraph', parts: ['核对角色'] },
  ])
  expect(replyBlocks('内部 ``` 字符\n```html\n<script>')).toEqual([
    { kind: 'paragraph', parts: ['内部 ``` 字符'] },
    { kind: 'code', language: 'html', text: '<script>' },
  ])
})

test('Antigravity 的文件引用只显示文件名，正文代码与粗体可区分，保留 HTML 字面量', () => {
  const raw =
    '**现状** [permissions.mjs](file:///private/tmp/name/permissions.mjs) 只允许 `view`。<script>'
  expect(replyBlocks(raw)).toMatchObject([{
    kind: 'paragraph',
    parts: [
      { kind: 'strong', parts: ['现状'] }, ' ',
      { kind: 'link', parts: ['permissions.mjs'], url: 'file:///private/tmp/name/permissions.mjs' },
      ' 只允许 ', { kind: 'code', text: 'view' }, '。', '<script>',
    ],
  }])
  expect(visibleReply(raw)).toBe('现状 permissions.mjs 只允许 view。<script>')
})

test('Codex 的权限矩阵、测试统计和小标题分块展示，正文竖线不误判', () => {
  const text = '### 修改摘要\n\n| 角色 | view | edit |\n|---|---:|---:|\n| admin | ✅ | ✅ |\n| reader | ✅ | ❌ |\n\na | b'
  expect(replyBlocks(text)).toMatchObject([
    { kind: 'heading', level: 3, parts: ['修改摘要'] },
    { kind: 'table', align: [null, 'right', 'right'] },
    { kind: 'paragraph', parts: ['a | b'] },
  ])
  expect(visibleReply(text)).toBe('修改摘要\n角色\tview\tedit\nadmin\t✅\t✅\nreader\t✅\t❌\na | b')
})

test('连续要点与分隔线独立显示，保留非列表说明与代码里的减号', () => {
  const text = '检查结果\n- 一\n- 二\n---\na - b'
  expect(replyBlocks(text).map(b => b.kind)).toEqual(['paragraph', 'list', 'rule', 'paragraph'])
  expect(visibleReply(text)).toBe('检查结果\n一\n二\na - b')
})

test('编号与嵌套列表保留原序号、强调文字与跨项引用，不误判小数和日期', () => {
  const text = '### 需要决定的事项\n9. **方向**：先核对改动。\n10. 选用 `TypeScript`。\n12. 最后决定。'
  expect(replyBlocks(text)).toMatchObject([
    { kind: 'heading', parts: ['需要决定的事项'] },
    { kind: 'list', ordered: true, items: [{ marker: '9.' }, { marker: '10.' }, { marker: '12.' }] },
  ])
  expect(visibleReply(text)).toBe('需要决定的事项\n9. 方向：先核对改动。\n10. 选用 TypeScript。\n12. 最后决定。')
  const plain = '1.5 版本\n2026. 12. 28'
  expect(replyBlocks(plain + '\n1. 只有一行')).toMatchObject([
    { kind: 'paragraph', parts: [plain] }, { kind: 'list', ordered: true, items: [{ marker: '1.' }] },
  ])
  expect(visibleReply('```txt\n1. **原文**\n2. 代码\n```')).toBe('1. **原文**\n2. 代码')
  const nested = '1. **范围**\n   - 文件列表\n   - 测试结果'
  expect(replyBlocks(nested)).toMatchObject([{
    kind: 'list', items: [{ blocks: [{ kind: 'paragraph' }, { kind: 'list', ordered: false }] }],
  }])
  expect(visibleReply(nested)).toBe('1. 范围\n文件列表\n测试结果')
})

test('仅将项目内的文件链接用于预览，不把伪装文件名或越界路径传给系统', () => {
  expect(relativeFile('/tmp/app', '/tmp/app/src/role%20view.ts#L3')).toBe('src/role view.ts')
  for (const target of [
    '/tmp/app-x/key',
    '/tmp/app/../key',
    '/tmp/app/%2e%2e/key',
    '/other',
    '/tmp/app/%zz',
    'file://remote/key',
    'file:///tmp/app/.git/config',
    '//remote/file',
    './%2e%2e/key',
    'a%5c..%5csecret',
    'javascript%3Aalert(1)',
  ])
    expect(relativeFile('/tmp/app', target)).toBeUndefined()
})
