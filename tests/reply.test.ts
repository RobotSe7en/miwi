import { expect, test } from 'vitest'
import { replyBlocks } from '../src/ui/reply-blocks.ts'
import { proseBlocks, visibleReply } from '../src/core/message-text.ts'

test('引用首行显示可读的文件名和正文，不暴露 Markdown 语法或链接目标', async () => {
  const { quotePreview } = await import('../src/ui/reply-blocks.ts')
  const text = '\n### **验收通过** [elapsed.mjs](file:///private/tmp/elapsed.mjs) 已更新\n其余细节'
  expect(quotePreview(text)).toBe('验收通过 elapsed.mjs 已更新')
  expect(quotePreview('**`node --test` 实际运行摘要**')).toBe('node --test 实际运行摘要')
  expect(quotePreview('**[title.mjs](file:///tmp/title.mjs)**')).toBe('title.mjs')
  expect(quotePreview('```ts\nlet x = 1\n```')).toBe('let x = 1')
})

test('分离代码与说明，保留缩进和原始标记。流式输出尚未闭合时仍能阅读代码', () => {
  const text = '建议如下\n```ts\nconst role = {\n  admin: true\n}\n```\n核对角色'
  expect(replyBlocks(text)).toEqual([
    { text: '建议如下' },
    { language: 'ts', text: 'const role = {\n  admin: true\n}' },
    { text: '核对角色' },
  ])
  expect(replyBlocks('内部 ``` 字符\n```html\n<script>')).toEqual([
    { text: '内部 ``` 字符' },
    { language: 'html', text: '<script>' },
  ])
})

test('Antigravity 的文件引用只显示文件名，正文代码与粗体可区分，不自动打开网址或执行 HTML', async () => {
  const { inlineParts } = await import('../src/ui/reply-blocks.ts')
  const raw =
    '**现状** [permissions.mjs](file:///private/tmp/name/permissions.mjs) 只允许 `view`。<script>'
  expect(inlineParts(raw)).toEqual([
    { kind: 'bold', text: '现状' },
    { kind: 'text', text: ' ' },
    { kind: 'file', text: 'permissions.mjs', path: '/private/tmp/name/permissions.mjs' },
    { kind: 'text', text: ' 只允许 ' },
    { kind: 'code', text: 'view' },
    { kind: 'text', text: '。<script>' },
  ])
  expect(inlineParts('[a](javascript:alert(1))')).toEqual([
    { kind: 'text', text: '[a](javascript:alert(1))' },
  ])
})

test('Codex 的权限矩阵、测试统计和小标题分块展示，正文竖线不误判', async () => {
  const { proseBlocks } = await import('../src/ui/reply-blocks.ts')
  expect(
    proseBlocks(
      '### 修改摘要\n\n| 角色 | view | edit |\n|---|---:|---:|\n| admin | ✅ | ✅ |\n| reader | ✅ | ❌ |\n\na | b',
    ),
  ).toEqual([
    { kind: 'heading', text: '修改摘要' },
    {
      kind: 'table',
      columns: ['角色', 'view', 'edit'],
      rows: [
        ['admin', '✅', '✅'],
        ['reader', '✅', '❌'],
      ],
    },
    { kind: 'paragraph', text: 'a | b' },
  ])
})

test('连续要点用列表阅读，保留非列表说明与代码里的减号', async () => {
  const { proseBlocks } = await import('../src/ui/reply-blocks.ts')
  expect(proseBlocks('检查结果\n- 一\n- 二\n---\na - b')).toEqual([
    { kind: 'paragraph', text: '检查结果' },
    { kind: 'list', items: ['一', '二'] },
    { kind: 'paragraph', text: '---\na - b' },
  ])
})

test('连续编号项可悬挂缩进，保留原序号、强调文字与跨项引用',()=>{
  const text = '### 需要决定的事项\n9. **方向**：先核对改动。\n10. 选用 `TypeScript`。\n12. 最后决定。'
  expect(proseBlocks(text)).toEqual([
    {kind:'heading',text:'需要决定的事项'},
    {kind:'ordered',items:[
      {marker:'9.',text:'**方向**：先核对改动。'},
      {marker:'10.',text:'选用 `TypeScript`。'},
      {marker:'12.',text:'最后决定。'},
    ]},
  ])
  expect(visibleReply(text)).toBe('需要决定的事项\n9. 方向：先核对改动。\n10. 选用 TypeScript。\n12. 最后决定。')
  const plain = '1.5 版本\n2026. 12. 28\n1. 只有一行'
  expect(proseBlocks(plain)).toEqual([{kind:'paragraph',text:plain}])
  expect(visibleReply('```txt\n1. **原文**\n2. 代码\n```')).toBe('1. **原文**\n2. 代码')
})

test('仅将仓库内的文件链接用于查找现有改动，不把伪装文件名或越界路径传给系统', async () => {
  const { relativeFile, proseBlocks } = await import('../src/ui/reply-blocks.ts')
  expect(relativeFile('/tmp/app', '/tmp/app/src/role%20view.ts#L3')).toBe('src/role view.ts')
  for (const target of [
    '/tmp/app-x/key',
    '/tmp/app/../key',
    '/tmp/app/%2e%2e/key',
    '/other',
    '/tmp/app/%zz',
  ])
    expect(relativeFile('/tmp/app', target)).toBeUndefined()
  expect(proseBlocks('1. **范围**\n   - 文件列表\n   - 测试结果')[1]).toEqual({
    kind: 'list',
    items: ['文件列表', '测试结果'],
  })
})
