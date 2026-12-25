// R2：Node 不经 shell 能否 spawn multica.exe，并看 issue create 的 priority 说明
import { spawn } from 'node:child_process'

function run(args) {
  return new Promise((resolve) => {
    const child = spawn('multica', args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (b) => (out += b))
    child.stderr.on('data', (b) => (err += b))
    child.on('error', (e) => resolve({ code: -1, out, err: String(e) }))
    child.on('close', (code) => resolve({ code, out, err }))
  })
}

const ws = await run(['workspace', 'list', '--output', 'json'])
console.log('workspace list: exit', ws.code)
try {
  const parsed = JSON.parse(ws.out)
  console.log('  JSON 顶层类型:', Array.isArray(parsed) ? `array(${parsed.length})` : Object.keys(parsed).join(','))
} catch {
  console.log('  stdout 不是 JSON:', ws.out.slice(0, 200), ws.err.slice(0, 200))
}

const help = await run(['issue', 'create', '--help'])
const line = help.out.split('\n').find((l) => l.includes('--priority'))
console.log('issue create --priority 说明:', line?.trim())

const agents = await run(['agent', 'list', '--output', 'json'])
console.log('agent list: exit', agents.code, '前 300 字:', agents.out.slice(0, 300))

const projects = await run(['project', 'list', '--output', 'json'])
console.log('project list: exit', projects.code, '前 300 字:', projects.out.slice(0, 300))
