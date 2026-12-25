import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'

const scriptFile = process.env.FAKE_AGENT_SCRIPT

if (!scriptFile) {
  process.stdout.write('{"type":"fake.noscript"}\n')
  process.exitCode = 2
} else {
  const script = JSON.parse(await readFile(scriptFile, 'utf8'))
  const args = process.argv.slice(2)
  const outputIndex = args.findIndex((arg) => arg === '-o' || arg === '--output-last-message')
  const lastMessageFile = outputIndex === -1 ? undefined : args[outputIndex + 1]

  if (script.readStdin) {
    process.stdin.setEncoding('utf8')
    let prompt = ''
    for await (const chunk of process.stdin) prompt += chunk
    process.stdout.write(`${JSON.stringify({ type: 'fake.stdin', length: prompt.length })}\n`)
  }

  for (const step of script.steps ?? []) {
    if (step.line !== undefined) process.stdout.write(`${step.line}\n`)
    if (step.sleep !== undefined) await setTimeout(step.sleep)
    if (step.write) await writeFile(step.write.path, step.write.content, 'utf8')
    if (step.stderr !== undefined) process.stderr.write(`${step.stderr}\n`)
    if (step.hang) {
      // 保持事件循环存活并忽略软终止，供运行器验证强制清理。
      process.on('SIGTERM', () => {})
      process.on('SIGINT', () => {})
      await new Promise(() => setInterval(() => {}, 1000))
    }
    if (step.lastMessage !== undefined && lastMessageFile) {
      await writeFile(lastMessageFile, step.lastMessage, 'utf8')
    }
  }

  process.exitCode = script.exitCode ?? 0
}
