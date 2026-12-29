import { readFileSync } from 'node:fs'
import { test, expect } from 'vitest'

const css = name => readFileSync('src/ui/'+name+'.css','utf8')
const desktop = ['base','conversation','composer','panels','team'].map(css).join('\n')
const pairing = css('pair')

// Only the flat color declarations of these controls participate, in source order.
function declarations(sheet, selectors) {
  const result = {}
  for (const [,list,body] of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!list.split(',').some(s=>selectors.includes(s.trim()))) continue
    for (const [,key,value] of body.matchAll(/([\w-]+)\s*:\s*([^;]+)/g))
      result[key === 'background-color' ? 'background' : key] = value.trim()
  }
  return result
}
function rgb(value, dark, vars) {
  const raw = value.replace(/var\((--[\w-]+)\)/g, (_,key)=>vars[key])
    .replace(/light-dark\(([^,]+),\s*([^)]+)\)/, (_,light,night)=>dark ? night : light)
  if (raw === 'white') return [255,255,255]
  expect(raw).toMatch(/^#(?:[a-f\d]{3}|[a-f\d]{6})$/i)
  return raw.slice(1).match(raw.length===4 ? /./g : /../g).map(x=>parseInt(x.length===1 ? x+x : x,16))
}
function luminance(color) {
  const linear = color.map(c=>c/255).map(c=>c<=.04045 ? c/12.92 : ((c+.055)/1.055)**2.4)
  return linear.reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],0)
}
function contrast(a,b) {
  const [lo,hi] = [a,b].map(luminance).sort((a,b)=>a-b)
  return (hi+.05)/(lo+.05)
}
const selected = '.library-item[aria-pressed=true]'
const toggle = '.tick input'
const cases = [
  ['.primary'], ['.send'], ['.send[data-queued]'], ['.stop-control'], ['[data-busy-draft] .stop-control'],
  ['#pair button'], [selected,' .library-check'], [toggle+':checked'], [toggle],
]
test('桌面与独立配对页的文字按钮共用 8px 圆角',()=>{
  for (const [sheet,scope,button] of [[desktop,':root','button'],[pairing,'#pair','#pair button']]) {
    expect(declarations(sheet,[scope])['--button-radius']).toBe('8px')
    expect(declarations(sheet,[button])['border-radius']).toBe('var(--button-radius)')
  }
})
for (const dark of [false,true]) {
  test((dark?'深':'浅')+'色下回到最新消息的箭头在悬停前后都清晰可见',()=>{
    const vars = declarations(desktop,[':root'])
    for (const selectors of [['.icon.jump'],['.icon.jump','.jump:enabled:hover']]) {
      const style = declarations(desktop,selectors)
      expect(contrast(rgb(style.color,dark,vars),rgb(style.background,dark,vars))).toBeGreaterThanOrEqual(3)
    }
  })
  test.each(cases)((dark?'深':'浅')+'色 %s 实色、状态与对比度', (target,suffix='')=>{
    const sheet = target.startsWith('#') ? pairing : desktop
    const vars = declarations(sheet,[':root','#pair'])
    const track = target.startsWith(toggle)
    const bases = [target]
    if (target.includes('.send')) bases.unshift('.primary','.send')
    if (target.includes('.stop-control')) bases.unshift('.stop-control')
    if (track) bases.unshift(toggle+'[type="checkbox"]',toggle)
    const colors = ['','hover','active','disabled'].map(state=>{
      const selectors = bases.flatMap(s=>[s,s+':'+state,s+':enabled:'+state]).map(s=>s+suffix)
      const style = declarations(sheet,selectors)
      const bg = rgb(style.background,dark,vars)
      const thumb = track && declarations(sheet,selectors.map(s=>s+'::after'))
      const ink = rgb(thumb ? thumb.background : style.color,dark,vars)
      expect(Number(style.opacity ?? 1)).toBe(1)
      expect(Math.max(...bg)-Math.min(...bg)).toBeLessThan(20)
      if (thumb) {
        expect(luminance(bg)).toBeGreaterThan(dark ? .035 : .4)
        expect(luminance(ink)).toBeGreaterThan(.9)
        // The fine edge defines the white knob on the palest tracks.
        const edge = thumb['border-color'] ? rgb(thumb['border-color'],dark,vars) : bg
        expect(contrast(edge,ink)).toBeGreaterThanOrEqual(3)
      } else {
        if (dark && state==='disabled') expect(luminance(bg)).toBeLessThan(.13)
        else expect(luminance(bg)).toBeGreaterThan(.48)
        expect(contrast(bg,ink)).toBeGreaterThanOrEqual(suffix || target.includes('stop') ? 3 : 4.5)
      }
      return bg.join()
    })
    expect(new Set(colors).size).toBe(4)
  })
  test('开关滑块保持明亮，灰色轨道与滑块位置同时区分状态 '+dark,()=>{
    const vars = declarations(desktop,[':root'])
    const base = toggle+'[type="checkbox"]'
    const off = rgb(declarations(desktop,[base,toggle]).background,dark,vars)
    const on = rgb(declarations(desktop,[base,toggle,toggle+':checked']).background,dark,vars)
    expect(dark ? luminance(on)-luminance(off) : luminance(off)-luminance(on)).toBeGreaterThan(.15)
    expect(declarations(desktop,[toggle+':checked::after']).transform).toBe('translateX(15px)')
  })
  test('配对页与桌面控件颜色同步 '+dark,()=>{
    const vars = declarations(css('base'),[':root'])
    const pairVars = declarations(pairing,['#pair'])
    const keys = Object.keys(vars).filter(key=>key.startsWith('--control'))
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys)
      expect(rgb(pairVars[key],dark,pairVars)).toEqual(rgb(vars[key],dark,vars))
  })
}
