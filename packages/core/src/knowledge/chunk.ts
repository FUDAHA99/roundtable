// 按 Markdown 标题和段落切分检索块，保留原文与行号；只处理字符串，不读写文件。
export type Chunk = {
  /** 稳定 id：`${sourceId}#${序号}`，序号从 0 起 */
  id: string
  sourceId: string
  /** Markdown 标题路径，跳级标题不填充虚构的标题 */
  headingPath: string[]
  /** 1 起的起止行（含）；同行硬切时多个块可以引用同一行 */
  startLine: number
  endLine: number
  text: string
}
export type ChunkOptions = { sourceId: string; targetChars?: number /* 600 */; maxChars?: number /* 800 */; minChars?: number /* 400 */ }
type Span = { start: number; end: number }

/** 同一标题下累加段落；超长段落硬切，短尾块并入上一块（合并后允许超过 maxChars）。 */
export function chunkMarkdown(text: string, opts: ChunkOptions): Chunk[] {
  const { sourceId, targetChars = 600, maxChars = 800, minChars = 400 } = opts
  if (!Number.isInteger(maxChars) || maxChars < 1 || !Number.isFinite(targetChars) || targetChars <= 0
    || !Number.isFinite(minChars) || minChars < 0) throw new Error('切块长度必须有效，maxChars 必须为正整数')
  const source = text.replace(/\r\n/g, '\n')
  const lines = source.split('\n')
  const offsets: number[] = []
  let offset = 0
  for (const line of lines) { offsets.push(offset); offset += line.length + 1 }
  const chunks: Chunk[] = []
  const headings: string[] = []
  let paragraphs: Array<Span & { keepWhole: boolean }> = []
  let paragraphStart = -1
  let headingStart = -1
  let fenceLength = 0

  function finishParagraph(endLine: number, fenced = false): void {
    if (paragraphStart < 0) return
    const end = offsets[endLine] + lines[endLine].length
    // 围栏本身未超长时，即使附带标题使总长度略超上限，也不拆开代码。
    const keepWhole = fenced && [...source.slice(offsets[paragraphStart], end)].length <= maxChars
    paragraphs.push({ start: offsets[headingStart < 0 ? paragraphStart : headingStart], end, keepWhole })
    headingStart = -1
    paragraphStart = -1
  }

  function finishSection(): void {
    if (!paragraphs.length) return
    const spans: Span[] = []
    let pending: Span | undefined
    const length = (span: Span) => [...source.slice(span.start, span.end)].length
    const flush = () => { if (pending) spans.push(pending); pending = undefined }
    for (const paragraph of paragraphs) {
      if (length(paragraph) > maxChars && !paragraph.keepWhole) {
        flush()
        // 只有单段（包括完整代码围栏）超过上限才硬切；超长围栏的片段不补造围栏标记。
        const chars = [...source.slice(paragraph.start, paragraph.end)]
        let start = paragraph.start
        for (let i = 0; i < chars.length;) {
          let end = Math.min(i + maxChars, chars.length)
          if (end < chars.length) {
            for (let j = end - 1; j >= i + Math.floor(maxChars / 2); j--) {
              if (/[。！？.!?\n]/u.test(chars[j])) { end = j + 1; break }
            }
          }
          const size = chars.slice(i, end).join('').length
          pending = { start, end: start + size }
          start += size
          i = end
          if (i < chars.length || length(pending) >= targetChars) flush()
        }
      } else {
        if (pending && length({ start: pending.start, end: paragraph.end }) > maxChars) flush()
        pending = { start: pending?.start ?? paragraph.start, end: paragraph.end }
        if (length(pending) >= targetChars) flush()
      }
    }
    flush()
    const tail = spans.at(-1)
    if (spans.length > 1 && tail && length(tail) < minChars) {
      spans[spans.length - 2].end = tail.end
      spans.pop()
    }
    for (const span of spans) {
      // 仅去掉首尾空行，保留正文缩进；位置仍直接对应归一化后的原文。
      const raw = source.slice(span.start, span.end)
      const leading = raw.match(/^(?:[\t ]*\n)+/)?.[0].length ?? 0
      const trailing = raw.slice(leading).match(/(?:\n[\t ]*)+$/)?.[0].length ?? 0
      const start = span.start + leading
      const end = span.end - trailing
      if (!source.slice(start, end).trim()) continue
      chunks.push({
        id: `${sourceId}#${chunks.length}`, sourceId, headingPath: headings.filter(heading => heading !== undefined),
        startLine: lineAt(start), endLine: lineAt(end - 1), text: source.slice(start, end),
      })
    }
    paragraphs = []
  }

  function lineAt(position: number): number {
    let low = 0
    let high = offsets.length
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2)
      if (offsets[mid] <= position) low = mid
      else high = mid
    }
    return low + 1
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (fenceLength) {
      const closing = line.match(/^ {0,3}(`{3,})\s*$/)
      if (closing && closing[1].length >= fenceLength) { fenceLength = 0; finishParagraph(i, true) }
      continue
    }
    const fence = line.match(/^ {0,3}(`{3,})[^`]*$/)
    if (fence) {
      finishParagraph(i - 1)
      paragraphStart = i
      fenceLength = fence[1].length
      continue
    }
    const heading = line.match(/^ {0,3}(#{1,6})(?:[\t ]+(.*)|[\t ]*)$/)
    if (heading) {
      finishParagraph(i - 1)
      finishSection()
      const depth = heading[1].length
      headings.length = depth
      headings[depth - 1] = (heading[2] ?? '').replace(/[\t ]+#+[\t ]*$/, '').trim()
      if (headingStart < 0) headingStart = i
    } else if (!line.trim()) {
      finishParagraph(i - 1)
    } else if (paragraphStart < 0) {
      paragraphStart = i
    }
  }
  finishParagraph(lines.length - 1, fenceLength > 0)
  finishSection()
  return chunks
}
