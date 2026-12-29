import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { companyApp } from './helpers/company-app.js'

test('workspace-files 路由：未绑工作区返 400；绑定后列出文件并附加投喂进讨论消息流', async () => {
  const { req, json, base } = await companyApp()
  const wsDir = await mkdtemp(join(tmpdir(), 'rt-ws-route-'))
  try {
    await mkdir(join(wsDir, 'src'), { recursive: true })
    await writeFile(join(wsDir, 'src/billing.ts'), 'export function calcPrice(tier: string) { return 99 }\n', 'utf8')
    await writeFile(join(wsDir, '.env'), 'API_KEY=secret\n', 'utf8')

    const templates = (await (await req(`${base}/templates`)).json()).templates as Array<{ id: string }>
    const room = await (
      await json(`${base}/rooms`, 'POST', {
        title: '计费模块代码走查',
        topic: '审查计费公式边界',
        templateId: templates[0]!.id,
      })
    ).json()

    const noWs = await req(`${base}/rooms/${room.id}/workspace/files`)
    assert.equal(noWs.status, 400)
    assert.equal((await noWs.json()).code, 'workspace_required')

    const bindRes = await json(`${base}/rooms/${room.id}/workspace`, 'POST', { path: wsDir })
    assert.equal(bindRes.status, 200)

    const listRes = await req(`${base}/rooms/${room.id}/workspace/files`)
    assert.equal(listRes.status, 200)
    const listBody = await listRes.json()
    assert.deepEqual(
      listBody.files.map((f: { path: string }) => f.path),
      ['src/billing.ts'],
    )

    const traversal = await json(`${base}/rooms/${room.id}/workspace/attach`, 'POST', {
      paths: ['../hack.txt'],
    })
    assert.equal(traversal.status, 400)
    assert.equal((await traversal.json()).code, 'outside_workspace')

    const envBlocked = await json(`${base}/rooms/${room.id}/workspace/attach`, 'POST', {
      paths: ['.env'],
    })
    assert.equal(envBlocked.status, 400)
    assert.equal((await envBlocked.json()).code, 'sensitive_file')

    const attachRes = await json(`${base}/rooms/${room.id}/workspace/attach`, 'POST', {
      paths: ['src/billing.ts'],
      note: '请看下 calcPrice 是否漏了币种参数',
    })
    assert.equal(attachRes.status, 201)
    const attachBody = await attachRes.json()
    assert.equal(attachBody.attached.length, 1)
    assert.match(attachBody.message.content, /calcPrice/)
    assert.match(attachBody.message.content, /请看下 calcPrice 是否漏了币种参数/)

    const msgs = (await (await req(`${base}/rooms/${room.id}/messages`)).json()).messages
    assert.equal(msgs.length, 1)
    assert.equal(msgs[0].id, attachBody.message.id)
  } finally {
    await rm(wsDir, { recursive: true, force: true })
  }
})
