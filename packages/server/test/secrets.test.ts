import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hashPassword, verifyPassword } from '../src/auth.js'
import { AesGcmSecretStore, PlainFileSecretStore } from '../src/secrets.js'

test('scrypt 密码哈希：正确通过、错误拒绝、坏格式拒绝、同一密码两次哈希不同', async () => {
  const h = await hashPassword('correct-horse')
  assert.match(h, /^scrypt\$/)
  assert.equal(await verifyPassword('correct-horse', h), true)
  assert.equal(await verifyPassword('wrong', h), false)
  assert.equal(await verifyPassword('correct-horse', 'plain'), false)
  assert.notEqual(await hashPassword('correct-horse'), h)
})

test('AesGcmSecretStore：落盘是密文，能读回，换密钥读不出；删除生效', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-sec-'))
  const file = join(dir, 'settings.key')
  const store = new AesGcmSecretStore(file, 'data-key-1')
  await store.set('llm.apiKey', 'sk-很秘密')
  assert.equal(await store.get('llm.apiKey'), 'sk-很秘密')
  const raw = await readFile(file, 'utf8')
  assert.equal(raw.includes('sk-很秘密'), false)
  assert.equal(raw.includes('很秘密'), false)
  const other = new AesGcmSecretStore(file, 'data-key-2')
  await assert.rejects(other.get('llm.apiKey'))
  await store.set('llm.apiKey', undefined)
  assert.equal(await store.get('llm.apiKey'), undefined)
  assert.throws(() => new AesGcmSecretStore(file, ''), /DATA_KEY/)
})

test('PlainFileSecretStore：文件不存在时读到 undefined；写入后能读回', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-sec-'))
  const store = new PlainFileSecretStore(join(dir, 'settings.key'))
  assert.equal(await store.get('x'), undefined)
  await store.set('x', 'y')
  assert.equal(await store.get('x'), 'y')
  assert.equal(store.encrypted, false)
})
