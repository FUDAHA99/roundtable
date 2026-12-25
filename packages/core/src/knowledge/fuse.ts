// 用倒数排名融合多个检索器的有序结果，只使用名次，不依赖各检索器的原始分数尺度。
import type { SearchHit } from './bm25.js'

/** score = Σ 1 / (k + rank)，rank 从 1 起；同分保持首次出现顺序。 */
export function rrf(lists: SearchHit[][], k = 60): SearchHit[] {
  const scores = new Map<string, number>()
  for (const list of lists) {
    list.forEach(({ id }, index) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1)))
  }
  return [...scores].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score)
}
