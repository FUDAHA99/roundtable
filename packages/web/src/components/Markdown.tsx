import type { CSSProperties, ReactNode } from 'react'

const codeStyle: CSSProperties = {
  fontFamily: 'var(--font-mono)',
  fontSize: 'var(--type-code)',
  background: 'var(--surface-inset)',
  borderRadius: 'var(--radius-sm)',
  padding: '1px 4px',
}

function inline(text: string): ReactNode[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((part, index) => {
    if (part.startsWith('`') && part.endsWith('`'))
      return (
        <code key={index} style={codeStyle}>
          {part.slice(1, -1)}
        </code>
      )
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>
    return part
  })
}

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  for (let index = 0; index < lines.length;) {
    const line = lines[index]
    if (!line.trim()) {
      index += 1
      continue
    }
    if (/^\s*```/.test(line)) {
      const start = index++
      const code: string[] = []
      while (index < lines.length && !/^\s*```/.test(lines[index])) code.push(lines[index++])
      if (index < lines.length) index += 1
      blocks.push(
        <pre
          key={start}
          tabIndex={0}
          aria-label="代码块"
          style={{
            ...codeStyle,
            lineHeight: 'var(--leading-code)',
            border: '1px solid var(--border)',
            padding: '12px',
            maxWidth: '100%',
            overflowX: 'auto',
            whiteSpace: 'pre',
            overflowWrap: 'normal',
          }}
        >
          <code>{code.join('\n')}</code>
        </pre>,
      )
      continue
    }
    const heading = line.match(/^##\s+(.+)$/)
    if (heading) {
      blocks.push(<h2 key={index}>{inline(heading[1])}</h2>)
      index += 1
      continue
    }
    const list = line.match(/^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/)
    if (list) {
      const start = index
      const ordered = Boolean(list[2])
      const items: ReactNode[] = []
      while (index < lines.length) {
        const item = lines[index].match(/^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/)
        if (!item || Boolean(item[2]) !== ordered) break
        items.push(<li key={index}>{inline(item[3])}</li>)
        index += 1
      }
      blocks.push(
        ordered ? (
          <ol key={start} start={Number(list[2])}>
            {items}
          </ol>
        ) : (
          <ul key={start}>{items}</ul>
        ),
      )
      continue
    }
    const start = index
    const paragraph: string[] = []
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[index]) &&
      !/^##\s+(.+)$/.test(lines[index]) &&
      !/^\s*```/.test(lines[index])
    ) {
      paragraph.push(lines[index])
      index += 1
    }
    blocks.push(
      <p key={start}>
        {paragraph.map((part, lineIndex) => (
          <span key={lineIndex}>
            {lineIndex > 0 && <br />}
            {inline(part)}
          </span>
        ))}
      </p>,
    )
  }
  return <>{blocks}</>
}
