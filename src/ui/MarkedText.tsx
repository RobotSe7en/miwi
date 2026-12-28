import type { ReactNode } from 'react'

// A mention is an explicit span, never a search for a name in the body.
export function MarkedText({
  text,
  mentions,
}: {
  text: string
  mentions?: { start: number; end: number }[]
}) {
  if (!mentions?.length) return text
  const parts: ReactNode[] = []
  let from = 0
  for (const { start, end } of mentions) {
    if (start > from) parts.push(text.slice(from, start))
    parts.push(<mark key={start}>{text.slice(start, end)}</mark>)
    from = end
  }
  return (
    <>
      {parts}
      {text.slice(from)}
    </>
  )
}
