import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Diff } from '../src/ui/Diff.tsx'
import { test, expect } from 'vitest'
import { diffRows, diffView, filterFiles, nextSelection } from '../src/ui/diff-view.ts'

test('跳转位置与增删数只对应实际渲染的文件，保留中文和空格', () => {
  const files = ['icon.png', 'a.ts', 'link', '中文 b.ts']
  const first = 'diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-old\n+new\n'
  const last = 'diff --git "a/b" "b/b"\n@@ -0,0 +1,2 @@\n+x\n+y\n'
  const both = diffView({ files, diffFiles: ['a.ts', '中文 b.ts'], diff: first + last })
  expect([...both.patches.keys()]).toEqual(['a.ts', '中文 b.ts'])
  expect(both.patches.get('中文 b.ts')).toEqual({ patch: last, added: 2, removed: 0 })
  expect(both.patches.get('a.ts')?.patch).toBe(first)
  expect(both.total).toEqual({ added: 3, removed: 1 })
  const one = diffView({ files, diffFiles: ['中文 b.ts'], diff: last, singleFile: true })
  expect(one.patches.has('a.ts')).toBe(false)
  expect(one.patches.get('中文 b.ts')?.patch).toBe(last)
})

test('段数不符时不将其他文件挂到选中的路径下', () => {
  const view = diffView({
    files: ['a.ts', 'b.ts'],
    diff: 'diff --git a/b.ts b/b.ts\n@@ -0,0 +1 @@\n+text\n',
  })
  expect(view.patches.size).toBe(0)
})

test('分词过滤针对完整文件列表且不区分大小写', () => {
  const files = [...Array(4600).fill('diff'), 'src/ui/Diff.tsx', 'src/ui/view.ts']
  expect(filterFiles(files, ' UI  diff ')).toEqual(['src/ui/Diff.tsx'])
})

test('刷新时保留当前文件，消失后就近选择，外部指定的缺失路径保持原样', () => {
  const files = ['a', 'b', 'c', 'd']
  expect(nextSelection(files, ['b', 'd'], 'b')).toBe('b')
  expect(nextSelection(files, ['b', 'd'], 'c')).toBe('d')
  expect(nextSelection(files, ['a', 'b'], 'd')).toBe('b')
  expect(nextSelection(files, [], 'b')).toBeUndefined()
  expect(nextSelection(files, ['a'], 'missing', true)).toBe('missing')
})

test('分文件统计和行号跟随每个块，增删内容即使以补丁标记开头也保留', () => {
  const patch = [
    'diff --git a/f b/f',
    'index ab..cd',
    '--- a/f',
    '+++ b/f',
    '@@ -1,2 +1,2 @@',
    '--- old',
    '+++ new',
    ' rest',
    '@@ -12 +14,2 @@',
    ' line',
    '+new',
    '\\ No newline at end of file',
    'diff --git a/g b/g',
    'new file mode 100644',
    '@@ -0,0 +1 @@',
    '+text',
    '',
  ].join('\n')
  const { rows, files, total } = diffRows(patch)
  expect(total).toEqual({ added: 3, removed: 1 })
  expect(files).toEqual([
    { line: 0, added: 2, removed: 1 },
    { line: 12, added: 1, removed: 0 },
  ])
  expect(rows.filter((r) => r.number).map((r) => r.number)).toEqual([1, 1, 2, 14, 15, 1])
  expect(rows[5]?.kind).toBe('deleted')
  expect(rows[6]?.kind).toBe('inserted')
  expect(rows[13]?.kind).toBe('diff-meta')
  expect(rows.map((r) => r.text).join('\n')).toBe(patch)
})

test('按补丁块声明的范围编号，块外的文件头、截断和换行标记不计入修改', () => {
  const patch = [
    'diff --git a/f b/f',
    '@@ -6,2 +9,2 @@ title',
    '',
    '--- old',
    '\\ No newline at end of file',
    '+++ new',
    '--- a/other',
    '+++ b/other',
    '@@ -11 +12 @@',
    'invalid',
    '-not code',
    '+not code',
  ].join('\r\n')
  const result = diffRows(patch)
  expect(result.total).toEqual({ added: 1, removed: 1 })
  expect(result.files[0]).toMatchObject(result.total)
  expect(result.rows.filter((row) => row.number).map((row) => row.number)).toEqual([9, 7, 10])
  expect(result.rows.map((row) => row.text).join('\n')).toBe(patch)
})

test('无文件头的补丁片段独立计数，单侧为空或切换文件时不越界', () => {
  expect(diffRows('@@ -0,0 +1 @@\n+++\n--- a/file\n+++ b/file').total).toEqual({
    added: 1,
    removed: 0,
  })
  expect(diffRows('@@ -1,3 +1,2 @@\n-one\ndiff --git a/b b/b\n--- a/b\n+++ b/b').total).toEqual({
    added: 0,
    removed: 1,
  })
})

const path = 'src/harnesses/native/inspection.ts'
function renderChanges(files: string[], selectedFile: string) {
  return renderToStaticMarkup(createElement(Diff, {
    changes: {
      files, diffFiles: [path], diff: 'diff --git a/' + path + ' b/' + path + '\n@@ -1 +1 @@\n-old\n+new\n',
    },
    selectedFile, target: {}, pending: false, onSelectFile: () => {},
  }))
}

test('唯一改动直接展示文件、统计与原始补丁开关', () => {
  const view = renderChanges([path], path)
  expect(view).not.toMatch(/diff-files|diff-fold|上一个文件|下一个文件|1 \/ 1/)
  expect(view.match(/inspection\.ts</g)).toHaveLength(1)
  expect(view).toContain('src/harnesses/native')
  expect(view).toContain('title="' + path + '"')
  expect(view.match(/diff-total/g)).toHaveLength(1)
  expect(view).toContain('显示原始补丁')
})

test('失效链接保留可选文件，不出现位置或导航按钮', () => {
  const view = renderChanges([path], 'missing')
  expect(view).toContain('跳到 ' + path)
  expect(view).not.toMatch(/上一个文件|下一个文件|0 \/ 1/)
})

test('多文件仅一份可读补丁时只在列表行中展示统计', () => {
  const view = renderChanges([path, 'icon.png'], path)
  expect(view.match(/diff-total/g)).toHaveLength(1)
  expect(view).toContain('1 / 2')
  expect(view).toContain('下一个文件')
  expect(view).not.toMatch(/<button(?![^>]*type="button")/)
})
