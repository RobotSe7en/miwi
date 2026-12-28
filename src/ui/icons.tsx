import type { ReactNode, SVGProps } from 'react'

type Props = Omit<SVGProps<SVGSVGElement>, 'transform'> & { size?: number | string }

// Ink is drawn on a 20-unit grid. Each aperture follows the mass of its glyph.
// Give fine lines a pixel floor at small sizes without thickening large symbols.
function symbol(body: ReactNode, viewBox: string, weight = 1.65) {
  const span = Number(viewBox.split(' ')[2])
  return function Icon({ size = 20, children, strokeWidth, ...props }: Props) {
    const px = typeof size === 'number' ? size : 20
    const width = Math.max(1.2, (px * .054 + .57) * weight / 1.65)
    return <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox={viewBox}
      fill="none" stroke="currentColor" strokeWidth={strokeWidth ?? width * span / px}
      strokeLinecap="round" strokeLinejoin="round"
      aria-hidden={props.role || props['aria-label'] || props['aria-labelledby'] || children ? undefined : true}
      {...props}>
      {children}
      {body}
    </svg>
  }
}

const shade = { fill: 'currentColor', fillOpacity: .19 }
const solid = { fill: 'currentColor', stroke: 'none' }

// Navigation and editing
export const Gear = symbol(<>
  <path d="M8.7 1.65h2.6l.64 1.95 1.58.66 1.84-.92 1.8 1.82-.92 1.82.66 1.58 1.95.64v2.6l-1.95.64-.66 1.58.92 1.82-1.8 1.82-1.84-.92-1.58.66-.64 1.95H8.7l-.64-1.95-1.58-.66-1.84.92-1.8-1.82.92-1.82-.66-1.58-1.95-.64V9.2l1.95-.64.66-1.58-.92-1.82 1.8-1.82 1.84.92 1.58-.66Z" />
  <circle cx="10" cy="10.5" r="3.2" />
</>, '-.5 0 21 21',1.55)
export const Sliders = symbol(<>
  <path d="M2.2 5.8h2.3m5.3 0h8M2.2 14.2h8m5.3 0h2.3" />
  <circle cx="7.15" cy="5.8" r="2.4" />
  <circle cx="12.85" cy="14.2" r="2.4" />
</>, '0 0 20 20',1.7)
export const ArrowUp = symbol(<path d="M10 17.2V3M3.8 9.2 10 3l6.2 6.2" />, '0.5 0.15 19 19', 2.1)
export const ArrowDown = symbol(<path d="M10 2.7v14.6m-6.1-6.1 6.1 6.1 6.1-6.1" />, '0 .45 20 20', 1.85)
export const ArrowLeft = symbol(<path d="M17.2 10H2.8m6.1-6.1L2.8 10l6.1 6.1" />, '-.4 0 20 20', 1.85)
export const ArrowRight = symbol(<path d="M2.8 10h14.4m-6.1-6.1 6.1 6.1-6.1 6.1" />, '.4 0 20 20', 1.85)
export const ArrowUpRight = symbol(<path d="M4 16 16 4M5.4 4H16v10.6" />, '.6 -.6 20 20', 1.85)
export const CornerDownRight = symbol(<path d="M3 3v5.5Q3 12 6.5 12H17m-4.5-4.5L17 12l-4.5 4.5" />, '0 .25 20 20')
export const CornerLeftUp = symbol(<path d="M17 16h-5.5Q8 16 8 12.5V3m-5 5 5-5 5 5" />, '-.6 -.2 20 20')
export const CornerUpLeft = symbol(<path d="M17 16v-4.5Q17 7 12.5 7H3m5 5L3 7l5-5" />, '-.25 -1 20 20')
export const ChevronDown = symbol(<path d="m4 7.3 6 6 6-6" />, '0 .6 20 20', 2.15)
export const ChevronUp = symbol(<path d="m4 12.7 6-6 6 6" />, '0 -.6 20 20', 2.15)
export const ChevronRight = symbol(<path d="m7.3 4 6 6-6 6" />, '.6 0 20 20', 2.15)
export const Check = symbol(<path d="m2.9 10.4 4.6 4.5 9.6-10" />, '0 .4 20 20', 2.2)
export const Plus = symbol(<path d="M3 10h14M10 3v14" />, '0 0 20 20', 1.95)
export const X = symbol(<path d="m4.6 4.6 10.8 10.8m0-10.8L4.6 15.4" />, '.25 .25 19.5 19.5', 1.95)
export const Square = symbol(<rect {...solid} x="2" y="2" width="16" height="16" rx="4" />, '0 0 20 20')
export const Maximize2 = symbol(<path d="M11.7 3H17v5.3M17 3l-5.6 5.6M8.3 17H3v-5.3M3 17l5.6-5.6" />, '.5 .5 19 19')
export const Minimize2 = symbol(<path d="M17 3l-5.3 5.3V3m0 5.3H17M3 17l5.3-5.3V17m0-5.3H3" />, '.5 .5 19 19')
export const LoaderCircle = symbol(
  <circle cx="10" cy="10" r="7.8" pathLength="100" strokeDasharray="74 26" strokeDashoffset="12" />,
  '0 0 20 20', 2.05)
export const RefreshCw = symbol(<path d="M17 8a7.25 7.25 0 0 0-13-2m13-3v5h-5M3 12a7.25 7.25 0 0 0 13 2M3 17v-5h5" />, '.25 .25 19.5 19.5', 1.8)
export const RotateCcw = symbol(<path d="M3 8a7.25 7.25 0 1 1 .6 5M3 3v5h5" />, '.4 .4 19 19', 1.85)

const windowFrame = <rect x="1.5" y="2.7" width="17" height="14.6" rx="3.6" />
export const PanelLeft = symbol(<>
  <path {...shade} stroke="none" d="M7.2 2.7v14.6H5.1q-3.6 0-3.6-3.6V6.3q0-3.6 3.6-3.6Z" />
  {windowFrame}<path d="M7.2 3v14" />
</>, '-.45 -.25 20.5 20.5')
export const PanelRight = symbol(<>
  <path {...shade} stroke="none" d="M12.8 2.7v14.6h2.1q3.6 0 3.6-3.6V6.3q0-3.6-3.6-3.6Z" />
  {windowFrame}<path d="M12.8 3v14" />
</>, '-.05 -.25 20.5 20.5')
export const SquarePen = symbol(<>
  <path d="M10 2.8H6Q2.5 2.8 2.5 6.3V14q0 3.5 3.5 3.5h7.7q3.5 0 3.5-3.5v-4" />
  <path {...shade} d="m8 9.8 7.1-7.1c1.6-1.6 3.8.6 2.2 2.2L10.2 12l-3 .8Z" />
</>, '0 0 20 20')
export const PencilLine = symbol(<>
  <path {...shade} d="M3 13 13.3 2.7q1.1-1.1 2.3.1l1.2 1.2q1.2 1.2.1 2.3L6.6 16.6l-4.5 1Z" />
  <path d="m11.9 4.2 3.5 3.5M11 17.5h6.5" />
</>, '-.25 .1 20 20', 1.55)
export const Search = symbol(<>
  <circle {...shade} cx="8.55" cy="8.55" r="6.25" /><path d="m13.1 13.1 4.6 4.6" strokeWidth="2.3" />
</>, '-.45 -.45 20 20', 1.85)
export const Quote = symbol(<path {...shade} d="M8.2 5.7v4c0 3.1-1.5 5-4.6 6.2l-.9-1.8q2.7-1.4 2.8-3.2H3.8q-1.7 0-1.7-1.7V5.7Q2.1 4 3.8 4h2.7q1.7 0 1.7 1.7Zm9.7 0v4c0 3.1-1.5 5-4.6 6.2l-.9-1.8q2.7-1.4 2.8-3.2h-1.7q-1.7 0-1.7-1.7V5.7q0-1.7 1.7-1.7h2.7q1.7 0 1.7 1.7Z" />, '0 -.7 20 20', 1.45)
export const Paperclip = symbol(<path d="m16.9 9.1-7.5 7.5a4.55 4.55 0 0 1-6.43-6.43l7.4-7.4a3.05 3.05 0 1 1 4.31 4.31L7.4 14.36a1.53 1.53 0 0 1-2.16-2.16l6.57-6.57" />, '-.9 -.35 20.5 20.5', 1.5)
export const Link2 = symbol(<path d="M7.1 5.4h-1a4.6 4.6 0 0 0 0 9.2h1m5.8 0h1a4.6 4.6 0 0 0 0-9.2h-1M6.6 10h6.8" />, '0 0 20 20', 1.9)
export const Copy = symbol(<>
  <rect {...shade} x="6.6" y="6.1" width="10.9" height="11.9" rx="2.8" />
  <path d="M3.6 13.4q-1.3-.5-1.3-2.4V5q0-3 3-3h5.3q1.7 0 2.4 1.3" />
</>, '-.1 .1 20 20')

// People and conversations
export const Companion = symbol(<>
  <path {...shade} d="M10 16.7c-4.6 0-8.4-2.6-8.4-7C1.6 6.1 4 3.4 7.3 3.4c3.1 0 5.1 2.6 5.1 5.4 0 2-1 3.4-2.4 3.4s-2.4-1.4-2.4-3.4c0-2.8 2-5.4 5.1-5.4 3.3 0 5.7 2.7 5.7 6.3 0 4.4-3.8 7-8.4 7Z" fillRule="evenodd" />
</>, '0 -.25 20 20', 1.75)
const portrait = <>
  <circle {...shade} cx="7.4" cy="6" r="3.6" />
  <path {...shade} d="M1.6 16c0-2.5 2.6-4.2 5.8-4.2s5.8 1.7 5.8 4.2q0 1.6-2.2 1.6H3.8q-2.2 0-2.2-1.6Z" />
</>
export const UserRoundPlus = symbol(<>
  <circle {...shade} cx="7" cy="5.9" r="3.35" />
  <path {...shade} d="M1.5 16c0-2.5 2.4-4.1 5.5-4.1s5.5 1.6 5.5 4.1q0 1.5-2 1.5h-7q-2 0-2-1.5Z" />
  <path d="M12.7 8.5h5.4M15.4 5.8v5.4" />
</>, '-.4 -.2 20.5 20.5')
export const UsersRound = symbol(<>{portrait}<path d="M13.8 3.3a3.3 3.3 0 0 1 0 6.2m1.6 2.7q3 1.1 3 3.6 0 1.5-2.1 1.5" /></>, '-.35 -.1 20.5 20.5', 1.55)
export const Users = symbol(<>
  <circle cx="6.4" cy="6.3" r="3.05" /><circle {...shade} cx="14.8" cy="7" r="2.45" />
  <path d="M1.5 16.8v-.6c0-2.8 2-4.2 4.9-4.2s4.9 1.4 4.9 4.2v.6" />
  <path d="M13 12.2q.8-.3 1.8-.3c2.3 0 3.8 1.5 3.8 3.8v.8" />
</>, '-.5 -.25 21 21')
export const MessageSquare = symbol(<path {...shade} d="M2 6q0-3.5 3.5-3.5h9Q18 2.5 18 6v5.4q0 3.5-3.5 3.5H9l-4.7 2.9v-3.2Q2 14 2 11.4Z" />, '0 -.5 20 20')
export const MessagesSquare = symbol(<>
  <path d="M5 12.3H4q-2.3 0-2.3-2.5V4.9q0-2.6 2.7-2.6h7q2.4 0 2.4 2.1" />
  <path {...shade} d="M6 9.4q0-2.5 2.6-2.5h7q2.7 0 2.7 2.5v4q0 2.3-2.1 2.4V18l-3.5-2.2H8.6Q6 15.8 6 13.3Z" />
</>, '.1 -.45 20 20')
export const MessageCircleQuestion = symbol(<>
  <path {...shade} d="M3 13.5a8 7.6 0 1 1 4 3L2.2 18Z" />
  <path d="M7.9 7.4c.3-2.5 4.4-2.5 4.4 0 0 1.8-2.3 1.7-2.3 3.5" />
  <circle {...solid} cx="10" cy="13.6" r="1" />
</>, '-.1 -.25 20 20')

// Folders share a folded back and a separate front pocket.
const tab = <path d="M1.6 11V5.3Q1.6 3 4 3h3q1 0 1.7.8l1 1q.5.5 1.5.5h4.9q2.3 0 2.3 2.3V11" />
const pocket = <path {...shade} d="M1.6 8.5h16.8v6.1q0 2.6-2.6 2.6H4.2q-2.6 0-2.6-2.6Z" />
export const FolderOpen = symbol(<>
  <path d="M1.9 15.7Q1.4 15 1.4 14V5.6Q1.4 3 4 3h3q1 0 1.8.9l.9.9q.6.6 1.6.6H15q2.3 0 2.3 2.3v1" />
  <path {...shade} d="M1.9 15.7 3.7 10q.4-1.3 2-1.3h11.7q1.8 0 1.3 1.7L17 15.6q-.5 1.6-2.4 1.6H4.1q-1.6 0-2.2-1.5Z" />
</>, '-.35 .05 20.5 20.5', 1.55)
export const FolderPlus = symbol(<>{tab}{pocket}<path d="M7.7 12.9h4.6M10 10.6v4.6" /></>, '-.25 .05 20.5 20.5', 1.55)
export const FolderInput = symbol(<>{tab}{pocket}<path d="M6 12.9h7.5m-2.3-2.3 2.3 2.3-2.3 2.3" /></>, '-.25 .1 20.5 20.5', 1.5)
export const FolderSearch = symbol(<>
  <path d="M1.5 11V5q0-2.4 2.4-2.4h3q1 0 1.7.8l1 1q.5.5 1.5.5h4.3q2.3 0 2.3 2.3v.7" />
  <path {...shade} stroke="none" d="M8.7 16.6H4q-2.5 0-2.5-2.5V8h16.2v1.4a5.5 5.5 0 0 0-9 7.2Z" />
  <path d="M8.7 16.6H4q-2.5 0-2.5-2.5V8h16.2" />
  <circle cx="13.6" cy="13.2" r="3.25" /><path d="m16 15.6 2.7 2.7" />
</>, '-.35 -.1 20.5 20.5', 1.5)
export const Archive = symbol(<>
  <rect {...shade} x="1.65" y="3" width="16.7" height="4.4" rx="1.6" />
  <path d="M3 7.6v6.6Q3 17 5.8 17h8.4q2.8 0 2.8-2.8V7.6M8 11h4" />
</>, '0 -.25 20 20')
export const Trash2 = symbol(<>
  <path d="M2.3 5h15.4M7 5V3.7q0-1.8 1.8-1.8h2.4q1.8 0 1.8 1.8V5" />
  <path {...shade} d="m4 5 .9 10.5Q5.1 18 7.6 18h4.8q2.5 0 2.7-2.5L16 5Z" />
  <path d="m8 8.6.3 5.9m3.7-5.9-.3 5.9" />
</>, '0 -.3 20 20', 1.55)

const page = <>
  <path d="M3.4 4.5q0-2.8 2.8-2.8h5.1l5.3 5.2v8.6q0 2.8-2.8 2.8H6.2q-2.8 0-2.8-2.8Z" />
  <path {...shade} d="M11.3 1.7V5q0 1.9 1.9 1.9h3.4Z" />
</>
export const FileCheck2 = symbol(<>{page}<path d="m6.9 12 2.2 2.2 4.2-4.4" /></>, '-.1 .1 20 20', 1.55)
export const FileX2 = symbol(<>{page}<path d="m7.8 9.9 4.4 4.4m0-4.4-4.4 4.4" /></>, '-.1 .15 20 20', 1.6)
export const FileCode2 = symbol(<>{page}<path d="m8.4 9.7-2.2 2.4 2.2 2.4m3.2-4.8 2.2 2.4-2.2 2.4" /></>, '-.1 .2 20 20', 1.45)
const openPage = <>
  <path d="M8.3 18H5q-2.6 0-2.6-2.7V4.6Q2.4 2 5 2h5.5l5 5v1" />
  <path {...shade} d="M10.5 2v3.1Q10.5 7 12.4 7h3.1Z" />
</>
export const FileSearch = symbol(<>{openPage}
  <circle {...shade} cx="12.3" cy="12.8" r="3.4" /><path d="m14.8 15.3 3.1 3" />
</>, '-.5 -.05 20.5 20.5', 1.55)
export const FilePenLine = symbol(<>{openPage}
  <path d="M5.7 10h3.6M5.7 13.3H8" />
  <path {...shade} d="m11.2 15.1 4.7-4.7q1-1 2 0t0 2l-4.7 4.7-2.8.8Z" />
</>, '-.45 -.15 20.5 20.5', 1.45)

// Source, tools and connections
export const CodeXml = symbol(<path d="m5.6 5.9-4 4.1 4 4.1m8.8-8.2 4 4.1-4 4.1M11.9 3 8.1 17" />, '0 0 20 20', 1.7)
export const List = symbol(<>
  <path d="M7.4 4.5h10M7.4 10h10M7.4 15.5h10" />
  {[4.5,10,15.5].map(y=><circle key={y} {...solid} cx="3" cy={y} r="1.25" />)}
</>, '0 .25 19.5 19.5', 1.8)
export const ListTree = symbol(<>
  <path d="M2 3.7h6.7M4.2 7v7.2q0 2.1 2.1 2.1h1.1M4.2 10h3.2M10.8 10H18m-7.2 6.3H18" />
</>, '-.2 .2 20 20', 1.8)
export const GitBranch = symbol(<>
  <path d="M4.9 6.7v6.6m0-.1c0-4 10.2-.5 10.2-6.5" />
  <circle {...shade} cx="4.9" cy="4.3" r="2.4" /><circle {...shade} cx="4.9" cy="15.7" r="2.4" />
  <circle cx="15.1" cy="4.3" r="2.4" />
</>, '-.85 -.3 20 20')
export const GitPullRequest = symbol(<>
  <path d="M4 6.8v6.4M16 13.2V8q0-3.6-3.7-3.6h-2m2.4-2.5-2.5 2.5 2.5 2.5" />
  <circle cx="4" cy="4.4" r="2.3" /><circle cx="4" cy="15.6" r="2.3" />
  <circle {...shade} cx="16" cy="15.6" r="2.3" />
</>, '-.2 -.15 20 20', 1.55)
export const Terminal = symbol(<path d="M4 3.6 9.7 8.9 4 14.2M10 14.2h7.6" />, '-.15 .15 20 20', 1.95)
export const SquareTerminal = symbol(<>
  <rect {...shade} x="1.6" y="2.4" width="16.8" height="15.2" rx="4" />
  <path d="m5.4 7 3.1 3-3.1 3m5.4 0h3.8" />
</>, '0 0 20 20')
export const Wrench = symbol(<>
  <path {...shade} d="M9.1 8.2A5.4 5.4 0 0 1 15.6 2L12 5.6l.5 2 2 .5L18 4.6a5.4 5.4 0 0 1-6.2 6.5l-6.2 6.2c-2 2-4.9-.9-2.9-2.9Z" />
</>, '.15 -.2 20 20', 1.55)
export const Cable = symbol(<>
  <path d="M5 11.5V6q0-3.4 3.4-3.4h2M15 8.5V14q0 3.4-3.4 3.4h-2" />
  <rect {...shade} x="2.3" y="11.5" width="5.4" height="4.3" rx="1.2" />
  <rect {...shade} x="12.3" y="4.2" width="5.4" height="4.3" rx="1.2" />
  <path d="M5 15.8V18M15 2v2.2" />
</>, '0 0 20 20', 1.6)
export const Globe = symbol(<>
  <circle cx="10" cy="10" r="8" />
  <ellipse {...shade} cx="10" cy="10" rx="3.4" ry="8" /><path d="M2 10h16" />
</>, '0 0 20 20', 1.5)
export const Radio = symbol(<>
  <circle {...solid} cx="10" cy="10" r="2.15" />
  <path d="M6.4 6.4a5.1 5.1 0 0 0 0 7.2m7.2 0a5.1 5.1 0 0 0 0-7.2M4 4a8.5 8.5 0 0 0 0 12m12 0a8.5 8.5 0 0 0 0-12" />
</>, '0 0 20 20', 1.6)
export const Smartphone = symbol(<>
  <rect x="4.2" y="1.4" width="11.6" height="17.2" rx="3.1" />
  <path {...shade} stroke="none" d="M5 13.5h10v2a2.3 2.3 0 0 1-2.3 2.3H7.3A2.3 2.3 0 0 1 5 15.5Z" />
  <path d="M8.5 4h3m-3.2 11.6h3.4" />
</>, '0 0 20 20', 1.6)
export const KeyboardOff = symbol(<>
  <path d="M6.7 4H16q2.5 0 2.5 2.5v7q0 .8-.4 1.4M1.7 6q-.2.5-.2 1v6.5Q1.5 16 4 16h9.3M2 2l16 16" />
  <path d="M9.8 7.5h.1m2.5 0h.1m2.5 0h.1m0 2.8h-.1M5 10.3h.1M7 13h3" strokeWidth="1.9" />
</>, '0 0 20 20', 1.5)

// Execution and review
const ring = <circle {...shade} cx="10" cy="10" r="8.1" />
const alert = <><path d="M10 6.1v4.5" /><circle {...solid} cx="10" cy="14" r="1.05" /></>
export const CircleAlert = symbol(<>{ring}{alert}</>, '0 0 20 20', 1.75)
export const CircleStop = symbol(<>{ring}<rect {...solid} x="6.9" y="6.9" width="6.2" height="6.2" rx="1.55" /></>, '0 0 20 20')
export const CircleX = symbol(<>{ring}<path d="m7.3 7.3 5.4 5.4m0-5.4-5.4 5.4" /></>, '0 0 20 20', 1.75)
export const Clock3 = symbol(<>{ring}<path d="M10 5.3v5.1h3.8" /></>, '0 0 20 20')
const shield = <path {...shade} d="M10 1.6c2.3 1.6 4.4 2.3 7.2 2.8v4.2c0 5.1-3.1 8-7.2 9.9-4.1-1.9-7.2-4.8-7.2-9.9V4.4C5.6 3.9 7.7 3.2 10 1.6Z" />
export const ShieldAlert = symbol(<>{shield}{alert}</>, '0 -.25 20 20')
export const ShieldCheck = symbol(<>{shield}<path d="m6.7 9.7 2.2 2.2 4.6-4.7" /></>, '0 -.35 20 20', 1.75)
