import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Entry, ExecutionStep } from '../src/app/public'
import { ExecutionDetails } from '../src/ui/ExecutionDetails'

// Node-only render passes. Capture the actual button callbacks and retain hook state
// across passes for the same mounted turn, without a browser or DOM.
const view = vi.hoisted(() => ({
  buttons: new Map<string, () => void>(),
  toggles: [] as Array<() => void>,
  list: undefined as HTMLElement | undefined,
  scroll: () => {},
  layouts: [] as Array<() => void>,
  state: [] as unknown[],
  cursor: 0,
  effects: [] as Array<() => void>,
}))
vi.mock('react/jsx-dev-runtime', async importActual => {
  const runtime = await importActual<typeof import('react/jsx-dev-runtime')>()
  return {...runtime, jsxDEV(...args: Parameters<typeof runtime.jsxDEV>) {
    const [type, value] = args
    const props = value as Record<string, unknown>
    if (type === 'button' && props.onClick)
      view.buttons.set(String(props.className), props.onClick as () => void)
    if (props.className === 'step-toggle') view.toggles.push(props.onClick as () => void)
    if (type === 'ol' && view.list) {
      (props.ref as { current: HTMLElement }).current = view.list
      const onScroll = props.onScroll as (event: { currentTarget: HTMLElement }) => void
      view.scroll = () => onScroll({ currentTarget: view.list! })
    }
    return runtime.jsxDEV(...args)
  }}
})
vi.mock('react', async importActual => {
  const react = await importActual<typeof import('react')>()
  return {
    ...react,
    useEffect(effect: () => void) { view.effects.push(effect) },
    useRef(initial: unknown) {
      const i = view.cursor++
      return view.state[i] ??= { current: initial }
    },
    useLayoutEffect(effect: () => void, deps: unknown[]) {
      const i = view.cursor++
      const last = view.state[i] as unknown[] | undefined
      if (!last || deps.some((value, j) => value !== last[j])) view.layouts.push(effect)
      view.state[i] = deps
    },
    useState(initial: unknown) {
      if (initial === Date.now) return react.useState(Date.now)
      const i = view.cursor++
      if (!(i in view.state)) view.state[i] = typeof initial === 'function' ? initial() : initial
      return [view.state[i], (next: unknown) => {
        view.state[i] = typeof next === 'function' ? next(view.state[i]) : next
      }]
    },
  }
})

beforeEach(() => {
  view.state = []
  view.list = undefined
  view.layouts = []
  view.toggles = []
})

test.each([
  { index: 0, top: 110, height: 120, scrollHeight: 590, position: 300 },
  { index: 2, top: 220, height: 160, scrollHeight: 590, position: 380 },
  { index: 3, top: 260, height: 320, scrollHeight: 780, position: 460 },
])('展开步骤 $index 后保持阅读位置，回到最新后继续跟随', ({ index, top, height, scrollHeight, position }) => {
  const entry = { id:'live', status:'running', createdAt:1 } as Entry
  const offsets = new Map<string, number>()
  const command = (index: number, detail: string): ExecutionStep =>
    ({ index, at:1, state:'running', kind:'command', detail, command:detail, output:'result' })
  let steps = [command(0,'first'), command(2,'middle'), command(3,'last')]
  const list = {
    top: 0, clientHeight: 200, scrollHeight: 500,
    get scrollTop() { return this.top },
    set scrollTop(y: number) { this.top = Math.max(0, Math.min(y, this.scrollHeight - this.clientHeight)) },
    getBoundingClientRect: () => ({ top:100, bottom:300 }),
    querySelector: (selector: string) => selector === `[data-step-index="${index}"]` ? {
      getBoundingClientRect: () => ({ top, bottom:top + height, height }),
    } : null,
  }
  view.list = list as unknown as HTMLElement
  const draw = () => {
    view.cursor = 0
    view.buttons.clear()
    view.toggles = []
    const html = renderToStaticMarkup(<ExecutionDetails entry={entry} open setOpen={()=>{}}
      live={{steps}} stepOffsets={offsets} readHistory={()=>{}}/>)
    view.layouts.splice(0).forEach(effect => effect())
    return html
  }
  expect(draw()).not.toContain('最新步骤')
  expect(list.scrollTop).toBe(300)
  const target = steps.findIndex(step => step.index === index)
  view.toggles[target]!()
  list.scrollHeight = scrollHeight
  expect(draw()).toContain('$ ' + steps[target]!.command)
  expect(list.scrollTop).toBe(position)
  // A reveal near the bottom can fire scroll before or after the next tool.
  if (index === 2) view.scroll()
  expect(offsets.get(entry.id)).toBe(position)
  if (index === 2) expect(draw()).not.toContain('最新步骤')
  for (const name of ['alpha', 'beta']) {
    const before = list.scrollTop
    const next = steps.length + 1
    steps = [...steps, command(next, name), { ...command(next + 1, 'done'), state: 'done' }]
    list.scrollHeight += 60
    draw() // Apply layout updates after the list grows without a scroll event.
    const html = draw()
    expect(list.scrollTop).toBe(before)
    expect(html).toContain('最新步骤')
    expect(html.split('</ol>')[1]).toContain('运行命令 ' + name)
    list.scrollTop -= 40
    view.scroll()
  }
  view.buttons.get('steps-latest')!()
  expect(list.scrollTop).toBe(list.scrollHeight - list.clientHeight)
  expect(offsets.get(entry.id)).toBe(-1)
  steps = [...steps, command(8,'again')]
  list.scrollHeight += 60
  expect(draw()).not.toContain('最新步骤')
  expect(list.scrollTop).toBe(list.scrollHeight - list.clientHeight)
})

test('头部可折叠，命令可单独展开并跨实时输出、结束与失败回放保留', async () => {
  const entry = { id:'turn', status:'running', createdAt:1, updatedAt:2 } as Entry
  const step: ExecutionStep = { index:0, at:1, state:'running', kind:'command', detail:'rg', command:'rg pattern src' }
  let open = true
  let live: { steps: ExecutionStep[]; permission?: { description: string; requestId: string } } | undefined = { steps:[step] }
  const draw = () => {
    view.cursor = 0
    view.buttons.clear()
    view.effects = []
    return renderToStaticMarkup(<ExecutionDetails entry={entry} open={open}
      setOpen={(_,value)=>{open=value}} live={live} stepOffsets={new Map()} readHistory={()=>{}}/>)
  }
  expect(draw()).not.toContain('step-drawer')
  view.buttons.get('progress-line')!()
  expect(draw()).not.toContain('执行步骤')
  view.buttons.get('progress-line')!()
  draw()
  view.buttons.get('step-toggle')!()
  expect(draw()).toContain('等待输出')
  live.permission = {description:'rg pattern src', requestId:'permit'}
  expect(draw()).toContain('等待授权')
  expect(draw()).not.toContain('等待输出')
  delete live.permission
  expect(draw()).not.toContain('最新步骤')
  expect(draw()).toContain('aria-label="复制命令"')
  expect(draw()).not.toContain('正在运行命令 rg')
  expect(draw()).not.toContain('<code>rg</code>')
  step.output = 'line one'
  expect(draw()).toContain('line one')
  entry.status = 'done'
  entry.stepCount = 1
  Object.assign(step,{state:'failed',output:'last line',exitCode:2,truncated:true,summary:'1 项失败'})
  const steps = vi.fn(async () => [{...step}])
  vi.stubGlobal('window', {room:{steps}})
  try {
    draw()
    view.effects.forEach(effect => effect())
    await Promise.resolve()
    expect(steps).toHaveBeenCalledWith('turn')
  } finally {
    vi.unstubAllGlobals()
  }
  live = undefined
  const html = draw()
  expect(html).not.toContain('最新步骤')
  for (const expected of ['失败','step-drawer','step-command','$ rg pattern src','step-output','last line','仅保留最近输出','退出码 2','1 项失败'])
    expect(html).toContain(expected)
  view.buttons.get('step-toggle')!()
  expect(draw()).not.toContain('last line')
})

test('命令行优先显示实际内容，短耗时和失败详情可按需查看', () => {
  const entry = { id:'commands', status:'running', createdAt:1 } as Entry
  const steps: ExecutionStep[] = [
    {index:0,at:1,kind:'command',state:'done',durationMs:24,detail:'cat a.ts && ls',command:'cat a.ts && ls',files:['a.ts','other.ts']},
    {index:1,at:2,kind:'command',state:'failed',durationMs:0,detail:'node --test',summary:'0 项通过，1 项失败',exitCode:1},
    {index:2,at:3,kind:'command',state:'done',durationMs:1200,detail:'pnpm build'},
    {index:3,at:4,kind:'command',state:'done'},
    {index:4,at:5,kind:'read',state:'done',files:['README.md'],command:'cat README.md'},
    {index:5,at:6,kind:'command',state:'done',detail:'ls -la cat src/ui.ts',command:'ls -la\ncat src/ui.ts'},
  ]
  const rows = () => {
    view.cursor = 0
    view.toggles = []
    return renderToStaticMarkup(<ExecutionDetails entry={entry} open setOpen={()=>{}}
      live={{steps}} stepOffsets={new Map()} readHistory={()=>{}}/>).match(/<li [^]*?<\/li>/g)!
  }
  const visible = (html:string) => html.replace(/<[^>]+>/g,'').replaceAll('&amp;', '&')
  const list = rows()
  expect.soft(visible(list[0]!)).toContain('cat a.ts && ls')
  expect.soft(visible(list[0]!).match(/a\.ts/g)).toHaveLength(1)
  expect.soft(visible(list[0]!)).toContain('other.ts')
  expect.soft(visible(list[0]!)).not.toMatch(/毫秒|运行命令/)
  expect.soft(list[0]).toContain('24 毫秒')
  expect.soft(visible(list[1]!)).toBe('node --test失败')
  expect.soft(visible(list[2]!)).toBe('pnpm build1 秒')
  expect.soft(visible(list[3]!)).toBe('运行命令')
  expect.soft(list[3]).not.toContain('<button')
  expect(visible(list[4]!)).toBe('读取README.md')
  expect.soft(visible(list[5]!)).toBe('ls -la ↵ cat src/ui.ts')
  view.toggles[1]!()
  const expanded = rows()
  expect.soft(visible(expanded[1]!)).toContain('退出码 1')
  expect.soft(visible(expanded[1]!)).toContain('1 项失败')
  expect.soft(visible(expanded[1]!).match(/node --test/g)).toHaveLength(1)
  view.toggles[1]!()
  view.toggles[0]!()
  expect.soft(visible(rows()[0]!)).toContain('24 毫秒')
})

test('没有任何工具时只显示活动，不展示会吞掉后续实时流的空箭头', () => {
  view.state = []
  view.cursor = 0
  view.buttons.clear()
  const entry = {id:'active',status:'running',createdAt:1} as Entry
  const setOpen = vi.fn()
  const html = renderToStaticMarkup(<ExecutionDetails entry={entry} open setOpen={setOpen}
    live={{activity:'正在查找'}} stepOffsets={new Map()} readHistory={()=>{}}/>)
  expect(html).toContain('正在查找')
  expect(view.buttons.has('progress-line')).toBe(false)
  expect(setOpen).not.toHaveBeenCalled()
})

test('普通工具可在拿到结果之前打开，在同一行查看参数、进度和返回结果',()=>{
  const entry = { id:'tool', status:'running', createdAt:1 } as Entry
  const step: ExecutionStep = { index:0, at:1, state:'running', kind:'tool', detail:'lookup',
    tool:'docs.lookup', parameters:'{"page":2}', progressLog:[{at:2,text:'加载第二页'}] }
  const draw=()=>{
    view.cursor=0
    view.toggles=[]
    return renderToStaticMarkup(<ExecutionDetails entry={entry} open setOpen={()=>{}}
      live={{steps:[step]}} stepOffsets={new Map()} readHistory={()=>{}} />)
  }
  expect(draw()).toContain('docs.lookup')
  view.toggles[0]!()
  expect(draw()).toMatch(/调用参数[\s\S]*page[\s\S]*执行过程[\s\S]*加载第二页/)
  step.output='提前收到'
  expect(draw()).toContain('提前收到')
  step.state='done'
  step.output='最后结果'
  const html=draw()
  expect(html).toMatch(/返回结果[\s\S]*最后结果/)
  expect(html).not.toContain('提前收到')
  expect(html).toContain('加载第二页')
})


test.each([['thinking', '原生思考'], ['summary', '思考摘要']] as const)(
  '%s 展开后显示完整内容，收起仍展示最新流式文字', (kind, label) => {
    const entry = { id:'test', status:'running', createdAt:1, updatedAt:2 } as Entry
    const step: ExecutionStep = { index:0, at:1, state:'running', kind, detail:'**核对版本**\n处理重复片段' }
    const draw = (open: boolean) => {
      view.cursor = 0
      return renderToStaticMarkup(<ExecutionDetails entry={entry} open={open}
        setOpen={()=>{}} live={{steps:[step],activity:'正在思考'}} stepOffsets={new Map()} readHistory={()=>{}}/>)
    }
    expect(draw(false)).toContain(label + ' · 处理重复片段')
    step.detail += '和缺口'
    expect(draw(false)).toContain(label + ' · 处理重复片段和缺口')
    const html = draw(true)
    expect(html).toContain('data-note="' + kind + '"')
    expect(html).toContain(label)
    expect(html).toContain('核对版本')
    expect(html).toContain('处理重复片段和缺口')
  },
)
