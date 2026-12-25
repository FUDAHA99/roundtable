import { parseArgs } from 'node:util'
import { extractCommand } from './commands/extract.js'
import { handoffCommand } from './commands/handoff.js'
import { syncCommand } from './commands/sync.js'

const USAGE = `用法：
  bridge extract --file <transcript.md|.jsonl>
  bridge extract --qunica <groupId> [--thread <threadId>] [--since <ISO时间>]
  bridge handoff <会话目录>
  bridge sync <会话目录> [--post] [--summarize]
所有命令可加 --config <file>（默认 roundtable.config.json）；-h / --help 显示本用法`

/** node:util 拒绝未知参数时的报错是英文（Unknown option …），包一层中文并附上用法 */
function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        file: { type: 'string' },
        qunica: { type: 'string' },
        thread: { type: 'string' },
        since: { type: 'string' },
        config: { type: 'string' },
        post: { type: 'boolean', default: false },
        summarize: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
  } catch (e) {
    throw new Error(`参数不正确：${(e as Error).message}\n${USAGE}`, { cause: e })
  }
}

async function main(argv: string[]) {
  const { values, positionals } = parse(argv)
  const [cmd, target] = positionals
  if (values.help || !cmd) {
    console.log(USAGE)
    return
  }
  switch (cmd) {
    case 'extract':
      await extractCommand({ file: values.file, qunica: values.qunica, thread: values.thread, since: values.since, config: values.config })
      return
    case 'handoff':
      if (!target) throw new Error('用法：bridge handoff <会话目录>')
      await handoffCommand(target, { config: values.config })
      return
    case 'sync':
      if (!target) throw new Error('用法：bridge sync <会话目录> [--post] [--summarize]')
      await syncCommand(target, { post: values.post, summarize: values.summarize }, { config: values.config })
      return
    default:
      throw new Error(`未知命令 ${cmd}\n${USAGE}`)
  }
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(`错误：${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
