import { memo, useId, type ReactNode } from 'react'
import { replyBlocks, type ReplyBlock, type ReplyPart } from '../app/public'
import { CopyAction } from './controls'
import { CornerUpLeft } from './icons'
import { jumpTo, ReplyImage, ReplyLink } from './ReplyLink'

export { FileNavigation } from './ReplyLink'

function renderParts(parts: ReplyPart[], prefix: string, linked = false): ReactNode {
  return parts.map((part, i) => {
    if (typeof part === 'string') return part
    switch (part.kind) {
      case 'break':
        return <br key={i} />
      case 'code':
        return <code key={i}>{part.text}</code>
      case 'strong':
      case 'em':
      case 'del': {
        const Tag = part.kind
        return <Tag key={i}>{renderParts(part.parts, prefix, linked)}</Tag>
      }
      case 'link':
        return (
          <ReplyLink key={i} url={part.url} title={part.title} prefix={prefix}>
            {renderParts(part.parts, prefix, true)}
          </ReplyLink>
        )
      case 'image':
        return <ReplyImage key={i + ':' + part.url} image={part} linked={linked} />
      case 'reference': {
        const id = prefix + 'ref-' + part.number + '-' + part.occurrence
        if (linked) return <sup key={i} id={id} tabIndex={-1}>{part.number}</sup>
        return (
          <sup key={i}>
            <a id={id} href={'#' + prefix + 'note-' + part.number}
              aria-label={'脚注 ' + part.number} onClick={jumpTo}>{part.number}</a>
          </sup>
        )
      }
    }
  })
}

// Execution notes appear inside a line of activity, not in a message container.
export function Inline({ text }: { text: string }) {
  const prefix = useId()
  const blocks = replyBlocks(text)
  return blocks.length === 1 && blocks[0]?.kind === 'paragraph'
    ? renderParts(blocks[0].parts, prefix)
    : text
}

function renderBlocks(blocks: ReplyBlock[], prefix: string): ReactNode {
  return blocks.map((block, i) => {
    switch (block.kind) {
      case 'paragraph':
        return <p key={i}>{renderParts(block.parts, prefix)}</p>
      case 'heading': {
        const Heading = `h${block.level}` as const
        return (
          <Heading key={i} tabIndex={-1} id={prefix + 'heading-' + block.anchor}>
            {renderParts(block.parts, prefix)}
          </Heading>
        )
      }
      case 'rule':
        return <hr key={i} />
      case 'quote':
        return <blockquote key={i}>{renderBlocks(block.blocks, prefix)}</blockquote>
      case 'code':
        return (
          <div className="snippet" key={i}>
            <div data-quote-ignore>
              <span>{block.language || '代码'}</span>
              <CopyAction text={block.text} code />
            </div>
            <pre><code>{block.text}</code></pre>
          </div>
        )
      case 'list': {
        const List = block.ordered ? 'ol' : 'ul'
        return (
          <List key={i} data-loose={block.loose || undefined}
            className={block.items[0]?.references ? 'reply-notes' : undefined}>
            {block.items.map(({ marker, checked, blocks, references }, j) => (
              <li key={j} data-task={checked != null || undefined}
                id={references ? prefix + 'note-' + (j + 1) : undefined}
                tabIndex={references ? -1 : undefined}>
                {marker && <span className="reply-marker">{marker} </span>}
                <div className="reply-item">
                  {checked != null && <input type="checkbox" checked={checked} disabled
                    aria-label={checked ? '已完成' : '未完成'} />}
                  {renderBlocks(blocks, prefix)}
                  {references && Array.from({ length: references }, (_, k) => (
                    <a key={k} href={'#' + prefix + 'ref-' + (j + 1) + '-' + (k + 1)}
                      aria-label={'返回脚注 ' + (j + 1) + ' 的第 ' + (k + 1) + ' 处引用'} onClick={jumpTo}>
                      <CornerUpLeft size={14} />
                    </a>
                  ))}
                </div>
              </li>
            ))}
          </List>
        )
      }
      case 'table': {
        const row = (cells: ReplyPart[][], index?: number) => {
          const Cell = index === undefined ? 'th' : 'td'
          return (
            <tr key={index}>
              {cells.map((cell, j) => (
                <Cell key={j} data-align={block.align[j] ?? undefined}>
                  {renderParts(cell, prefix)}
                </Cell>
              ))}
              {cells.length < block.align.length && <Cell colSpan={block.align.length - cells.length} />}
            </tr>
          )
        }
        return (
          <div className="reply-table" key={i}>
            <table>
              <thead>{row(block.rows[0]!)}</thead>
              <tbody>{block.rows.slice(1).map(row)}</tbody>
            </table>
          </div>
        )
      }
    }
  })
}

export const Reply = memo(function Reply({ text }: { text: string }) {
  const prefix = useId()
  return <div className="body-text reply-prose">{renderBlocks(replyBlocks(text), prefix)}</div>
})
