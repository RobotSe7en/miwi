import { expect,test } from 'vitest'
import { selectionMenu, editMenu } from '../src/desktop/menu.ts'
import { selectedPassage } from '../src/ui/selection.ts'
import type {Entry} from '../src/app/public.ts'

test('选区限定在同一条消息的同一段，只读内容可引用，跨消息、工具行与流式半句不能冒充已交付结果',()=>{
  const entry={id:'msg',version:3,roomId:'r',status:'done',text:'描述',result:'正文很长'} as Entry
  const root={dataset:{quotePart:'result'},closest:()=>({dataset:{entryId:'msg'}})}
  const anchor={parentElement:{closest:()=>root}} as unknown as Node
  const selection={anchorNode:anchor,focusNode:anchor,isCollapsed:false,toString:()=> '正文'} as Selection
  expect(selectedPassage(selection,[entry])).toEqual({entryId:'msg',version:3,part:'result',text:'正文'})
  expect(selectedPassage(selection,[{...entry,status:'running'}])).toBeUndefined()
  expect(selectedPassage({...selection,focusNode:null} as Selection,[entry])).toBeUndefined()
  expect(selectedPassage({...selection,isCollapsed:true} as Selection,[entry])).toBeUndefined()
  expect(selectedPassage(selection,[{...entry,id:'elsewhere'}])).toBeUndefined()
  root.dataset.quotePart='text'
  expect(selectedPassage(selection,[{...entry,status:'running'}])?.part).toBe('text')
})

test('桌面原生菜单按上下文提供引用和复制，编辑框保留撤销、剪切和粘贴',()=>{
  const labels=selectionMenu(()=>{}).map(m=>m.role ?? m.label)
  expect(labels).toContain('引用所选内容')
  expect(labels).toContain('copy')
  expect(labels).not.toContain('cut')
  expect(editMenu().map(m=>m.role)).toEqual(expect.arrayContaining(['copy','cut','paste','undo','selectAll']))
})
