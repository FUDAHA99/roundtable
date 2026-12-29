import assert from 'node:assert/strict'
import { test } from 'node:test'
import { companyApp } from './helpers/company-app.js'

test('company-bundle 路由：导出当前公司迁移包并通过 /api/companies/import 恢复为新公司空间', async () => {
  const { req, json, base, rt, companies } = await companyApp({ companyName: '星辰实验室' })

  try {
    await json(`${base}/profile`, 'PUT', { text: '# 星辰实验室\nAI 原生产品研发' })
    await rt.secrets.set('OPENAI_API_KEY', 'sk-super-secret-value-never-export')

    const templates = (await (await req(`${base}/templates`)).json()).templates as Array<{ id: string }>
    const room = await (
      await json(`${base}/rooms`, 'POST', {
        title: '首版架构敲定',
        topic: '确定技术栈选型',
        templateId: templates[0]!.id,
      })
    ).json()
    await json(`${base}/rooms/${room.id}/engine/interject`, 'POST', { text: '统一采用 TypeScript 全栈' })

    const exportRes = await req(`${base}/export?includeRooms=1`)
    assert.equal(exportRes.status, 200)
    const exportBody = await exportRes.json()
    assert.equal(exportBody.filename, '星辰实验室.roundtable-company.json')
    assert.ok(!JSON.stringify(exportBody).includes('sk-super-secret-value-never-export'))
    assert.deepEqual(exportBody.bundle.secretNames, ['OPENAI_API_KEY'])

    const importRes = await json('/api/companies/import', 'POST', {
      bundle: exportBody.bundle,
    })
    assert.equal(importRes.status, 201)
    const importBody = await importRes.json()
    assert.equal(importBody.company.name, '星辰实验室（导入）')
    assert.deepEqual(importBody.requiredSecrets, ['OPENAI_API_KEY'])
    assert.equal(importBody.imported.rooms, 1)

    const newCid = importBody.company.id as string
    const newProfile = await (await req(`/api/companies/${newCid}/profile`)).json()
    assert.equal(newProfile.text, '# 星辰实验室\nAI 原生产品研发')
    const newRooms = (await (await req(`/api/companies/${newCid}/rooms`)).json()).rooms
    assert.equal(newRooms.length, 1)
    assert.equal(newRooms[0].title, '首版架构敲定')
  } finally {
    for (const c of companies.list()) {
      await companies.get(c.id)?.shutdown()
    }
  }
})
