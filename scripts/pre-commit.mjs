// Git pre-commit 门禁：对暂存区文件执行 ESLint（0 warnings）、Prettier 格式校验，并在涉及 TS 改动时运行全仓 typecheck。
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const LINT_EXT_RE = /\.(?:[cm]?ts|tsx|[cm]?js)$/i
const FORMAT_EXT_RE = /\.(?:[cm]?ts|tsx|[cm]?js|json|css|md|ya?ml|html)$/i
const TYPECHECK_RE = /(?:\.(?:[cm]?ts|tsx)$|tsconfig.*\.json$)/i
// 避免 Windows cmd.exe 8191 字符上限：大批文件暂存时直接走全仓扫描
const BATCH_ALL_THRESHOLD = 40

function runBin(bin, args) {
  const isWin = process.platform === 'win32'
  const res = isWin
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', bin, ...args], { stdio: 'inherit' })
    : spawnSync(bin, args, { stdio: 'inherit' })
  if (res.status !== 0) {
    process.exit(res.status ?? 1)
  }
}

const raw = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], {
  encoding: 'utf8',
})

const staged = raw
  .split('\0')
  .map((f) => f.trim())
  .filter((f) => f.length > 0 && existsSync(f))

if (staged.length === 0) {
  process.exit(0)
}

const lintTargets = staged.filter((f) => LINT_EXT_RE.test(f) && !f.startsWith('docs/'))
if (lintTargets.length > 0) {
  console.log(`[pre-commit] ESLint 检查 (${lintTargets.length} 个文件)...`)
  const args =
    lintTargets.length > BATCH_ALL_THRESHOLD ? ['eslint', '--max-warnings=0', '.'] : ['eslint', '--max-warnings=0', '--', ...lintTargets]
  runBin('npx', args)
}

const formatTargets = staged.filter((f) => FORMAT_EXT_RE.test(f) && f !== 'package-lock.json' && !f.startsWith('docs/superpowers/'))
if (formatTargets.length > 0) {
  console.log(`[pre-commit] Prettier 格式检查 (${formatTargets.length} 个文件)...`)
  const args =
    formatTargets.length > BATCH_ALL_THRESHOLD
      ? ['prettier', '--check', '.']
      : ['prettier', '--check', '--ignore-unknown', '--', ...formatTargets]
  runBin('npx', args)
}

if (staged.some((f) => TYPECHECK_RE.test(f))) {
  console.log('[pre-commit] TypeScript 类型检查...')
  runBin('npm', ['run', 'typecheck'])
}
