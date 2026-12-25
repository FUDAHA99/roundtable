// 极简 glob：支持 `**`（任意层目录）、`*`（不跨 /）、`?`；路径统一用正斜杠、大小写不敏感（Windows 上文件名不分大小写）。
// 只用于知识库文件夹来源的 include / exclude，不追求完整的 glob 语义。
const cache = new Map<string, RegExp>()

export function globToRegExp(pattern: string, opts: { anywhere?: boolean } = {}): RegExp {
  const key = `${opts.anywhere === false ? 'A:' : ''}${pattern}`
  const hit = cache.get(key)
  if (hit) return hit
  let re = ''
  const p = pattern.replace(/\\/g, '/').replace(/^\.\//, '')
  for (let i = 0; i < p.length; i++) {
    const ch = p[i]!
    if (ch === '*') {
      if (p[i + 1] === '*') {
        // `**/` → 零或多层目录；结尾的 `**` → 任意
        if (p[i + 2] === '/') {
          re += '(?:.*/)?'
          i += 2
        } else {
          re += '.*'
          i += 1
        }
      } else re += '[^/]*'
    } else if (ch === '?') re += '[^/]'
    else if ('\\^$.|+()[]{}'.includes(ch)) re += `\\${ch}`
    else re += ch
  }
  // 没写目录部分的模式（如 `*.md`）视为可出现在任意层；anywhere:false 时严格从根开始
  const anchored = p.includes('/') || opts.anywhere === false ? `^${re}$` : `^(?:.*/)?${re}$`
  const out = new RegExp(anchored, 'i')
  cache.set(key, out)
  return out
}

export function matchesAny(relPath: string, patterns: string[]): boolean {
  const path = relPath.replace(/\\/g, '/')
  return patterns.some((pat) => globToRegExp(pat).test(path))
}

// 目录能否整段剪掉：排除模式以「斜杠双星」结尾（如 双星/node_modules/双星）时，去掉尾巴后拿目录相对路径去匹配。
// 注意这里不能用块注释写模式：`双星/` 会提前结束块注释（tsc 不报错，运行时才炸）。
export function directoryExcluded(relDir: string, exclude: string[]): boolean {
  const dir = relDir.replace(/\\/g, '/')
  return exclude.some((pat) => {
    const p = pat.replace(/\\/g, '/')
    if (!p.endsWith('/**')) return false
    // `dist/**` 只指根下的 dist；`**/dist/**` 才是任意层（与文件匹配的语义一致）
    return globToRegExp(p.slice(0, -3), { anywhere: false }).test(dir)
  })
}
