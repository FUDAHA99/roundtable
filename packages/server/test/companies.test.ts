import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { companyApp, scopedPath } from './helpers/company-app.js'

test('公司 CRUD：列表、新建（导入预置）、改名、删除需输入名称且最后一家不能删；目录进 trash', async () => {
  const { req, json, cid, dir, companies } = await companyApp()
  const list = await (await req('/api/companies')).json()
  assert.equal(list.companies.length, 1)
  assert.equal(list.companies[0].id, cid)
  assert.equal(list.companies[0].name, '测试公司')

  const created = await json('/api/companies', 'POST', { name: '第二家' })
  assert.equal(created.status, 201)
  const second = await created.json()
  assert.match(second.slug, /第二家/)
  assert.equal((await (await req(`/api/companies/${second.id}/personas`)).json()).personas.length > 0, true, '新公司有预置岗位')
  assert.equal((await (await req('/api/companies')).json()).companies.map((c: { id: string }) => c.id).join(','), `${cid},${second.id}`)

  const renamed = await (await json(`/api/companies/${second.id}`, 'PUT', { name: '改名了' })).json()
  assert.equal(renamed.name, '改名了')
  assert.equal((await (await req(`/api/companies/${second.id}`)).json()).name, '改名了')
  assert.equal((await json('/api/companies', 'POST', { name: '   ' })).status, 400)

  const mismatch = await json(`/api/companies/${second.id}`, 'DELETE', { confirmName: '不对' })
  assert.equal(mismatch.status, 400)
  assert.equal((await mismatch.json()).code, 'confirm_mismatch')
  const gone = await json(`/api/companies/${second.id}`, 'DELETE', { confirmName: '改名了' })
  assert.equal(gone.status, 204)
  assert.equal((await req(`/api/companies/${second.id}`)).status, 404)
  assert.equal((await req(`/api/companies/${second.id}/rooms`)).status, 404)
  assert.equal((await (await req(`/api/companies/${second.id}/rooms`)).json()).code, 'company_not_found')
  assert.ok(
    (await readdir(join(dir, 'trash'))).some((n) => n.startsWith(second.id)),
    '删除的公司挪进 trash',
  )
  assert.equal(companies.size, 1)

  const last = await json(`/api/companies/${cid}`, 'DELETE', { confirmName: '测试公司' })
  assert.equal(last.status, 409)
  assert.equal((await last.json()).code, 'last_company')
})

test('公司之间互不可见；v0.1 的旧路径不再存在', async () => {
  const { app, cookie, req, json, base } = await companyApp()
  const other = await (await json('/api/companies', 'POST', { name: '别家' })).json()
  const otherBase = `/api/companies/${other.id}`

  await json(`${base}/profile`, 'PUT', { text: '# 甲公司' })
  await json(`${otherBase}/profile`, 'PUT', { text: '# 乙公司' })
  assert.deepEqual(await (await req(`${base}/profile`)).json(), { text: '# 甲公司' })
  assert.deepEqual(await (await req(`${otherBase}/profile`)).json(), { text: '# 乙公司' })

  const room = await (await json(`${base}/rooms`, 'POST', { title: '甲的会', personaIds: [] })).json()
  assert.equal((await (await req(`${otherBase}/rooms`)).json()).rooms.length, 0)
  assert.equal((await req(`${otherBase}/rooms/${room.id}`)).status, 404)
  assert.equal((await req(`${base}/rooms/${room.id}`)).status, 200)

  // 直接打旧路径（不经 req 的改写）
  for (const legacy of ['/api/company', '/api/personas', '/api/rooms', `/api/tasks/${room.id}`]) {
    const res = await app.request(legacy, { headers: { cookie } })
    assert.equal(res.status, 404, `${legacy} 应 404`)
  }
  assert.equal(scopedPath(base, '/api/company'), `${base}/profile`)
  assert.equal(scopedPath(base, '/api/rooms/x/tasks'), `${base}/rooms/x/tasks`)
  assert.equal(scopedPath(base, '/api/settings'), '/api/settings')
})

test('事件带 companyId：两家公司的房间事件各自打标', async () => {
  const { json, base, emitted, cid } = await companyApp()
  const other = await (await json('/api/companies', 'POST', { name: '别家' })).json()
  const room = await (await json(`${base}/rooms`, 'POST', { title: '甲', personaIds: [] })).json()
  const otherRoom = await (await json(`/api/companies/${other.id}/rooms`, 'POST', { title: '乙', personaIds: [] })).json()
  await json(`${base}/rooms/${room.id}/digest`, 'POST')
  await json(`/api/companies/${other.id}/rooms/${otherRoom.id}/digest`, 'POST')
  const digests = emitted.filter((e) => e.type === 'engine:message')
  assert.equal(digests.length, 2)
  assert.deepEqual(
    digests.map((e) => [e.companyId, e.roomId]),
    [
      [cid, room.id],
      [other.id, otherRoom.id],
    ],
  )
})
