import { renderToStaticMarkup } from 'react-dom/server'
import { test, expect } from 'vitest'
import * as icons from '../src/ui/icons'

test('每种本地符号有独立几何，五档尺寸保持圆笔端、颜色和根旋转空间', () => {
  const entries = Object.entries(icons)
  for (const size of [12,14,16,18,20]) {
    const shapes = new Set<string>()
    for (const [name,Icon] of entries) {
      const html = renderToStaticMarkup(<Icon size={size} />)
      const root = html.match(/^<svg [^>]*>/)?.[0]!
      expect(root,name).toContain('width="'+size+'"')
      expect(root).toContain('height="'+size+'"')
      expect(root).toMatch(/viewBox="[-.\d]+ [-.\d]+ [\d.]+ [\d.]+"/)
      expect(root).toContain('aria-hidden="true"')
      expect(root).toContain('currentColor')
      expect(root).toContain('stroke-linecap="round"')
      expect(root).toContain('stroke-linejoin="round"')
      expect(root).not.toContain('transform=')
      const geometry = html.slice(root.length,-6).replace(/ (?:class|id|fill|stroke)="[^"]*"/g,'')
      expect(geometry,name).toMatch(/<(?:path [^>]*d="[^"]+|rect |circle |line |polyline )/)
      expect(shapes.has(geometry),name).toBe(false)
      shapes.add(geometry)
    }
    const loading = renderToStaticMarkup(<icons.LoaderCircle size={size} className="spin" />)
    const [x,y,w,h] = loading.match(/viewBox="([^"]+)"/)![1]!.split(' ').map(Number)
    for (const [axis,center] of [['cx',x!+w!/2],['cy',y!+h!/2]])
      expect(loading).toContain(axis+'="'+center+'"')
    expect(loading).toContain('class="spin"')
    expect(loading).toContain('stroke-dasharray')
  }
  const linked = renderToStaticMarkup(<icons.Link2 size={14} role="img" aria-label="已纳入"><title>链接</title></icons.Link2>)
  expect(linked).toContain('<title>链接</title>')
  expect(linked).toContain('aria-label="已纳入"')
  expect(linked).not.toContain('aria-hidden="true"')
})

test('轮廓图标使用单色细线，保留省略号和停止等实心标记', () => {
  const solidMarks = ['Ellipsis','Square','CircleStop','List','Radio','CircleAlert','ShieldAlert','MessageCircleQuestion']
  for (const [name,Icon] of Object.entries(icons)) {
    const svg = renderToStaticMarkup(<Icon size={16}/>)
    expect(svg,name).not.toContain('fill-opacity')
    expect(svg.includes('fill="currentColor"'),name).toBe(solidMarks.includes(name))
    expect(svg.match(/stroke-width=/g),name).toHaveLength(1)
    if (['Check','ArrowUp','Plus','X','ChevronRight'].includes(name))
      expect(svg).not.toMatch(/<rect|<circle/)
  }
})

test('不同画框按实际像素统一线宽，小尺寸保底，加号、下拉和发送箭头略加重', () => {
  function stroke(Icon: typeof icons.PanelLeft, size: number) {
    const svg = renderToStaticMarkup(<Icon size={size}/>)
    const span = Number(attribute(svg,'viewBox')!.split(' ')[2])
    return Number(attribute(svg,'stroke-width')) * size / span
  }
  for (const Icon of [icons.PanelLeft, icons.FolderOpen, icons.Search, icons.MessageSquare, icons.Gear]) {
    expect(stroke(Icon,11)).toBeCloseTo(1.1)
    expect(stroke(Icon,16)).toBeCloseTo(1.3)
    expect(stroke(Icon,20)).toBeCloseTo(1.5)
  }
  expect(stroke(icons.Plus,16)).toBeCloseTo(1.4)
  expect(stroke(icons.ChevronDown,13)).toBeCloseTo(1.25)
  expect(stroke(icons.ArrowUp,19)).toBeCloseTo(1.8)
})

type Point = [number,number]
type Line = (from:Point,to:Point)=>void

// Evaluate extrema of the current icon vocabulary. Unknown commands must fail the check.
function pathPoints(d:string, line?:Line) {
  const tokens = d.match(/[a-z]|-?(?:\d*\.)?\d+/gi)!
  const points: Point[] = []
  let p:Point = [0,0], start = p, control = p
  let command = '', previous = ''
  const number = () => Number(tokens.shift())
  while (tokens.length) {
    if (/[a-z]/i.test(tokens[0]!)) command = tokens.shift()!
    const op = command.toUpperCase()
    const [x,y] = command===op ? [0,0] : p
    const pair = ():Point => [x+number(),y+number()]
    let end:Point
    if (op==='M') {
      start = end = pair()
      command = command==='M' ? 'L' : 'l'
    } else if ('LHVZ'.includes(op) && op) {
      end = op==='Z' ? start : op==='H' ? [x+number(),p[1]] : op==='V' ? [p[0],y+number()] : pair()
      line?.(p,end)
    } else if (['Q','T','C','S'].includes(op)) {
      const cubic = op==='C' || op==='S'
      const reflect = cubic ? ['C','S'] : ['Q','T']
      const a:Point = op==='C' || op==='Q' ? pair() : reflect.includes(previous)
        ? [2*p[0]-control[0],2*p[1]-control[1]] : p
      const b = cubic ? pair() : a
      control = b
      end = pair()
      // Convert a quadratic to a cubic, then solve the derivative along both axes.
      const poly = (i:0|1) => {
        const u = p[i], v = end[i]
        const c = cubic ? a[i] : (u+2*a[i])/3, f = cubic ? b[i] : (v+2*b[i])/3
        return [v-u+3*(c-f),3*(u-2*c+f),3*(c-u),u] as const
      }
      const axes = [poly(0),poly(1)]
      for (const [k,l,m] of axes) {
        const root = Math.sqrt(l*l-3*k*m)
        const roots = Math.abs(k)<1e-9 ? [-m/(2*l)] : [(-l+root)/(3*k),(-l-root)/(3*k)]
        for (const t of roots) if (t>0 && t<1)
          points.push(axes.map(([a,b,c,d])=>((a*t+b)*t+c)*t+d) as Point)
      }
    } else if (op==='A') {
      let rx = number(), ry = number()
      if (number()!==0) throw Error('Unsupported rotated arc')
      const large = number(), sweep = number()
      end = pair()
      // Normalize to a unit circle, applying the SVG radius correction for long chords.
      const dx = (p[0]-end[0])/(2*rx), dy = (p[1]-end[1])/(2*ry)
      const scale = Math.max(1,Math.hypot(dx,dy))
      const h = (large===sweep ? -1 : 1)*Math.sqrt(Math.max(0,1/(dx*dx+dy*dy)-1))
      const cx = (p[0]+end[0])/2 + rx*dy*h, cy = (p[1]+end[1])/2 - ry*dx*h
      rx *= scale
      ry *= scale
      const angle = ([u,v]:Point) => Math.atan2((v-cy)/ry,(u-cx)/rx)
      const tau = 2*Math.PI
      const distance = (a:number) => ((sweep ? 1 : -1)*(a-angle(p))+tau)%tau
      for (const a of [0,Math.PI/2,Math.PI,-Math.PI/2])
        if (distance(a)<=distance(angle(end))) points.push([cx+rx*Math.cos(a),cy+ry*Math.sin(a)])
    } else throw Error('Unsupported path command '+command)
    points.push(end)
    p = end
    previous = op
  }
  return points
}

function attribute(tag:string, key:string) {
  return tag.match(new RegExp(' '+key+'="([^"]+)"'))?.[1]
}
function clearance(svg:string) {
  const [x,y,w,h] = attribute(svg,'viewBox')!.split(' ').map(Number) as [number,number,number,number]
  const stroke = attribute(svg,'stroke-width')
  let margin = Infinity
  for (const [tag,kind] of svg.matchAll(/<(\w+) [^>]*>/g)) {
    if (kind==='svg') continue
    const n = (key:string)=>Number(attribute(tag,key))
    const half = attribute(tag,'stroke')==='none' ? 0 : Number(attribute(tag,'stroke-width') ?? stroke)/2
    const include = (u:number,v:number) => {
      margin = Math.min(margin, Math.min(u-x,v-y,x+w-u,y+h-v)-half)
    }
    if (kind==='path') for (const [u,v] of pathPoints(attribute(tag,'d')!)) include(u,v)
    else if (kind==='rect') {
      include(n('x'),n('y'))
      include(n('x')+n('width'),n('y')+n('height'))
    } else if (kind==='circle' || kind==='ellipse') {
      for (const sign of [-1,1]) include(n('cx')+sign*n(kind==='circle'?'r':'rx'),n('cy')+sign*n(kind==='circle'?'r':'ry'))
    } else throw Error('Unsupported element '+kind)
  }
  if (!Number.isFinite(margin)) throw Error('Invalid or missing icon geometry')
  return margin
}

test.each([12,14,16,18,20])('%ipx 的轮廓和圆笔端严格在画框内',size=>{
  for (const [name,Icon] of Object.entries(icons)) {
    const margin = clearance(renderToStaticMarkup(<Icon size={size}/>))
    expect.soft(margin,name).toBeGreaterThan(name==='UserRoundPlus' ? .45 : 0)
  }
})

test('终端提示符与底线按线长加权后接近中心，边缘仍有留白',()=>{
  const svg = renderToStaticMarkup(<icons.Terminal size={20}/>)
  let mass = 0, x = 0, y = 0
  for (const [,d] of svg.matchAll(/ d="([^"]+)"/g))
    pathPoints(d!,([a,b],[c,d])=>{
      const length = Math.hypot(c-a,d-b)
      mass += length
      x += length*(a+c)/2
      y += length*(b+d)/2
    })
  const [left,top,w,h] = attribute(svg,'viewBox')!.split(' ').map(Number)
  expect(Math.abs(x/mass-left!-w!/2)).toBeLessThan(.8)
  expect(Math.abs(y/mass-top!-h!/2)).toBeLessThan(.8)
  expect(clearance(svg)).toBeGreaterThan(1)
})

test('双人图标的两个肩部均为开放轮廓',()=>{
  const svg = renderToStaticMarkup(<icons.Users/>)
  expect(svg.match(/<circle /g)).toHaveLength(2)
  const shoulders = [...svg.matchAll(/ d="([^"]+)"/g)].map(match=>match[1]).join(' ')
  expect(shoulders.match(/m/gi)).toHaveLength(2)
  expect(shoulders).not.toMatch(/z/i)
})

test('最小尺寸的箭头和列表在笔端外仍有留白',()=>{
  for (const Icon of [icons.ArrowUp,icons.ArrowDown,icons.ArrowLeft,icons.ArrowRight,icons.List,icons.ListTree]) {
    const svg = renderToStaticMarkup(<Icon size={12}/>)
    const span = Number(attribute(svg,'viewBox')!.split(' ')[2])
    expect.soft(clearance(svg)*12/span,attribute(svg,'d')).toBeGreaterThan(.3)
  }
})
