import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { ESLint } from 'eslint'

const repoRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)))

test('CHANGELOG.md 必须包含当前 package.json 版本号的发布记录（防发版漏写 CHANGELOG）', () => {
  const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as { version: string }
  const changelog = readFileSync(resolve(repoRoot, 'CHANGELOG.md'), 'utf8')
  const escaped = pkg.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  assert.match(
    changelog,
    new RegExp(`^##\\s+\\[${escaped}\\]\\s+-\\s+\\d{4}-\\d{2}-\\d{2}`, 'm'),
    `CHANGELOG.md 缺少当前版本 [${pkg.version}] 的发布章节`,
  )
})

test('GitHub Actions 发布流水线必须前置 CI 门禁，且 Docker 不对 app-v1 或同次打标重复构建', () => {
  const ciYml = readFileSync(resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8')
  const desktopYml = readFileSync(resolve(repoRoot, '.github/workflows/desktop-release.yml'), 'utf8')
  const dockerYml = readFileSync(resolve(repoRoot, '.github/workflows/docker-publish.yml'), 'utf8')

  assert.match(ciYml, /workflow_call:/, 'ci.yml 应支持被发布流水线通过 workflow_call 复用')
  assert.match(ciYml, /npm run lint/, 'ci.yml 应执行 ESLint 检查')
  assert.match(ciYml, /npm run format:check/, 'ci.yml 应执行 Prettier 格式检查')
  assert.match(ciYml, /npm run typecheck/, 'ci.yml 应执行全仓类型检查')

  assert.match(desktopYml, /uses:\s*\.\/\.github\/workflows\/ci\.yml/, '桌面端发布 workflow 应复用 ci.yml 前置校验')
  assert.match(desktopYml, /needs:\s*verify/, '桌面端打包 job 应声明 needs: verify')

  assert.doesNotMatch(dockerYml, /app-v1/, 'docker-publish.yml 不应再对 app-v1 重复构建镜像')
  assert.match(dockerYml, /workflow_run:/, 'docker-publish.yml 在 main 分支应等待 CI workflow_run 完成')
  assert.match(dockerYml, /uses:\s*\.\/\.github\/workflows\/ci\.yml/, 'docker-publish.yml 在 tag/手动触发时应先运行 ci.yml')
  assert.match(dockerYml, /needs:\s*verify/, 'docker 构建 job 应依赖 verify 门禁')
  assert.match(dockerYml, /git ls-remote --tags origin/, 'docker-publish.yml 应跳过已被 v* 标签覆盖的同 SHA 分支构建')
})

test('ESLint 规则实测拦截：components/ui 深层导入、前端值导入 core Node 子模块与空 .catch 吞错', async () => {
  const eslint = new ESLint({ cwd: repoRoot })

  const deepUiImport = await eslint.lintText("import { Button } from '../components/ui/Button'\nexport const demo = Button\n", {
    filePath: resolve(repoRoot, 'packages/web/src/pages/RuleProbe.tsx'),
  })
  assert.ok(
    deepUiImport[0]?.messages.some((m) => m.ruleId === 'no-restricted-imports' && m.message.includes('components/ui')),
    '业务页面绕过 components/ui 桶导入子文件应被 ESLint 拦截',
  )

  const coreRuntimeImport = await eslint.lintText(
    "import { TaskQueue } from '@roundtable/core/executor/queue'\nexport const q = TaskQueue\n",
    { filePath: resolve(repoRoot, 'packages/web/src/pages/RuleProbe.tsx') },
  )
  assert.ok(
    coreRuntimeImport[0]?.messages.some((m) => m.ruleId === 'no-restricted-imports' && m.message.includes('@roundtable/core/constants')),
    '前端值导入含 Node 运行时的 @roundtable/core 子模块应被 ESLint 拦截',
  )

  const allowedCoreContracts = await eslint.lintText(
    "import { PLATFORM_LABELS } from '@roundtable/core/constants'\nimport type { TaskStatus } from '@roundtable/core/contracts'\nexport const x: Record<string, string> & { s?: TaskStatus } = PLATFORM_LABELS\n",
    { filePath: resolve(repoRoot, 'packages/web/src/pages/RuleProbe.tsx') },
  )
  assert.deepEqual(allowedCoreContracts[0]?.messages, [], '前端从 @roundtable/core/constants 与 import type contracts 导入应零告警放行')

  const emptyCatch = await eslint.lintText('void Promise.resolve().catch(() => {})\nvoid Promise.resolve().catch(() => undefined)\n', {
    filePath: resolve(repoRoot, 'packages/core/src/executor/rule-probe.ts'),
  })
  const restrictedHits = emptyCatch[0]?.messages.filter((m) => m.ruleId === 'no-restricted-syntax') ?? []
  assert.equal(restrictedHits.length, 2, '空 .catch(() => {}) 与 .catch(() => undefined) 均应被 ESLint 拦截')
})
