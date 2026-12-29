// 在本地开发环境中自动将 Git hooks 目录指向仓库受控的 .githooks（Docker / CI / 无 .git 环境自动跳过）。
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

if (!process.env.CI && existsSync(resolve('.git')) && existsSync(resolve('.githooks/pre-commit'))) {
  try {
    execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { stdio: 'ignore' })
    if (process.platform !== 'win32') {
      chmodSync(resolve('.githooks/pre-commit'), 0o755)
    }
  } catch {
    // Git 不可用或只读工作树时不阻断 npm install
  }
}
