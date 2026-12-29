// 可选的向量检索：内存里暴力余弦，向量来自 OpenAI 兼容的 /v1/embeddings。本机没有 embedding 模型时不启用，BM25 单独工作。
import type { SearchHit } from './bm25.js'
import type { SerializedVectors } from './store.js'

export type Embedder = {
  model: string
  embed(texts: string[]): Promise<number[][]>
}

export class VectorIndex {
  private readonly vectors = new Map<string, Float32Array>()
  private dims = 0

  constructor(readonly model: string) {}

  get size(): number {
    return this.vectors.size
  }

  add(id: string, vector: number[] | Float32Array): void {
    const v = normalize(vector)
    if (this.dims === 0) this.dims = v.length
    else if (v.length !== this.dims) throw new Error(`向量维度不一致：${v.length} ≠ ${this.dims}`)
    this.vectors.set(id, v)
  }

  remove(id: string): boolean {
    return this.vectors.delete(id)
  }

  removeWhere(pred: (id: string) => boolean): number {
    let n = 0
    for (const id of [...this.vectors.keys()]) if (pred(id) && this.vectors.delete(id)) n++
    return n
  }

  has(id: string): boolean {
    return this.vectors.has(id)
  }

  /** 余弦相似度（向量已归一化，点积即可），降序 */
  search(query: number[] | Float32Array, limit = 10): SearchHit[] {
    if (this.vectors.size === 0) return []
    const q = normalize(query)
    if (q.length !== this.dims) return []
    const hits: SearchHit[] = []
    for (const [id, v] of this.vectors) {
      let dot = 0
      for (let i = 0; i < q.length; i++) dot += q[i]! * v[i]!
      hits.push({ id, score: dot })
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit)
  }

  serialize(): { meta: SerializedVectors; data: Float32Array } {
    const ids = [...this.vectors.keys()]
    const data = new Float32Array(ids.length * this.dims)
    ids.forEach((id, i) => data.set(this.vectors.get(id)!, i * this.dims))
    return { meta: { version: 1, model: this.model, dims: this.dims, ids }, data }
  }

  static deserialize(meta: SerializedVectors, data: Float32Array): VectorIndex {
    const index = new VectorIndex(meta.model)
    index.dims = meta.dims
    meta.ids.forEach((id, i) => index.vectors.set(id, data.slice(i * meta.dims, (i + 1) * meta.dims)))
    return index
  }
}

function normalize(v: number[] | Float32Array): Float32Array {
  const out = Float32Array.from(v)
  let norm = 0
  for (const x of out) norm += x * x
  norm = Math.sqrt(norm)
  if (norm > 0) for (let i = 0; i < out.length; i++) out[i] = out[i]! / norm
  return out
}

/** OpenAI 兼容的 embeddings 客户端 */
export function createOpenAiEmbedder(opts: {
  baseUrl: string
  model: string
  apiKey?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Embedder {
  const fetchImpl = opts.fetchImpl ?? fetch
  const url = `${opts.baseUrl.replace(/\/+$/, '')}/embeddings`
  return {
    model: opts.model,
    async embed(texts) {
      if (texts.length === 0) return []
      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), opts.timeoutMs ?? 60_000)
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          signal: ac.signal,
          headers: { 'content-type': 'application/json', ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}) },
          body: JSON.stringify({ model: opts.model, input: texts }),
        })
        if (!res.ok) throw new Error(`embeddings 接口返回 HTTP ${res.status}`)
        const body = (await res.json()) as { data?: Array<{ index?: number; embedding?: number[] }> }
        const rows = body.data ?? []
        if (rows.length !== texts.length) throw new Error(`embeddings 返回 ${rows.length} 条，预期 ${texts.length} 条`)
        return rows
          .map((r, i) => ({ i: r.index ?? i, e: r.embedding ?? [] }))
          .sort((a, b) => a.i - b.i)
          .map((r) => r.e)
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
