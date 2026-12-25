# T20：工作区与 git worktree 封装 `packages/core/src/review/git.ts`

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/T20`）。先在仓库根目录 `npm install`。核心库 `packages/core`（TypeScript，ESM，`.js` 后缀导入，`node:test`）。

## 背景

Roundtable 的执行器会让编码 agent 在用户的项目目录（工作区）里干活。为了主分支在执行期间一动不动、改动可审阅可回退，每个任务在工作区里开一个 **git worktree** 和一条分支：`<工作区>/.roundtable/worktrees/<taskId>`，分支 `roundtable/<taskId>-<slug>`。`.roundtable/` 要写进 `<工作区>/.git/info/exclude`（不碰用户的 `.gitignore`）。审阅通过后在 worktree 里 commit、回主目录 `merge --no-ff`；丢弃时先打保留标签再删。本任务只做 git 层的纯函数封装，不做任务队列、不做审阅流程。

已知事实（2026-09-30 本机实测，见 `docs/probe-results.md` D5）：中文路径、中文分支名、主目录有未提交改动时 worktree add/commit/merge/remove 都正常；所有 git 调用用 `spawn('git', [...args], { cwd })` 数组参数传路径即可，不需要自己加引号。

## 必须实现的接口（放在 `packages/core/src/review/git.ts`，签名不要改）

```ts
export type GitDeps = {
  /** 测试注入；默认 node:child_process.spawn */
  spawn?: typeof import('node:child_process').spawn
  /** 每条 git 命令的超时，默认 60_000 */
  timeoutMs?: number
}

export class GitError extends Error {
  constructor(readonly args: string[], readonly cwd: string, readonly exitCode: number | null, readonly stderr: string)
  // message 形如：`git worktree add 失败（退出码 128）：<stderr 前 300 字>`
}

/** 运行一条 git 命令；非 0 退出抛 GitError；stdout 按 UTF-8 解码并 trim。所有命令都带 `-c core.quotepath=false`，中文文件名才不会被转义。 */
export function runGit(cwd: string, args: string[], deps?: GitDeps): Promise<string>

export function isGitRepo(dir: string, deps?: GitDeps): Promise<boolean>        // `git rev-parse --is-inside-work-tree`；目录不存在返回 false
export function gitInit(dir: string, deps?: GitDeps): Promise<void>            // init + 一次初始提交（--allow-empty，"初始化仓库（Roundtable）"），已是仓库则只补初始提交（若没有任何提交）
export function currentBranch(dir: string, deps?: GitDeps): Promise<string>    // `rev-parse --abbrev-ref HEAD`
export function hasUncommittedChanges(dir: string, deps?: GitDeps): Promise<boolean>  // `status --porcelain` 非空；不含 untracked 之外的过滤，untracked 也算脏

/** 把 `.roundtable/` 写进 .git/info/exclude（幂等） */
export function ensureExclude(dir: string): Promise<void>

/** 任务 id + 标题 → 分支名 `roundtable/<taskId 前 8 位>-<slug>`；slug 只保留字母数字中文和连字符，最长 40 */
export function branchNameFor(taskId: string, title: string): string

export type Worktree = { path: string; branch: string }
/** 新建 worktree 与分支（从 HEAD）；先 ensureExclude；分支已存在则抛 GitError */
export function worktreeAdd(workspace: string, taskId: string, title: string, deps?: GitDeps): Promise<Worktree>
/** 移除 worktree（`worktree remove`），路径不存在时静默；不删分支 */
export function worktreeRemove(workspace: string, worktreePath: string, deps?: GitDeps): Promise<void>
export function deleteBranch(workspace: string, branch: string, deps?: GitDeps): Promise<void>   // `branch -D`；不存在时静默
export function listWorktrees(workspace: string, deps?: GitDeps): Promise<Worktree[]>            // 解析 `worktree list --porcelain`

export type DiffStat = { files: number; insertions: number; deletions: number }
/** worktree 里未提交改动的统计：先 `add -A`（含新文件），再 `diff --cached --shortstat`；没有改动返回全 0 */
export function stageAllAndStat(worktreePath: string, deps?: GitDeps): Promise<DiffStat>
/** 已暂存的改动文件列表：`diff --cached --name-status`，返回 { status: 'A'|'M'|'D'|'R', path }[] */
export function stagedFiles(worktreePath: string, deps?: GitDeps): Promise<Array<{ status: string; path: string }>>
/** 已暂存改动的 unified diff 全文：`diff --cached`（二进制文件只出现在 header） */
export function stagedPatch(worktreePath: string, deps?: GitDeps): Promise<string>

/** 在 worktree 里提交已暂存改动；没有改动返回 null，否则返回 commit sha。提交信息多行，用 `-F -` 走 stdin */
export function commitStaged(worktreePath: string, message: string, deps?: GitDeps): Promise<string | null>

export type MergeResult = { merged: true; sha: string } | { merged: false; conflictFiles: string[] }
/** 主目录 `merge --no-ff <branch> -m <message>`；冲突时 `merge --abort` 并返回冲突文件列表（`diff --name-only --diff-filter=U` 在 abort 前取）；主目录脏时抛 GitError（message 含"未提交改动"） */
export function mergeBranch(workspace: string, branch: string, message: string, deps?: GitDeps): Promise<MergeResult>

/** 丢弃前打保留标签 `roundtable/discarded/<taskId 前 8 位>-<时间戳>` 指向分支头 */
export function tagForDiscard(workspace: string, branch: string, taskId: string, now?: Date, deps?: GitDeps): Promise<string>
```

## 测试（`packages/core/test/git.test.ts`，用**真 git** 在临时目录里跑，不要 mock spawn）

用 `mkdtemp` 建临时仓库（`git init`、配置 `user.name` / `user.email` 为测试值、一次初始提交）。覆盖：

- `isGitRepo`：仓库 true、普通目录 false、不存在的目录 false。
- `gitInit`：空目录初始化后有一次提交；对已有仓库幂等。
- `hasUncommittedChanges`：干净 false；改文件 true；新增未跟踪文件 true。
- `branchNameFor`：`branchNameFor('01a0f11b-e6bb-793d', '实现米粒畅付回调幂等 与 金额校验!!')` → `roundtable/01a0f11b-实现米粒畅付回调幂等-与-金额校验`（连续空白和非法字符折成一个连字符，首尾无连字符，最长 40）。
- `worktreeAdd`：返回的路径在 `.roundtable/worktrees/<taskId>` 下、分支正确、`listWorktrees` 能看到；`.git/info/exclude` 含 `.roundtable/`；同一 taskId 再加抛 GitError；主目录有未提交改动时仍能建（worktree 里没有那份改动）。
- 在 worktree 里改一个文件、新增一个中文名文件、删一个文件：`stageAllAndStat` 得 `{ files: 3, insertions, deletions }`，`stagedFiles` 三条状态各异且中文文件名不被转义，`stagedPatch` 含 `+++ b/新文件.md`；`commitStaged` 返回 sha，再调一次返回 null。
- `mergeBranch`：无冲突 → `{ merged: true }` 且主目录能看到新文件；制造冲突（主目录和 worktree 改同一行并各自提交）→ `{ merged: false, conflictFiles: ['x.txt'] }` 且主目录 `status` 干净（abort 生效）；主目录脏时抛 GitError 含"未提交改动"。
- `tagForDiscard` 后 `git tag` 能列出；`worktreeRemove` 后目录不存在且 `listWorktrees` 只剩主目录；`deleteBranch` 后 `branch --list` 为空；对不存在的路径/分支再调一次不抛。
- 整套流程在**中文路径**的临时目录（如 `join(tmpdir(), '圆桌-测试-xxxx')`）下再跑一遍最小闭环（add → 改 → commit → merge → remove）。
- 超时：注入一个永不返回的假 `spawn`，`runGit` 在 `timeoutMs` 后抛 GitError 且 message 含"超时"。

Windows 上 git 会打印 `LF will be replaced by CRLF` 警告到 stderr，非 0 退出才算失败，别把 stderr 有内容当错误。

## 约束

- 只新建 `packages/core/src/review/git.ts` 和 `packages/core/test/git.test.ts`。不改别的。不引依赖。
- 不要 `git commit`（你在的这个仓库本身也别动它的分支；测试全部在临时目录里）。
- 注释与错误文案中文。最后三到五句总结：做了什么、测试数、没把握的地方。
