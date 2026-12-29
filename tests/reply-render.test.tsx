import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { readPlan } from '../src/app/handoff.ts'
import { visibleReply } from '../src/app/public.ts'
import { messageEntry, validateQuote } from '../src/core/chat.ts'
import { FileNavigation, Reply } from '../src/ui/Reply'
import { quotePreview } from '../src/ui/reply-blocks.ts'

const render = (text: string) => renderToStaticMarkup(<Reply text={text} />)

test('中文标点可以紧邻强调、斜体和删除线，代码与转义仍按原文显示', () => {
  const text = '**结论：**可以发布，保留*（示例）*样式。~~原计划：~~暂缓。\n`**示例：**原文` \\*字面量\\*'
  expect(render(text)).toContain('<strong>结论：</strong>可以发布，保留<em>（示例）</em>样式。<del>原计划：</del>暂缓。')
  expect(visibleReply(text)).toBe('结论：可以发布，保留（示例）样式。原计划：暂缓。\n**示例：**原文 *字面量*')
})

test('裸网址停在中文标点处，显式网址中的中文标点保持原义', () => {
  const text = '详见：https://example.org/docs，包含说明。另见 [文档](https://example.org/甲，乙)。'
  const html = render(text)
  expect(html).toContain('>https://example.org/docs</a>，包含说明。')
  expect(html).toContain('href="https://example.org/' + encodeURIComponent('甲，乙') + '"')
  expect(visibleReply(text)).toBe('详见：https://example.org/docs，包含说明。另见 文档。')
})

test('重复 1 的 Markdown 编号自动递增，手写跳号和括号标记仍然可引用', () => {
  expect(visibleReply('1. 打开\n1. 核对\n1. 提交')).toBe('1. 打开\n2. 核对\n3. 提交')
  expect(visibleReply('7) 甲\n9) 乙')).toBe('7) 甲\n9) 乙')
})

test('超深的引用和强调仍能阅读、引用，不耗尽调用栈', () => {
  const text = '> '.repeat(5000) + '深处的内容'
  expect(visibleReply(text)).toContain('深处的内容')
  expect(render(text)).toContain('深处的内容')
})

test('保留六级标题、下划线标题、分隔线、嵌套强调、转义和显式换行', () => {
  const markdown = [
    '文档', '====', '', '摘要', '----', '', '### 三级', '#### 四级', '##### 五级', '###### 六级',
    '', '***', '', '***嵌套***、_斜体_、~~删除~~、\\*星号\\* &amp; ``a`b``  ', '换行',
  ].join('\n')
  const html = render(markdown)
  for (let level = 1; level <= 6; level++) expect(html).toContain('<h' + level)
  expect(html).toContain('<hr')
  expect(html).toContain('<em><strong>嵌套</strong></em>')
  expect(html).toContain('<em>斜体</em>、<del>删除</del>、*星号* &amp; <code>a`b</code><br')
  expect(visibleReply(markdown)).toBe('文档\n摘要\n三级\n四级\n五级\n六级\n嵌套、斜体、删除、*星号* & a`b\n换行')
})

test('引用中支持多层列表、待办和多段正文。保留原始跳号并能跨层引用', () => {
  const text = [
    '> 9. **核对**', '>    - [x] 读过', '>    - [ ] *待办*', '> 12. 收尾', '>', '> 结论',
  ].join('\n')
  const html = render(text)
  expect(html).toMatch(/<blockquote[^>]*>.*<ol\b.*<ul\b.*<\/ul>.*<\/ol>.*<p>结论<\/p>/s)
  expect(html.match(/type="checkbox"/g)).toHaveLength(2)
  expect(html.match(/checked=""/g)).toHaveLength(1)
  expect(html.match(/disabled=""/g)).toHaveLength(2)
  expect(visibleReply(text)).toBe('9. 核对\n读过\n待办\n12. 收尾\n结论')
  expect(render('1) 只有一项')).toContain('<ol')
})

test('GFM 表格支持省略边框、转义竖线、对齐、缺格和多余单元格', () => {
  const text = '名称 | 数量\n:---:|---:\na\\|b | **42** | 多余\n空值 |'
  const html = render(text)
  expect(html).toContain('<table')
  expect(html).toContain('align="center"')
  expect(html).toContain('align="right"')
  expect(html).toContain('a|b')
  expect(html).not.toContain('多余')
  expect(visibleReply(text)).toBe('名称\t数量\na|b\t42\n空值\t')
})

test('宽表里的短行保持表格宽度，缺失的连续空格子合并显示', () => {
  const line = (cell: string) => Array(100).fill(cell).join('|')
  const html = render([line('列名'), line('---'), '短行', '甲|乙'].join('\n'))
  expect(html.match(/<td\b/g)).toHaveLength(5)
  expect(html).toMatch(/colSpan="99"/i)
  expect(html).toMatch(/colSpan="98"/i)
})

test('多种围栏、缩进和流式未闭合代码保持字面量，复制内容与语言标记分离', () => {
  for (const start of ['~~~~ts title="示例"', '````ts title="示例"']) {
    const source = start + '\n  <script>\n```\n**原文**'
    for (const text of [source, source + '\n' + start.slice(0, 4)]) {
      const html = render(text)
      expect(html).toContain('<span>ts</span>')
      expect(html).toContain('aria-label="复制代码"')
      expect(html).toContain('<pre><code>  &lt;script&gt;\n```\n**原文**</code></pre>')
      expect(visibleReply(text)).toBe('  <script>\n```\n**原文**')
    }
  }
  expect(render('    **原文**')).toContain('<pre><code>**原文**</code></pre>')
})

test('网页、自动链接和参考链接显示排版后的标题，引用只能匹配可见文本', () => {
  const result = [
    '> [**使用** *说明*][doc] 以及 [另一页](https://example.org/other)。',
    '', '[doc]: https://example.org/doc "说明文档"', '', 'https://example.org/path',
  ].join('\n')
  const html = render(result)
  expect(html.match(/<a\b/g)).toHaveLength(3)
  expect(html).toContain('href="https://example.org/doc"')
  expect(html).toContain('rel="noopener noreferrer"')
  expect(html).toContain('target="_blank"')
  expect(quotePreview(result)).toBe('使用 说明 以及 另一页。')
  const state = testRoom()
  const row = messageEntry(state.rooms[0]!, state.members[0]!, 'r', '提问', 1)
  Object.assign(row, { status: 'done', result })
  const select = (text: string) => validateQuote([row], row.roomId, {
    part: 'result', text, entryId: row.id, version: row.version,
  })
  expect(select('使用 说明 以及 另一页。').text).toBe('使用 说明 以及 另一页。')
  expect(() => select('https://example.org/doc')).toThrow(/原文不符/)
})

test('脚注按首次引用排序，重复引用及返回链接限于当前答复，未用定义不可见', () => {
  const source = '甲[^b] 乙[^a] 丙[^b]\n\n[^a]: *第二*\n[^b]: 第一\n[^unused]: 未使用'
  const html = renderToStaticMarkup(<><Reply text={source} /><Reply text={source} /></>)
  expect(html.match(/<sup\b/g)).toHaveLength(6)
  const ids = Array.from(html.matchAll(/\bid="([^"]+)"/g), (m) => m[1])
  expect(new Set(ids).size).toBe(ids.length)
  const links = Array.from(html.matchAll(/href="#([^"]+)"/g), (m) => m[1])
  expect(links.length).toBeGreaterThanOrEqual(10)
  for (const link of links) expect(ids).toContain(link)
  expect(html).not.toContain('未使用')
  expect(visibleReply(source)).toMatch(/^甲1 乙2 丙1\n.*第一\n.*第二$/)
})

test('链接文字里的脚注保留返回位置，不嵌套可点击控件', () => {
  const html = render('[说明[^a]](https://example.org)\n\n[^a]: 见图')
  expect(html).not.toMatch(/<sup[^>]*><a /)
  const id = html.match(/<sup[^>]*id="([^"]+)"/)?.[1]
  expect(id).toBeTruthy()
  expect(html).toContain('href="#' + id + '"')
})

test('原始 HTML 与危险协议不生成可执行节点，图片不自动访问外部或本地资源', () => {
  const text = [
    '<script>alert(1)</script>', '', '<img src=x onerror=alert(1)>',
    '', '[点击](javascript:alert(1)) [混淆](javascript&#58;alert(1)) [其他](data:text/html,hi)',
    '', '![远程](https://example.org/a.png) ![本地](file:///tmp/private.png) ![矢量](data:image/svg+xml,bad)',
  ].join('\n')
  const html = render(text)
  expect(html).not.toMatch(/<(?:script|iframe|object|img|link)\b|href="(?:javascript|data|file):/i)
  expect(html).toContain('&lt;script&gt;')
  expect(html).toContain('远程')
  expect(visibleReply(text)).toContain('远程 本地 矢量')
  expect(visibleReply(text)).not.toContain('example.org')
})

test('只为网页和邮箱提供外部链接，拒绝含凭据的链接和其他系统协议', () => {
  const html = render('user@example.org <https://example.org/path> [a](https://me:pw@example.org) [b](custom:open) [c](//host/)')
  expect(html.match(/<a\b/g)).toHaveLength(2)
  expect(html).toContain('href="mailto:user@example.org"')
  expect(html).toContain('href="https://example.org/path"')
  expect(html).not.toContain('me:pw')
  expect(render('[邮件](mailto:hello%0Auser@example.org)')).not.toContain('href=')
})

test('允许内嵌位图，图片外层已有链接时不嵌入按钮', () => {
  const src = 'data:image/png;base64,iVBORw0KGgo='
  const html = render('[![徽标](' + src + ')](https://example.org/logo)')
  expect(html).toContain('<img')
  expect(html).toContain('src="' + src + '"')
  expect(html).not.toContain('<button')
})

test('回复内目录锚点按标题生成并处理重名，不能跳到别的消息', () => {
  const html = render('[目录](#中文-intro) [重名](#中文-intro-1)\n\n## 中文 *Intro*\n## 中文 Intro')
  const ids = Array.from(html.matchAll(/<h2[^>]+id="([^"]+)"/g), m => m[1])
  expect(ids).toHaveLength(2)
  expect(ids[0]).not.toBe(ids[1])
  for (const id of ids) expect(html).toContain('href="#' + id + '"')
})

test('项目文件与相对路径只在项目内可打开，链接文本支持行内格式', () => {
  const text = '[`入口`](file:///tmp/app/src/index.ts#L3) [说明](./docs/a%20b.md) [越界](../secret) [外部](file:///other/secret)'
  const html = renderToStaticMarkup(
    <FileNavigation.Provider value={{ root: '/tmp/app', open() {} }}><Reply text={text} /></FileNavigation.Provider>,
  )
  expect(html).toContain('aria-label="打开文件 src/index.ts"')
  expect(html).toContain('aria-label="打开文件 docs/a b.md"')
  expect(html.match(/class="file-link"/g)).toHaveLength(2)
  expect(visibleReply(text)).toBe('入口 说明 越界 外部')
})

test('内部交接原样读取 JSON 中的 Markdown 和转义，不将排版结果当作协议输入', () => {
  const state = testRoom()
  const row = messageEntry(state.rooms[0]!, state.members[0]!, 'r', '提问', 1, {
    post: { id: 'r', panel: {
      rootId: 'r', ownerId: 'planner', ownerVersion: 0, invited: [{ memberId: 'coder', version: 0 }],
    } },
  })
  const plan = { mode: 'forward', workspace: false, context: '查 **结果** [链接](https://example.org) C:\\\\a &amp;' }
  const json = JSON.stringify(plan)
  for (const text of [json, '```json\n' + json + '\n```']) expect(readPlan(row, state, text)).toEqual(plan)
  expect(readPlan(row, state, '**' + json + '**')).toBeUndefined()
})
