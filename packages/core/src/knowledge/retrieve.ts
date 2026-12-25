// 把检索命中排成能塞进提示词的"相关资料"段，并产出记到消息 / 任务上的引用。
import type { KnowledgeHit, KnowledgeRef } from './types.js'

export type Retrieval = { text: string; refs: KnowledgeRef[]; hits: KnowledgeHit[] }

export function headingOf(hit: Pick<KnowledgeHit, 'headingPath' | 'docId'>): string {
  return hit.headingPath.length > 0 ? hit.headingPath.join(' › ') : hit.docId
}

/**
 * 按分数顺序装入，直到超出 maxChars（按码点计）；至少装一条（超长的那条截断）。
 * 文本形状：
 *   相关资料（来自公司知识库，仅供参考；引用时说明来源）
 *   [1] 产品文档 › 安装 › Windows
 *   …正文…
 */
export function formatRetrieval(hits: KnowledgeHit[], opts: { maxChars: number; title?: string }): Retrieval {
  const used: KnowledgeHit[] = []
  const blocks: string[] = []
  let length = 0
  for (const hit of hits) {
    const heading = headingOf(hit)
    const header = `[${used.length + 1}] ${hit.sourceName} › ${heading}`
    let body = hit.text.trim()
    let block = `${header}\n${body}`
    let size = [...block].length
    if (length + size > opts.maxChars) {
      if (used.length > 0) break
      const room = Math.max(0, opts.maxChars - [...header].length - 2)
      body = [...body].slice(0, room).join('') + '…'
      block = `${header}\n${body}`
      size = [...block].length
    }
    used.push(hit)
    blocks.push(block)
    length += size
  }
  if (used.length === 0) return { text: '', refs: [], hits: [] }
  const title = opts.title ?? '相关资料（来自公司知识库，仅供参考；引用时说明来源）'
  return {
    text: `${title}\n${blocks.join('\n\n')}`,
    refs: used.map((h) => ({ chunkId: h.id, sourceId: h.sourceId, sourceName: h.sourceName, heading: headingOf(h) })),
    hits: used,
  }
}
