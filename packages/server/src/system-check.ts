// 本机环境自检：Git 是否可用（以及是否支持 merge-tree 预检）、数据目录可写、运行时版本。
// 首启向导与设置页用它提示「没装 Git 也能开会，但任务只能原地执行」。
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type SystemCheck = {
  platform: NodeJS.Platform
  arch: string
  node: string
  git: {
    found: boolean
    version?: string
    /** git ≥ 2.38 才有 merge-tree --write-tree，用于合并冲突预检 */
    mergeTreeSupported: boolean
    error?: string
  }
  dataDir: { path: string; writable: boolean; error?: string }
}

export type SystemCheckDeps = {
  /** 测试注入：返回 `git --version` 的输出；抛错表示找不到 Git */
  gitVersion?: () => Promise<string>
}

function defaultGitVersion(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['--version'], { timeout: 5000, windowsHide: true }, (error, stdout) => {
      if (error) reject(error)
      else resolve(String(stdout))
    })
  })
}

/** `git version 2.44.0.windows.1` → `2.44.0` */
export function parseGitVersion(output: string): string | undefined {
  return (
    output
      .match(/(\d+)\.(\d+)(?:\.(\d+))?/)
      ?.slice(1)
      .filter((p) => p !== undefined)
      .join('.') || undefined
  )
}

export function supportsMergeTree(version: string | undefined): boolean {
  if (!version) return false
  const [major = 0, minor = 0] = version.split('.').map((n) => Number(n))
  return major > 2 || (major === 2 && minor >= 38)
}

export async function runSystemCheck(dataDir: string, deps: SystemCheckDeps = {}): Promise<SystemCheck> {
  const git: SystemCheck['git'] = { found: false, mergeTreeSupported: false }
  try {
    const version = parseGitVersion(await (deps.gitVersion ?? defaultGitVersion)())
    git.found = true
    git.version = version
    git.mergeTreeSupported = supportsMergeTree(version)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    git.error = code === 'ENOENT' ? '没有找到 git 命令，请先安装 Git 并确认它在 PATH 里' : `无法运行 git：${(e as Error).message}`
  }

  const dir: SystemCheck['dataDir'] = { path: dataDir, writable: false }
  const probe = join(dataDir, `.write-probe-${randomBytes(4).toString('hex')}`)
  try {
    await mkdir(dataDir, { recursive: true })
    await writeFile(probe, 'ok')
    dir.writable = true
  } catch (e) {
    dir.error = (e as Error).message
  } finally {
    try {
      await rm(probe, { force: true })
    } catch {
      // 探测文件若根本未能创建则无需清理
    }
  }

  return { platform: process.platform, arch: process.arch, node: process.version, git, dataDir: dir }
}
