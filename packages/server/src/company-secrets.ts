// 公司密钥库（v0.2 设计 8.2）：值进 SecretStore（桌面 safeStorage / 服务器 DATA_KEY AES-GCM / 本机明文），
// 名字与更新时间进 secrets.meta.json；界面只写不读，任务运行时按名字解出并以环境变量注入。
import { readFile } from 'node:fs/promises'
import { writeAtomic } from '@roundtable/core/store'
import type { SecretStore } from './secrets.js'

export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/
export const SECRET_VALUE_MAX = 10_000

export type SecretMeta = { name: string; updatedAt: string }

export class CompanySecretsError extends Error {
  constructor(
    readonly code: 'invalid_input' | 'not_found',
    message: string,
  ) {
    super(message)
    this.name = 'CompanySecretsError'
  }
}

export class CompanySecrets {
  private readonly now: () => Date

  constructor(
    private readonly store: SecretStore,
    private readonly metaFile: string,
    opts: { now?: () => Date } = {},
  ) {
    this.now = opts.now ?? (() => new Date())
  }

  get encrypted(): boolean {
    return this.store.encrypted
  }

  private async readMeta(): Promise<Record<string, string>> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.metaFile, 'utf8'))
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && SECRET_NAME_RE.test(k)) out[k] = v
      return out
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw e
    }
  }

  private async writeMeta(meta: Record<string, string>): Promise<void> {
    await writeAtomic(this.metaFile, JSON.stringify(meta, null, 2) + '\n')
  }

  async list(): Promise<SecretMeta[]> {
    const meta = await this.readMeta()
    return Object.entries(meta)
      .map(([name, updatedAt]) => ({ name, updatedAt }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  async set(name: string, value: string): Promise<SecretMeta> {
    if (!SECRET_NAME_RE.test(name))
      throw new CompanySecretsError('invalid_input', '密钥名只能是大写字母、数字、下划线，以字母开头，最长 64 位')
    if (typeof value !== 'string' || value.length === 0 || value.length > SECRET_VALUE_MAX)
      throw new CompanySecretsError('invalid_input', `密钥值长度须在 1–${SECRET_VALUE_MAX} 之间`)
    await this.store.set(name, value)
    const meta = await this.readMeta()
    const updatedAt = this.now().toISOString()
    meta[name] = updatedAt
    await this.writeMeta(meta)
    return { name, updatedAt }
  }

  async remove(name: string): Promise<void> {
    const meta = await this.readMeta()
    if (!(name in meta)) throw new CompanySecretsError('not_found', '没有这个密钥')
    await this.store.set(name, undefined)
    delete meta[name]
    await this.writeMeta(meta)
  }

  async get(name: string): Promise<string | undefined> {
    return SECRET_NAME_RE.test(name) ? this.store.get(name) : undefined
  }

  /** 按名字批量取；缺的名字值为 undefined */
  async resolve(names: string[]): Promise<Record<string, string | undefined>> {
    const out: Record<string, string | undefined> = {}
    for (const n of new Set(names)) out[n] = await this.get(n)
    return out
  }

  /** 全部名字 → 值（给 MCP 清单解引用与日志脱敏用） */
  async all(): Promise<Record<string, string>> {
    const out: Record<string, string> = {}
    for (const { name } of await this.list()) {
      const v = await this.store.get(name)
      if (v !== undefined) out[name] = v
    }
    return out
  }
}
