import { createContext, useContext, useState, type MouseEvent, type ReactNode } from 'react'
import { externalLink, type ReplyPart } from '../app/public'
import { relativeFile } from './reply-blocks'
import { Link2 } from './icons'

export const FileNavigation = createContext<{
  root: string
  open: (name: string) => void
  inspect?: (name: string) => void
  image?: (name: string) => Promise<string | undefined>
} | undefined>(undefined)

// Fragment navigation must not change the app URL or select another message.
export function jumpTo(event: MouseEvent<HTMLAnchorElement>) {
  event.preventDefault()
  const target = document.getElementById(event.currentTarget.getAttribute('href')!.slice(1))
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'nearest' })
}

export function ReplyLink({ url, title, prefix, children }: {
  url: string; title?: string; prefix: string; children: ReactNode
}) {
  const navigation = useContext(FileNavigation)
  const href = externalLink(url)
  if (href) return (
    <a href={href} title={title ? title + '\n' + href : href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
  if (url.startsWith('#')) {
    try {
      const id = prefix + 'heading-' + decodeURIComponent(url.slice(1))
      return <a href={'#' + id} title={title} onClick={jumpTo}>{children}</a>
    } catch {
      return children
    }
  }
  const name = navigation && relativeFile(navigation.root, url)
  if (navigation && name) return (
    <button type="button" className="file-link" title={'打开文件 ' + name}
      aria-label={'打开文件 ' + name} onClick={() => navigation.open(name)}>
      {children}
    </button>
  )
  return /^file:\/\/\//i.test(url)
    ? <code className="file-ref" title={url.slice(7)}>{children}</code>
    : children
}

type ImagePart = Extract<ReplyPart, { kind: 'image' }>

// An image in a reply is not permission to read a file or contact a server.
// Only inline raster data can be displayed before the user requests a preview.
export function ReplyImage({ image: { url, title, alt }, linked }: { image: ImagePart; linked: boolean }) {
  const navigation = useContext(FileNavigation)
  const [src, setSrc] = useState<string>()
  const [failed, setFailed] = useState(false)
  const embedded = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z\d+/]+=*$/i.test(url)
  const remote = externalLink(url)
  const file = navigation && relativeFile(navigation.root, url)
  const local = file && /\.(?:png|jpe?g|gif|webp)$/i.test(file) && navigation?.image
  if (failed || linked && !embedded) return <span title={failed ? '图片加载失败' : title}>{alt}</span>
  if (embedded || src) return (
    <span className="reply-image" title={title}>
      <img alt={alt} src={embedded ? url : src} referrerPolicy="no-referrer" loading="lazy"
        onError={() => setFailed(true)} />
      <span>{alt}</span>
    </span>
  )
  if (!remote?.startsWith('https:') && !local)
    return <ReplyLink url={url} title={title} prefix="">{alt}</ReplyLink>
  async function load() {
    const result = local ? await local(file).catch(() => undefined) : remote
    if (result) setSrc(result)
    else setFailed(true)
  }
  return (
    <button type="button" className="reply-image-load" aria-label={'加载图片 ' + alt}
      title={'加载图片 ' + (remote ?? file)} data-source={remote ? new URL(remote).host : file}
      onClick={() => void load()}>
      <Link2 size={14} />{alt}
    </button>
  )
}
