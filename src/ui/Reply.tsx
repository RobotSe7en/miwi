import { createContext, memo, useContext } from 'react'
import { replyBlocks, inlineParts, proseBlocks, relativeFile } from './reply-blocks'
import { CopyAction } from './controls'

export const FileNavigation = createContext<
  { root: string; open: (name: string) => void; inspect?: (name: string) => void } | undefined
>(undefined)

export function Inline({ text }: { text: string }) {
  const navigation = useContext(FileNavigation)
  return inlineParts(text).map((part, i) => {
    switch (part.kind) {
      case 'bold':
        return (
          <strong key={i}>
            <Inline text={part.text} />
          </strong>
        )
      case 'code':
        return <code key={i}>{part.text}</code>
      case 'file': {
        const name = navigation && relativeFile(navigation.root, part.path)
        if (navigation && name)
          return (
            <button
              className="file-link"
              title={'打开文件 ' + name}
              aria-label={'打开文件 ' + name}
              key={i}
              onClick={() => navigation.open(name)}
            >
              <code>{part.text}</code>
            </button>
          )
        return (
          <code key={i} className="file-ref" title={part.path}>
            {part.text}
          </code>
        )
      }
      default:
        return part.text
    }
  })
}

function Prose({ text }: { text: string }) {
  return (
    <div className="body-text reply-prose">
      {proseBlocks(text).map((block, index) => {
        if (block.kind === 'ordered')
          return (
            <ol key={index}>
              {block.items.map(({ marker, text }, i) => (
                <li key={i}>
                  <span>{marker} </span>
                  <span><Inline text={text} /></span>
                </li>
              ))}
            </ol>
          )
        if (block.kind === 'list')
          return (
            <ul key={index}>
              {block.items.map((item, i) => (
                <li key={i}>
                  <Inline text={item} />
                </li>
              ))}
            </ul>
          )
        if (block.kind === 'table')
          return (
            <div className="reply-table" key={index}>
              <table>
                <thead>
                  <tr>
                    {block.columns.map((cell, i) => (
                      <th key={i}>
                        <Inline text={cell} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, i) => (
                    <tr key={i}>
                      {row.map((cell, j) => (
                        <td key={j}>
                          <Inline text={cell} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        if (block.kind === 'heading')
          return (
            <h3 key={index}>
              <Inline text={block.text} />
            </h3>
          )
        return (
          <p key={index}>
            <Inline text={block.text} />
          </p>
        )
      })}
    </div>
  )
}

export const Reply = memo(function Reply({ text }: { text: string }) {
  return (
    <>
      {replyBlocks(text).map(({ language, text }, index) =>
        language === undefined ? (
          <Prose key={index} text={text} />
        ) : (
          <div className="snippet" key={index}>
            <div>
              <span>{language || '代码'}</span>
              <CopyAction text={text} code />
            </div>
            <pre>
              <code>{text}</code>
            </pre>
          </div>
        ),
      )}
    </>
  )
})
