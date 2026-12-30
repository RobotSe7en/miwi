import { expect, test } from 'vitest'
import { compactDistinct, coordinatorProjectLabels, projectLabels, sanitizeRosterText, type Room } from '../src/app/public.ts'
import { withoutPaths,threadQuestion,threadTopic } from '../src/core/labels.ts'

const root = '/private/users/owner/team-one/wim'
test.each([
  '开发/评审', '通过/失败 10/20', 'src/组件/设置.tsx', '目录/相对文件.md',
  'https://example.test/内容/页', 'http://example.test/内容?q=/Users/me&name=张三#章节',
  '[网页](https://example.test/页?q=/tmp/abc#详情)', '[相对链接](docs/说明.md)',
  '[代码](./src/组件/设置.tsx)', 'https://example.test' + root + '/a',
  'src/home/components', '文档/Users/示例', 'v1.0/说明', '../etc/config',
])('普通文本与链接原样保留 %s', text => {
  expect(withoutPaths(text, root)).toBe(text)
})

test.each([
  [root, '[项目]'], [root + '/', '[项目]'], ['file://' + root, '[项目]'],
  [root + '/docs/approved.md', 'docs/approved.md'],
  ['修改' + root + '/src/设置.tsx，已完成', '修改src/设置.tsx，已完成'],
  ['[file](' + root + '/docs/approved.md)', '[file](docs/approved.md)'],
  ['[file](file://' + root + '/src/设置.tsx)', '[file](src/设置.tsx)'],
  [root + '-other/secret', '[路径]'],
  ['file:///Users/example/private/secret.txt', '[路径]'],
  ['file:///custom/folder/secret.txt', '[路径]'],
  ['查看 /Users/First Last/Projects/folder/notes.txt 后继续', '查看 [路径] 后继续'],
  ['目录：/home/user/项目/测试.ts，正文', '目录：[路径]，正文'],
  ['C:\\Users\\First Last\\repo\\index.ts', '[路径]'], ['D:/代码/测试.ts', '[路径]'],
  ['https://example.test/页，/tmp/a.txt。', 'https://example.test/页，[路径]。'],
  ['[网页](https://example.test/页) /etc/hosts', '[网页](https://example.test/页) [路径]'],
])('项目内相对化，其他绝对路径隐藏 %s', (input, output) => {
  expect(withoutPaths(input, root)).toBe(output)
})

test.each(['Users', 'home', 'private', 'var', 'tmp', 'opt', 'etc', 'Volumes', 'Applications',
  'Library', 'System', 'root', 'usr'])('隐藏系统目录 /%s', dir => {
  expect(withoutPaths('/' + dir + '/some folder/team/a.ts，已完成')).toBe('[路径]，已完成')
})

test('多个空格目录与相邻网址分别处理', () => {
  expect(withoutPaths('/Users/John Paul Smith/my repo/a.ts https://example.test/页')).toBe('[路径] https://example.test/页')
  expect(withoutPaths('/tmp/a.ts https://example.test/页')).toBe('[路径] https://example.test/页')
  expect(withoutPaths('/Users/First Last/项目/notes.txt 已完成，开发/评审')).toBe('[路径] 已完成，开发/评审')
})

test.each([
  ['file:///C:/Users/example/notes.txt', '[路径]'],
  ['/Users/First Last/Projects/folder/notes.txt已更新', '[路径]已更新'],
  ['/tmp/a.ts 开发/评审', '[路径] 开发/评审'],
  ['/tmp/a.ts src/组件/设置.tsx', '[路径] src/组件/设置.tsx'],
  ['修改 /tmp/first/notes.txt。下一步', '修改 [路径]。下一步'],
])('绝对路径与后续正文有独立边界 %s', (input, expected) => expect(withoutPaths(input)).toBe(expected))

test('项目按最早创建时间与最小会话标识稳定消歧，跳过已占用的原名', () => {
  const plain = (id: string, name = ' 方案 ', createdAt = 2): Room => ({kind:'chat' as const,chatVersion:0,authoritySeq:0,id, name, createdAt, leadId:''})
  const folder = (id: string, createdAt: number): Room => ({
    ...plain(id,'另一个标题',createdAt), project:{root:'/team/方案',kind:'folder'},
  })
  const rooms: Room[] = [plain('d'), folder('z',2), plain('b'), folder('a',4), plain('c','方案 #1'),
    plain('f','干净'), {...plain('m','干净'),kind:'assistant'}]
  const before = structuredClone(rooms)
  const expected = {'/team/方案':'方案 #2', b:'方案 #3', d:'方案 #4', c:'方案 #1', f:'干净'}
  expect(Object.fromEntries(projectLabels(rooms))).toEqual(expected)
  expect(Object.fromEntries(projectLabels(rooms.toReversed()))).toEqual(expected)
  expect(rooms).toEqual(before)
  expect(projectLabels([folder('z',2)]).get('/team/方案')).toBe('方案')
})

test('名单字段只能占一列一行', () => {
  expect(sanitizeRosterText('  名\r\n 称|成员  ')).toBe('名 称／成员')
})

test('清洗后的重名、预占编号与原始输入', () => {
  const rooms = ['网页|客户端','网页／客户端','测试 1','测试  \r\n 1','测试 1   #1','小维','👩🏽‍💻'].map((name,i) =>
    ({kind:'chat' as const,chatVersion:0,authoritySeq:0,id:String(i), name, leadId:'', createdAt:1}))
  const before = structuredClone(rooms)
  const labels = projectLabels(rooms.toReversed())
  expect(rooms.map(r => sanitizeRosterText(labels.get(r.id)!))).toEqual([
    '网页／客户端 #1','网页／客户端 #2','测试 1 #2','测试 1 #3','测试 1 #1','小维','👩🏽‍💻',
  ])
  expect(rooms).toEqual(before)
})

test('仅所选目录参与路径消歧，缩短后避开全量原名和编号', () => {
  const roots = ['/a/.wim','/b/.wim']
  const [a,b,c,d] = [...roots,'.wim','.wim #1'].map((name,i): Room => ({kind:'chat' as const,chatVersion:0,authoritySeq:0,
    id:String(i),name,leadId:'',createdAt:i,project:i<2?{kind:'folder',root:name}:undefined,
  })) as [Room, Room, Room, Room]
  const all = [a,b,c,d]
  expect([...coordinatorProjectLabels(all,[a]).values()]).toEqual(['.wim #2'])
  expect([...coordinatorProjectLabels(all,[a,b]).values()].sort()).toEqual(['a/.wim','b/.wim'])
  expect(Object.fromEntries(coordinatorProjectLabels(all,[a,c,d]))).toEqual({
    '/a/.wim':'.wim #2',2:'.wim',3:'.wim #1',
  })
})

test('按字簇和宽度保留短名、数字和长名称的差异，缩写避开原名', () => {
  const short = ['Antigravity','产品经理','开发','回归仓库','流程设计第34次','12345678901234','👩🏽‍💻🇨🇳1234567890']
  const roles = ['实施','验收'].map(x=>'客户端导航体验专项回归验证'+x)
  const names = [...short,...roles,'客户…验证实施',...['前端','后端'].map(x=>'👩🏽‍💻研发团队'+x+'设计系统无障碍支持'),
    ...['实施','验收'].map(x=>x+'设计系统无障碍支持'), ...['Batch13','Batch14'].map(x=>'测试团队工作记录'+x)]
  const entries = names.map(label=>({id:label,label}))
  const labels = compactDistinct(entries)
  expect(labels).toEqual(compactDistinct(entries.toReversed()))
  expect(new Set(labels.values()).size).toBe(names.length)
  for (const name of short) expect(labels.get(name)).toBe(name)
  for (const name of roles) expect(labels.get(name)).toMatch(new RegExp('^客户.*….*'+name.slice(-2)+'$'))
  for (const name of names.slice(-6)) {
    const diff = name.match(/前端|后端|实施|验收|Batch\d+/)![0]
    expect(labels.get(name)).toContain(diff)
    if (name.startsWith('👩')) expect(labels.get(name)).toMatch(/^👩🏽‍💻/)
    expect(labels.get(name)).toContain('…')
  }
})

test.each([
  ['网页／客户端 ',['#1','#2'],''],
  ['研发',['实施','验收'],'设计系统无障碍支持'],
  ['移动平台设计系统第',['04','14','24','34'],'次'],
  ['总部项目统一设计规范工具组件',['开发','验收'],''],
  ['规范',['重点','通用'],'模块版本管理'],
] as const)('缩写保留可见差异与编号 %s', (head,diffs,tail) => {
  const entries = diffs.map(id=>({id,label:head+id+tail}))
  const names = compactDistinct(entries)
  for (const {id} of entries) expect(names.get(id)).toContain(id)
})

test('差异词处在中间或尾部时保留完整单词，不从单词中间截开', () => {
  const entries = ['Batch13','Batch14'].map(id=>({id,label:'设计系统工程组'+id+'共同验收标准'}))
  const labels = compactDistinct(entries)
  for (const {id} of entries) expect(labels.get(id)).toContain(id)
  const paths = ['fooOne','fooTwo'].map(id=>({id,label:'👩‍💻📁/client/src/features/'+id+'.ts'}))
  for (const {id} of paths) expect(compactDistinct(paths).get(id)).toContain(id)
})

test.each(['Batch04','Batch14','Web','App'])('窄处保留完整差异词 %s，宽处保留原名', id => {
  const entries = ['Batch04','Batch14','Web','App'].map(id=>({id,label:id.startsWith('Batch')
    ? '移动端 '+id+' 客户端质量验收' : id+' Design QA Review'}))
  const full = entries.find(e=>e.id===id)!.label
  expect(compactDistinct(entries,34).get(id)).toBe(full)
  const short = compactDistinct(entries,14).get(id)!
  expect(short).toContain(id)
  expect(short).toMatch(/^(移[动]?…Batch\d\d…?|(Web|App) Design…)$/)
})

test('路径短名与原名冲突时补足父目录差异，避免截断目录名', () => {
  const paths = ['04/client','研发公共基础平台 Sprint04 工程/client','研发公共基础平台 Sprint14 工程/client']
  const entries = paths.map(label=>({id:label,label}))
  const names = compactDistinct(entries)
  expect(names).toEqual(compactDistinct(entries.toReversed()))
  expect(names.get(paths[0]!)).toBe('04/client')
  expect(names.get(paths[1]!)).toMatch(/^.+04\/client$/)
  expect(names.get(paths[2]!)).toBe('14/client')
})

test('长中文父目录无分隔符时仍同时保留差异和短目录', () => {
  const entries = ['东区','西区'].map(id=>({id,label:'研发公共基础平台'+id+'/client'}))
  const names = compactDistinct(entries)
  for (const {id} of entries) expect(names.get(id)).toContain(id+'/client')
})

test('续聊预览保留问题后半句，标题仍用首句。只移除开头已绑定的点名',()=>{
  const question={text:'@甲 @乙 各自回答。换到新项目需要什么？联系 @甲。',mentions:[{start:0,end:2},{start:3,end:5}]}
  expect(threadQuestion(question)).toBe('各自回答。换到新项目需要什么？联系 @甲。')
  expect(threadTopic(question)).toBe('各自回答')
  expect(threadQuestion({text:'@甲 这是粘贴的普通文字'})).toBe('@甲 这是粘贴的普通文字')
})
