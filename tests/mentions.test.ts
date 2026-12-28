import { expect, test } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { composingInput, insertMention, mentionAt, editMentions, mentionedMembers } from '../src/ui/mentions.ts'

const { members, rooms } = testRoom()
const room = rooms[0]!
const coder = members[1]!
const review = {...coder,id:'review',name:'Codex Review', persona:{version:4, originalName:'Codex Review',instructions:''}}
const roles = [...members, review]
const find = (s:string, at=s.length) => mentionAt(s,at,room,roles)

test('在光标处点名，保留前后文、选区之外的空白与输入框默认对象', () => {
  const text = '请 @co看实现。'
  const at = text.indexOf('看')
  const choice = find(text,at)!
  expect(choice.matches.map(m=>m.member.id)).toEqual(['coder','review'])
  const draft=insertMention({text},choice,review)
  expect(draft.text).toBe('请 @Codex Review 看实现。')
  expect(draft.caret).toBe(draft.text.indexOf('看'))
  expect(draft.mentions).toEqual([{start:2,end:15,memberId:'review',version:4}])
  expect(mentionedMembers(draft,roles)).toEqual([review])
})

test('同一条多次点名按首次出现去重，正文增删移动锚点，修改姓名后解除对应绑定',()=>{
  const first = insertMention({text:'@'},find('@')!,coder)
  const pairText = first.text+'以及 @'
  const pair = insertMention({...first,text:pairText},find(pairText)!,review)
  const all = insertMention({...pair,text:pair.text+'@'},find(pair.text+'@')!,coder)
  expect(mentionedMembers(all,roles)).toEqual([coder,review])
  const moved=editMentions(all,'你好 '+all.text)
  expect(moved.mentions?.[0]?.start).toBe(3)
  const changed=editMentions(moved,moved.text.replace('@Codex Review','改名'))
  expect(mentionedMembers(changed,roles)).toEqual([coder])
  expect(changed.mentions).toHaveLength(2)
})

test.each(['hi@example.com','pnpm add @types/node','@/src/index.ts','@file.ts','`@Cod`','```ts\n@Cod','https://site/@Cod','\\@Cod'])(
  '邮箱、路径、代码和转义文字不打断输入 %s', text=>expect(find(text)).toBeUndefined())

test('输入完成的短名、中文空格分工、长名字可消歧，输入法组合不中断',()=>{
  expect(find('请@')!.matches).toHaveLength(3)
  const withDuty= {...room,team:[{memberId:'coder',duty:'开发 负责人'}]}
  const query='现在 @开发 负'
  expect(mentionAt(query,query.length,withDuty,roles)?.matches[0]?.member).toEqual(coder)
  expect(find('请 @Codex Review')?.matches[0]?.member).toEqual(review)
  expect(find('@Codex 现在')).toBeUndefined()
  expect(mentionAt('@Cod',4,{...room,kind:'coordinator'},roles)).toBeUndefined()
  expect(composingInput(false,{isComposing:true})).toBe(true)
  expect(composingInput(true,{isComposing:false})).toBe(true)
  expect(composingInput(false,{isComposing:false})).toBe(false)
})

test('明确补全后才生成收件人。粘贴、引用和仅有同名文本不会私下投递',()=>{
  const draft=editMentions({text:''},'@Codex 请看 @Codex Review')
  expect(mentionedMembers(draft,roles)).toEqual([])
  const bound=insertMention({text:'@'},find('@')!,coder)
  const moved=editMentions(bound,bound.text+'保留正文')
  expect(mentionedMembers(moved,roles)).toEqual([coder])
  expect(mentionedMembers(editMentions(moved,'改为普通消息'),roles)).toEqual([])
})

test('中文输入法的全角点名与半角一致。删除点名旁的空格仍保留中文正文',()=>{
  const draft=insertMention({text:'请＠Co'},find('请＠Co')!,coder)
  expect(draft.text).toEqual('请@Codex ')
  expect(mentionedMembers(editMentions(draft,'请@Codex确认'),roles)).toEqual([coder])
  expect(find('hello＠mail')).toBeUndefined()
})

test('已点名的角色后面接中文、标点或删除空格，不重开候选菜单，重新输入 @ 才继续选人',()=>{
  const bound=insertMention({text:'@'},find('@')!,coder)
  for(const text of ['@Codex','@Codex确认','@Codex，确认','@Codex 继续']) {
    const {mentions}=editMentions(bound,text)
    expect(mentionAt(text,text.length,room,roles,mentions)).toBeUndefined()
    expect(mentionedMembers({text,mentions},roles)).toEqual([coder])
  }
  const text = '@Codex请和 @Co'
  const {mentions}=editMentions(bound,text)
  expect(mentionAt(text,text.length,room,roles,mentions)?.start).toBe(text.lastIndexOf('@'))
  const changed=editMentions(bound,'@Code')
  expect(mentionAt(changed.text,5,room,roles,changed.mentions)?.matches[0]?.member).toBe(coder)
})
