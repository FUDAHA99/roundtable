import { basename, join } from 'node:path'
import { loadConfig, resolveAgent, type Config } from '../config.js'
import { initialIssueState, runExtract } from '../extract/extract.js'
import { createLlm, type LlmClient } from '../llm.js'
import { createFileSource, renderTranscriptMarkdown } from '../source/file.js'
import { assertValidSince, createQunicaSource, resolveQunicaToken } from '../source/qunica.js'
import type { TranscriptSource } from '../source/types.js'
import {
  EXTRACT_FILE,
  ISSUES_FILE,
  TRANSCRIPT_FILE,
  createSessionDir,
  sessionDirName,
  writeAtomic,
  writeMeta,
  type Meta,
} from '../store.js'

export type ExtractArgs = { file?: string; qunica?: string; thread?: string; since?: string; config?: string }

/** 全部可注入，测试不碰网络、不起真实模型；CLI 一个都不传 */
export type ExtractDeps = {
  /** 配置文件路径，或已加载好的 Config（测试注入）；不传则用 args.config */
  config?: string | Config
  llm?: LlmClient
  /** 替代按 args 构造的来源；meta.json 仍按 args 决定 */
  source?: TranscriptSource
  /** qunica 凭据从这里读（默认 process.env） */
  env?: NodeJS.ProcessEnv
  fetchImpl?: typeof fetch
  print?: (line: string) => void
}

/**
 * 读讨论记录 → 9router 提取 → 建会话目录并写 transcript.md / extract.json / issues.json / meta.json。
 * --qunica 必须有凭据（token 环境变量，或 QUNICA_EMAIL + QUNICA_PASSWORD 自动登录），没有就直接报错。
 * meta.json 记会话来自哪个房间 / 线程，sync --post 据此把摘要发回原处；--file 的会话写 `{}`。
 * 同名会话目录已存在（同一天同一标题再提一次）时写到 -2、-3…，不覆盖已交接的会话（见 createSessionDir）。
 */
export async function extractCommand(args: ExtractArgs, deps: ExtractDeps = {}): Promise<string> {
  // 用法错误先于读配置报出：不该因为还没复制 roundtable.config.json 就看不到这条提示
  const target = args.file
    ? { kind: 'file' as const, path: args.file }
    : args.qunica
      ? { kind: 'qunica' as const, groupId: args.qunica }
      : undefined
  if (!target) throw new Error('请指定 --file <路径> 或 --qunica <groupId>')

  const cfg = typeof deps.config === 'object' ? deps.config : await loadConfig(deps.config ?? args.config)
  const print = deps.print ?? console.log

  let source: TranscriptSource
  let meta: Meta = {}
  if (target.kind === 'file') {
    source = deps.source ?? createFileSource(target.path)
  } else {
    meta = { groupId: target.groupId, ...(args.thread ? { threadId: args.thread } : {}) }
    source = deps.source ?? (await makeQunicaSource(cfg, target.groupId, args, deps))
  }

  const llm = deps.llm ?? createLlm(cfg.llm)
  await llm.ping()

  const transcript = await source.load()
  if (transcript.messages.length === 0) throw new Error('讨论记录为空')
  const transcriptMd = renderTranscriptMarkdown(transcript)

  const extract = await runExtract(llm, transcript, cfg.llm.model)
  // 目录在模型调用成功之后才建：提取失败不留空目录，否则下次同标题会被无谓地推到 -2
  const now = new Date()
  const dir = await createSessionDir(cfg.sessionsDir, transcript.title, now)
  if (basename(dir) !== sessionDirName(transcript.title, now)) print(`同名会话目录已存在，本次写到：${dir}`)
  await writeAtomic(join(dir, TRANSCRIPT_FILE), transcriptMd)
  await writeAtomic(join(dir, EXTRACT_FILE), JSON.stringify(extract, null, 2))
  await writeAtomic(
    join(dir, ISSUES_FILE),
    JSON.stringify(
      initialIssueState(extract, (r) => resolveAgent(cfg, r)),
      null,
      2,
    ),
  )
  await writeMeta(dir, meta)

  print(`会话目录：${dir}\n`)
  print(`摘要：${extract.summary}\n`)
  print('决议：')
  for (const d of extract.decisions) print(`  - ${d}`)
  if (extract.open_questions.length) {
    print('待定：')
    for (const q of extract.open_questions) print(`  - ${q}`)
  }
  print('\n行动项：')
  for (const a of extract.action_items) print(`  [${a.id}] ${a.priority.padEnd(6)} ${a.title}  → ${resolveAgent(cfg, a.suggested_role)}`)
  print(`\n下一步：npm run bridge -- handoff "${dir}"`)
  return dir
}

/** since 不合法先报错（不花一次登录请求）；凭据缺失或登录失败直接抛出（resolveQunicaToken 的中文提示说明两种办法） */
async function makeQunicaSource(cfg: Config, groupId: string, args: ExtractArgs, deps: ExtractDeps): Promise<TranscriptSource> {
  assertValidSince(args.since)
  const token = await resolveQunicaToken(cfg, deps.env, deps.fetchImpl)
  return createQunicaSource({
    baseUrl: cfg.qunica.baseUrl,
    token,
    groupId,
    threadId: args.thread,
    since: args.since,
    tokenEnv: cfg.qunica.tokenEnv,
    fetchImpl: deps.fetchImpl,
  })
}
