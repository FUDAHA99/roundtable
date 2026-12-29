import { createInterface, type Interface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import type { ActionItem, IssueItem } from '../types.js'

export type Command =
  | { kind: 'all' }
  | { kind: 'select'; indexes: number[] }
  | { kind: 'edit'; index: number }
  | { kind: 'assign'; index: number; agent: string }
  | { kind: 'describe'; index: number }
  | { kind: 'quit' }
  | { kind: 'invalid'; reason: string }

export type ReviewIo = {
  print(line: string): void
  ask(prompt: string): Promise<string>
}

const HELP = '输入：all | 1,3（选中编号）| e2（改标题）| a2 <agent>（改指派）| d2（看描述）| q（退出）'

/** 中文输入法常打出全角逗号、全角数字和全角字母，统一换成半角再解析 */
function normalize(input: string): string {
  return input
    .trim()
    .replace(/，/g, ',')
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
}

/** 命令字母不分大小写；agent 名保留用户输入的原样 */
export function parseCommand(input: string, count: number): Command {
  const s = normalize(input)
  const lower = s.toLowerCase()
  const inRange = (n: number) => Number.isInteger(n) && n >= 1 && n <= count
  if (lower === 'q') return { kind: 'quit' }
  if (lower === 'all') return { kind: 'all' }
  let m = s.match(/^e(\d+)$/i)
  if (m) return inRange(+m[1]) ? { kind: 'edit', index: +m[1] - 1 } : { kind: 'invalid', reason: '编号超出范围' }
  m = s.match(/^d(\d+)$/i)
  if (m) return inRange(+m[1]) ? { kind: 'describe', index: +m[1] - 1 } : { kind: 'invalid', reason: '编号超出范围' }
  m = s.match(/^a(\d+)\s+(\S+)$/i)
  if (m) return inRange(+m[1]) ? { kind: 'assign', index: +m[1] - 1, agent: m[2] } : { kind: 'invalid', reason: '编号超出范围' }
  if (/^a\d+$/i.test(s)) return { kind: 'invalid', reason: 'a 后面要跟 agent 名，例如 a2 codex-dev' }
  if (/^\d+(\s*,\s*\d+)*$/.test(s)) {
    const nums = s.split(',').map((x) => +x.trim())
    if (nums.every(inRange)) return { kind: 'select', indexes: [...new Set(nums)].map((n) => n - 1) }
    return { kind: 'invalid', reason: '编号超出范围' }
  }
  return { kind: 'invalid', reason: HELP }
}

function renderTable(items: IssueItem[], actions: ActionItem[]): string[] {
  return items.map((it, i) => {
    const a = actions.find((x) => x.id === it.id)
    const pri = (a?.priority ?? '').padEnd(6)
    const flag = it.status === 'proposed' ? ' ' : `(${it.status})`
    return `[${i + 1}] ${pri} ${it.title}  → ${it.assignee ?? '-'} ${flag}`
  })
}

export async function reviewItems(items: IssueItem[], actions: ActionItem[], io: ReviewIo): Promise<{ selected: IssueItem[] }> {
  const work = items.map((i) => ({ ...i }))
  for (;;) {
    io.print('')
    for (const line of renderTable(work, actions)) io.print(line)
    io.print(HELP)
    const cmd = parseCommand(await io.ask('> '), work.length)
    switch (cmd.kind) {
      case 'quit':
        return { selected: [] }
      case 'all':
        return { selected: work.filter((i) => i.status === 'proposed') }
      case 'select':
        return { selected: cmd.indexes.map((i) => work[i]).filter((i) => i.status === 'proposed') }
      case 'edit': {
        const title = (await io.ask(`新标题（当前：${work[cmd.index].title}）> `)).trim()
        if (title) work[cmd.index].title = title
        break
      }
      case 'assign':
        work[cmd.index].assignee = cmd.agent
        break
      case 'describe': {
        const a = actions.find((x) => x.id === work[cmd.index].id)
        io.print(`--- d${cmd.index + 1} ${work[cmd.index].title} ---`)
        io.print(a?.description ?? '（无描述）')
        io.print(`理由：${a?.rationale ?? ''}`)
        break
      }
      case 'invalid':
        io.print(`无法识别：${cmd.reason}`)
    }
  }
}

const STDIN_CLOSED = '标准输入已关闭，无法继续交互：handoff 需要在终端里运行'
const CTRL_C = '已按 Ctrl+C，handoff 中止'

/**
 * 终端 IO。readline 在第一次 ask 时才创建：预检可能跑几十秒，这期间不占着 stdin（raw 模式），
 * 用户提前敲的字不会被当成第一个回答，Ctrl+C 也按默认行为直接中止。
 * stdin 到 EOF 时 Node 的 readline 只 emit 'close'，不结算挂着的 question()（命令会静默地以 0 退出）；
 * 关闭后再 question() 则抛英文 ERR_USE_AFTER_CLOSE。这两种情况这里都换成中文错误。
 * input / output 可注入，测试用 PassThrough 驱动。
 */
export function createConsoleIo(
  input: NodeJS.ReadableStream = stdin,
  output: NodeJS.WritableStream = stdout,
): ReviewIo & { close(): void } {
  let rl: Interface | undefined
  let closed = false
  let rejectPending: ((e: Error) => void) | undefined
  const settle = (e: Error) => {
    const reject = rejectPending
    rejectPending = undefined
    reject?.(e)
  }
  const ensure = (): Interface => {
    if (!rl) {
      rl = createInterface({ input, output })
      rl.once('close', () => {
        closed = true
        // Ctrl+C 时 Node 先 close() 再用 AbortError 结算 question()：让它先到，只有 EOF 才轮到这里兜底
        setImmediate(() => settle(new Error(STDIN_CLOSED)))
      })
    }
    return rl
  }
  return {
    print: (l) => {
      output.write(`${l}\n`)
    },
    ask: (p) => {
      if (closed) return Promise.reject(new Error(STDIN_CLOSED))
      return new Promise<string>((resolve, reject) => {
        rejectPending = reject
        ensure()
          .question(p)
          .then(
            (answer) => {
              rejectPending = undefined
              resolve(answer)
            },
            (e: unknown) =>
              settle((e as { name?: unknown } | null)?.name === 'AbortError' ? new Error(CTRL_C, { cause: e }) : (e as Error)),
          )
      })
    },
    close: () => {
      closed = true
      rl?.close() // 已关闭时 Node 的 close() 是空操作
    },
  }
}
