// 公司实体与目录（v0.2 设计第 4 节）。一台机器上跑多家"一人公司"：
//   companies/<companyId>/company.json      元信息
//   companies/<companyId>/...               该公司的全部数据（profile.md、personas/、templates/、rooms/…，由 DataDir 管）
//   trash/<companyId>-<时间戳>/             删除的公司先挪到这里，不直接销毁
// 公司 id 会出现在接口路径里，只允许字母数字、下划线、连字符，杜绝路径穿越。
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { slugify, writeAtomic } from '../store.js'

export const CompanySchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, '公司名称不能为空').max(80, '公司名称最长 80 字'),
  /** 由名称生成的目录友好标识，仅展示与导出用；唯一性不保证 */
  slug: z.string().min(1),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
})
export type Company = z.infer<typeof CompanySchema>

export const COMPANIES_DIR = 'companies'
export const TRASH_DIR = 'trash'
export const COMPANY_FILE = 'company.json'
/** v0.1 数据迁移过来的那家公司固定用这个 id */
export const DEFAULT_COMPANY_ID = 'default'

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/

export function isValidCompanyId(id: string): boolean {
  return ID_RE.test(id)
}

export type CompanyStoreOptions = {
  now?: () => Date
  newId?: () => string
  warn?: (message: string) => void
}

function isEnoent(e: unknown): boolean {
  return (e as NodeJS.ErrnoException)?.code === 'ENOENT'
}

export class CompanyStore {
  readonly root: string
  private readonly now: () => Date
  private readonly newId: () => string
  private readonly warn: (message: string) => void

  constructor(root: string, opts: CompanyStoreOptions = {}) {
    this.root = resolve(root)
    this.now = opts.now ?? (() => new Date())
    // 短 id 够用，也让目录名和接口路径短一点
    this.newId = opts.newId ?? (() => randomUUID().replace(/-/g, '').slice(0, 12))
    this.warn = opts.warn ?? ((m) => console.warn(m))
  }

  companiesDir(): string {
    return join(this.root, COMPANIES_DIR)
  }

  trashDir(): string {
    return join(this.root, TRASH_DIR)
  }

  /** 某公司的数据目录；id 不合法直接抛错，不去碰文件系统 */
  dirOf(id: string): string {
    if (!isValidCompanyId(id)) throw new Error(`公司 id 不合法：${id}`)
    return join(this.companiesDir(), id)
  }

  async list(): Promise<Company[]> {
    let names: string[]
    try {
      names = await readdir(this.companiesDir())
    } catch (e) {
      if (isEnoent(e)) return []
      throw e
    }
    const out: Company[] = []
    for (const name of names) {
      if (!isValidCompanyId(name)) continue
      const c = await this.get(name).catch((e: Error) => {
        this.warn(`公司 ${name} 读取失败，已跳过：${e.message}`)
        return undefined
      })
      if (c) out.push(c)
    }
    return out.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id.localeCompare(b.id)))
  }

  async get(id: string): Promise<Company | undefined> {
    if (!isValidCompanyId(id)) return undefined
    try {
      const raw: unknown = JSON.parse(await readFile(join(this.dirOf(id), COMPANY_FILE), 'utf8'))
      const r = CompanySchema.safeParse(raw)
      if (!r.success) throw new Error(`company.json 不合法：${z.prettifyError(r.error).split('\n')[0]}`)
      // 目录名才是真正的 id；文件里的 id 若对不上以目录为准
      return r.data.id === id ? r.data : { ...r.data, id }
    } catch (e) {
      if (isEnoent(e)) return undefined
      throw e
    }
  }

  /**
   * 新建公司。目录已存在但没有 company.json 时允许（迁移会先把旧数据搬进去再登记）；
   * 已有 company.json 则拒绝。
   */
  async create(name: string, opts: { id?: string } = {}): Promise<Company> {
    const id = opts.id ?? this.newId()
    const dir = this.dirOf(id)
    if (await this.get(id)) throw new Error(`公司已存在：${id}`)
    const stamp = this.now().toISOString()
    const company = CompanySchema.parse({ id, name, slug: slugify(name), createdAt: stamp, updatedAt: stamp })
    await mkdir(dir, { recursive: true })
    await writeAtomic(join(dir, COMPANY_FILE), JSON.stringify(company, null, 2) + '\n')
    return company
  }

  async rename(id: string, name: string): Promise<Company> {
    const cur = await this.get(id)
    if (!cur) throw new Error(`公司不存在：${id}`)
    const next = CompanySchema.parse({ ...cur, name, slug: slugify(name), updatedAt: this.now().toISOString() })
    await writeAtomic(join(this.dirOf(id), COMPANY_FILE), JSON.stringify(next, null, 2) + '\n')
    return next
  }

  /** 把公司目录整个挪进 trash；返回落点，公司不存在返回 undefined */
  async remove(id: string): Promise<string | undefined> {
    const dir = this.dirOf(id)
    const exists = await stat(dir).then(
      (s) => s.isDirectory(),
      () => false,
    )
    if (!exists) return undefined
    await mkdir(this.trashDir(), { recursive: true })
    const stamp = this.now().toISOString().replace(/[:.]/g, '-')
    const target = join(this.trashDir(), `${id}-${stamp}`)
    await rename(dir, target)
    return target
  }
}
