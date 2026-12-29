import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  formatWorkspaceAttachments,
  isSensitiveWorkspacePath,
  listWorkspaceFiles,
  WorkspaceFileError,
} from '../src/store/workspace-files.js'

test('isSensitiveWorkspacePath：拦截 .env / 私钥 / 凭据文件，但放行 .env.example', () => {
  assert.equal(isSensitiveWorkspacePath('.env'), true)
  assert.equal(isSensitiveWorkspacePath('.env.production'), true)
  assert.equal(isSensitiveWorkspacePath('config/.env.local'), true)
  assert.equal(isSensitiveWorkspacePath('certs/server.pem'), true)
  assert.equal(isSensitiveWorkspacePath('.ssh/config'), true)
  assert.equal(isSensitiveWorkspacePath('id_rsa'), true)
  assert.equal(isSensitiveWorkspacePath('.env.example'), false)
  assert.equal(isSensitiveWorkspacePath('src/auth/keyManager.ts'), false)
})

test('listWorkspaceFiles & formatWorkspaceAttachments：安全扫描、动态围栏、拦截越界与二进制', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rt-wsfiles-'))
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(join(root, 'node_modules/pkg'), { recursive: true })
    await mkdir(join(root, '.git'), { recursive: true })

    await writeFile(join(root, 'src/index.ts'), 'export const answer = 42\n', 'utf8')
    await writeFile(join(root, 'README.md'), '# Title\n\n```ts\nconst x = 1\n```\n', 'utf8')
    await writeFile(join(root, '.env'), 'SECRET=topsecret\n', 'utf8')
    await writeFile(join(root, '.env.example'), 'SECRET=\n', 'utf8')
    await writeFile(join(root, 'node_modules/pkg/index.js'), 'module.exports = 1\n', 'utf8')
    await writeFile(join(root, '.git/HEAD'), 'ref: refs/heads/main\n', 'utf8')
    await writeFile(join(root, 'raw.dat'), Buffer.from([0x89, 0x50, 0x00, 0x01]))

    const files = await listWorkspaceFiles(root)
    const paths = files.map((f) => f.path).sort()
    assert.deepEqual(paths, ['.env.example', 'README.md', 'raw.dat', 'src/index.ts'].sort())

    const filtered = await listWorkspaceFiles(root, { query: 'index' })
    assert.deepEqual(
      filtered.map((f) => f.path),
      ['src/index.ts'],
    )

    const ok = await formatWorkspaceAttachments(root, ['src/index.ts', 'README.md'], {
      note: '请评审入口与文档',
    })
    assert.equal(ok.attached.length, 2)
    assert.match(ok.content, /请评审入口与文档/)
    assert.match(ok.content, /#### 📎 工作区文件：`src\/index\.ts`/)
    // README.md 内部已有 ```，外层围栏应自动升至 ````
    assert.match(ok.content, /````markdown/)

    await assert.rejects(
      () => formatWorkspaceAttachments(root, ['../outside.txt']),
      (err: unknown) => err instanceof WorkspaceFileError && err.code === 'outside_workspace',
    )

    await assert.rejects(
      () => formatWorkspaceAttachments(root, ['.env']),
      (err: unknown) => err instanceof WorkspaceFileError && err.code === 'sensitive_file',
    )

    await assert.rejects(
      () => formatWorkspaceAttachments(root, ['raw.dat']),
      (err: unknown) => err instanceof WorkspaceFileError && err.code === 'binary_file',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
