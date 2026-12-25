export type DiffLineKind = 'file' | 'addition' | 'deletion' | 'hunk' | 'context'

export function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith('diff --git ')) return 'file'
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+')) return 'addition'
  if (line.startsWith('-')) return 'deletion'
  return 'context'
}
