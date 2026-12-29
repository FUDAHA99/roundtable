// 知识库的内存 BM25 倒排索引：支持替换、删除与纯数据序列化，不负责来源或文件读写。
import { tokenize } from './tokenize.js'

export type SearchHit = { id: string; score: number }
export type SerializedIndex = {
  version: 1
  k1: number
  b: number
  docs: Array<{ id: string; len: number }>
  postings: Record<string, Array<[docIndex: number, tf: number]>>
}

type Document = { id: string; len: number; terms: Map<string, number> }

export class Bm25Index {
  private readonly k1: number
  private readonly b: number
  private readonly docs: Array<Document | undefined> = []
  private readonly ids = new Map<string, number>()
  private readonly postings = new Map<string, Map<number, number>>()
  private totalLength = 0

  constructor(opts: { k1?: number; b?: number } = {}) {
    this.k1 = opts.k1 ?? 1.2
    this.b = opts.b ?? 0.75
  }

  /** 同 id 重复添加视为替换，旧文档的词频和长度不再参与评分。 */
  add(doc: { id: string; text: string }): void {
    const tokens = tokenize(doc.text)
    const terms = new Map<string, number>()
    for (const term of tokens) terms.set(term, (terms.get(term) ?? 0) + 1)
    this.remove(doc.id)
    const index = this.docs.length
    this.docs.push({ id: doc.id, len: tokens.length, terms })
    this.ids.set(doc.id, index)
    this.totalLength += tokens.length
    for (const [term, tf] of terms) {
      let posting = this.postings.get(term)
      if (!posting) this.postings.set(term, (posting = new Map()))
      posting.set(index, tf)
    }
  }

  remove(id: string): boolean {
    const index = this.ids.get(id)
    if (index === undefined) return false
    const doc = this.docs[index]!
    for (const term of doc.terms.keys()) {
      const posting = this.postings.get(term)!
      posting.delete(index)
      if (posting.size === 0) this.postings.delete(term)
    }
    this.totalLength -= doc.len
    this.docs[index] = undefined
    this.ids.delete(id)
    return true
  }

  /** 批量删除，返回实际删掉的文档数。 */
  removeWhere(pred: (id: string) => boolean): number {
    let count = 0
    for (const id of this.ids.keys()) if (pred(id) && this.remove(id)) count++
    return count
  }

  has(id: string): boolean {
    return this.ids.has(id)
  }
  get size(): number {
    return this.ids.size
  }

  /** 标准 BM25；查询词去重，零分不返回，同分按文档顺序稳定排列。 */
  search(query: string, limit = 10): SearchHit[] {
    if (!this.size || !this.totalLength || limit <= 0) return []
    const scores = new Map<number, number>()
    const avgLength = this.totalLength / this.size
    for (const term of new Set(tokenize(query))) {
      const posting = this.postings.get(term)
      if (!posting) continue
      const idf = Math.log(1 + (this.size - posting.size + 0.5) / (posting.size + 0.5))
      for (const [index, tf] of posting) {
        const norm = this.k1 * (1 - this.b + (this.b * this.docs[index]!.len) / avgLength)
        scores.set(index, (scores.get(index) ?? 0) + (idf * tf * (this.k1 + 1)) / (tf + norm))
      }
    }
    return [...scores]
      .filter(([, score]) => score > 0)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, limit)
      .map(([index, score]) => ({ id: this.docs[index]!.id, score }))
  }

  /** 压实删除留下的空洞，并将倒排表中的文档编号同步重排。 */
  toJSON(): SerializedIndex {
    const docs: SerializedIndex['docs'] = []
    const indices = new Map<number, number>()
    this.docs.forEach((doc, index) => {
      if (!doc) return
      indices.set(index, docs.length)
      docs.push({ id: doc.id, len: doc.len })
    })
    const postings = Object.fromEntries(
      [...this.postings].map(([term, posting]) => [term, [...posting].map(([index, tf]) => [indices.get(index)!, tf] as [number, number])]),
    )
    return { version: 1, k1: this.k1, b: this.b, docs, postings }
  }

  static fromJSON(json: SerializedIndex): Bm25Index {
    if (json.version !== 1) throw new Error(`不支持的 BM25 索引版本：${json.version}`)
    const index = new Bm25Index({ k1: json.k1, b: json.b })
    for (const doc of json.docs) {
      index.ids.set(doc.id, index.docs.length)
      index.docs.push({ ...doc, terms: new Map() })
      index.totalLength += doc.len
    }
    for (const [term, posting] of Object.entries(json.postings)) {
      index.postings.set(term, new Map(posting))
      for (const [docIndex, tf] of posting) index.docs[docIndex]!.terms.set(term, tf)
    }
    return index
  }
}
