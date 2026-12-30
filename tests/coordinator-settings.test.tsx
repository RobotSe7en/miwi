import { Children, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { initialSnapshot } from '../src/app/ports'
import { sidebarProjects, threadGroups } from '../src/ui/workspace-view'
import { Handover } from '../src/ui/Handover'
import { CoordinatorSettings } from '../src/ui/CoordinatorSettings'

// Run the draft edits during SSR, then invoke the final action on the rendered controls.
const settings = (...edits: string[]) => editSettings('林林', ...edits)
function editSettings(name:string, ...edits: string[]) {
  const snapshot = initialSnapshot()
  const room = {...snapshot.rooms[0]!,name,leadId:'old'}
  if (edits[0]==='自建') {
    edits.shift()
    room.id='self-created'
  }
  snapshot.rooms = [room, {kind:'chat' as const,chatVersion:0,authoritySeq:0,id:'project',name:'示例',leadId:'',createdAt:1}]
  snapshot.members = [{id:'new',name:'开发',driver:'codex',description:'',canWrite:true}]
  const projects = sidebarProjects(threadGroups(snapshot.rooms,[]),snapshot.members)
  snapshot.entries = [{sessionKey:'test',depth:0,authoritySeq:0,readOnly:false,id:'message',roomId:room.id,memberId:'old',status:'done',text:'你好',result:'收到',
    error:'',version:1,createdAt:1,updatedAt:1}]
  let handover: Parameters<typeof Handover>[0] | undefined
  const dispatch = vi.fn(async ()=>'')
  const close = vi.fn()
  const controls = new Map<string,{value?:string,disabled?:boolean,onClick?:()=>void,onChange?:(e:{target:{value:string}})=>void}>()
  function collect(nodes: ReactNode) {
    Children.forEach(nodes,node=>{
      if (!isValidElement<{children?:ReactNode,'aria-label'?:string,value?:string}>(node)) return
      const {children} = node.props
      if (node.type==='button' && typeof children==='string') controls.set(children,node.props)
      if (node.props['aria-label']) controls.set(node.props['aria-label'],node.props)
      collect(children)
    })
  }
  function Confirmation() {
    const dialog = Handover(handover!)
    collect(dialog.props.children)
    return dialog
  }
  function Form() {
    const form = CoordinatorSettings({room,snapshot,projects,members:snapshot.members,dispatch,close,openProject:async()=>undefined})
    controls.clear()
    if (form.type === Handover) {
      handover = form.props
      return <Confirmation />
    }
    collect(form.props.children)
    const edit = edits.shift()
    if (edit?.startsWith('=')) controls.get('称呼')!.onChange!({target:{value:edit.slice(1)}})
    else if (edit === '选项目') controls.get('协调 示例')!.onChange!({target:{value:''}})
    else if (edit === '换人') controls.get('角色')!.onChange!({target:{value:'new'}})
    else if (edit) controls.get(edit)!.onClick!()
    return form
  }
  const html = renderToStaticMarkup(<Form />)
  if (!handover) expect(html).toContain(name+'设置')
  expect(dispatch).not.toHaveBeenCalled()
  return {dispatch,close,controls,html}
}

test('撤销还原称呼，改回小维后取消不提交',()=>{
  expect(settings('=周周','还原').controls.get('称呼')?.value).toBe('林林')
  const {controls,close,dispatch} = settings('改回小维')
  expect(controls.get('称呼')?.value).toBe('小维')
  controls.get('取消')!.onClick!()
  expect(close).toHaveBeenCalledOnce()
  expect(dispatch).not.toHaveBeenCalled()
})
test('其他自建助理不提供改回小维的快捷操作',()=>{
  expect(editSettings('小北','自建').html).not.toContain('改回小维')
})

test('非法称呼阻止保存，改回小维需明确保存',()=>{
  const invalid = settings('=项目负责人')
  expect(invalid.html).toMatch(/role="alert">请换个称呼，以免和负责人混淆/)
  expect(invalid.controls.get('保存设置')?.disabled).toBe(true)
  const {controls,dispatch} = settings('改回小维')
  controls.get('保存设置')!.onClick!()
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({type:'setScope',name:'小维',leadId:'old'}))
})

test('同时改名、换人和换范围需要确认，确认时提交同一个草稿',()=>{
  const {controls,dispatch} = settings('=小川','换人','选项目','保存设置')
  controls.get('仅更换')!.onClick!()
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({type:'setScope',name:'小川',leadId:'new',projects:['project']}))
})

test.each(['W'.repeat(32),'维'.repeat(32)])('设置标题仅省略称呼，保留完整标题与关闭入口 %s', name=>{
  const {html} = editSettings(name)
  const heading = html.match(/<h2.*?<\/h2>/s)![0]
  expect(html).toContain('aria-label="'+name+'设置"')
  expect(heading).toContain('class="truncate">'+name+'</span><span>设置</span>')
  expect(html).toContain('aria-label="返回上一级"')
})

test('改回小维在称呼标签旁，输入与人选保持同一行',()=>{
  for (const edits of [[],['=小维A'],['=小维A','改回小维']]) {
    const {html} = editSettings('小维',...edits)
    const row = html.slice(html.indexOf('</h2>'),html.indexOf('class="scope-filter"'))
    expect(row).toContain('class="row')
    expect(row.includes('改回小维')).toBe(edits.length===1)
    if (edits.length===1) expect(row.indexOf('改回小维')).toBeLessThan(row.indexOf('<input'))
    expect(row).toContain('aria-label="角色"')
    expect(html).toContain('可委托的项目')
    expect(html).toContain('全部项目（含单聊）')
    expect(html).not.toContain('已选项目（含单聊）')
    expect(html).not.toContain('筛选项目')
    expect(html.match(/aria-label="添加项目" aria-haspopup="menu"/g)).toHaveLength(1)
  }
})

test('自建助理不可因同名而显示全部项目的聊天访问权',()=>{
  const {html}=editSettings('小维','自建')
  expect(html).toContain('已选项目（含单聊）')
  expect(html).not.toContain('全部项目（含单聊）')
})

test.each([[],['= 小维  '],['=新称呼','改回小维']])('没有改动时禁用保存，不应因原角色不可用而取消指定 %#', (...edits)=>{
  const {close,controls,dispatch} = editSettings('小维',...edits)
  expect(controls.get('保存设置')?.disabled).toBe(true)
  expect(close).not.toHaveBeenCalled()
  expect(controls.has('不再指定')).toBe(false)
  expect(dispatch).not.toHaveBeenCalled()
})

test.each([true,false])('交接与取消指定的文案按会话区分，跨项目 %s', coordinator=>{
  const room = coordinator ? initialSnapshot().rooms[0]! : {kind:'chat' as const,chatVersion:0,authoritySeq:0,id:'p',name:'项目',leadId:'',createdAt:1}
  const member = {id:'new',name:'开发',driver:'codex' as const,description:'',canWrite:true}
  for (const to of [member,null]) {
    const html = renderToStaticMarkup(<Handover room={room} entries={[]} to={to} dispatch={async()=>''} onClose={()=>{}} />)
    const title = coordinator ? (to ? '更换助理角色' : '取消助理角色') : (to ? '更换项目负责人' : '取消项目负责人')
    expect(html).toContain('aria-label="'+title+'"')
    expect(html).toContain('>'+(to ? '仅更换' : coordinator ? '不再指定' : '改为手动选择成员')+'</button>')
    if (coordinator) expect(html).not.toMatch(/项目负责人|手动选择成员/)
  }
})

test('从空称呼输入首字时沿用同一提示行，不插入或删除整行',()=>{
  const empty = editSettings('小维','=')
  const filled = editSettings('小维','=','=维')
  for (const {html} of [empty,filled]) {
    const hint = html.match(/aria-describedby="([^"]*coordinator-name-problem)"/)?.[1]
    expect(hint).toBeTruthy()
    expect(html).toContain('id="'+hint+'"')
  }
  expect(empty.html).toContain('请输入称呼')
  expect(filled.html).not.toContain('请输入称呼')
  expect(filled.controls.get('保存设置')?.disabled).toBe(false)
})
