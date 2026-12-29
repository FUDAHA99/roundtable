// 密钥存储：API 密钥不进 settings.json 明文。
// - 桌面端由 Electron 壳注入基于 safeStorage 的实现；
// - Docker 用 DATA_KEY 环境变量派生 AES-256-GCM 密钥（AesGcmSecretStore）；
// - 开发和测试用 PlainFileSecretStore（明文 JSON，文件名 settings.key，只在本机）。
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface SecretStore {
  get(name: string): Promise<string | undefined>
  set(name: string, value: string | undefined): Promise<void>
  /** 是否加密落盘；设置页据此提示 */
  readonly encrypted: boolean
}

type Bag = Record<string, string>

async function readBag(file: string): Promise<Bag> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Bag = {}
      for (const [k, v] of Object.entries(parsed)) if (typeof v === 'string') out[k] = v
      return out
    }
    return {}
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw e
  }
}

async function writeBag(file: string, bag: Bag): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(bag, null, 2) + '\n', 'utf8')
  await rename(tmp, file)
}

/** 明文 JSON 文件。只用于开发、测试，或用户明确接受的本机场景。 */
export class PlainFileSecretStore implements SecretStore {
  readonly encrypted = false
  constructor(private readonly file: string) {}
  async get(name: string): Promise<string | undefined> {
    return (await readBag(this.file))[name]
  }
  async set(name: string, value: string | undefined): Promise<void> {
    const bag = await readBag(this.file)
    if (value === undefined) delete bag[name]
    else bag[name] = value
    await writeBag(this.file, bag)
  }
}

/** 用一个口令（DATA_KEY）经 scrypt 派生密钥，每个值独立随机 IV，AES-256-GCM。 */
export class AesGcmSecretStore implements SecretStore {
  readonly encrypted = true
  private readonly key: Buffer
  constructor(
    private readonly file: string,
    dataKey: string,
  ) {
    if (!dataKey) throw new Error('DATA_KEY 不能为空')
    this.key = scryptSync(dataKey, 'roundtable-secret-store', 32)
  }
  private encrypt(plain: string): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return [iv.toString('base64'), body.toString('base64'), tag.toString('base64')].join('.')
  }
  private decrypt(packed: string): string {
    const [iv, body, tag] = packed.split('.')
    if (!iv || !body || !tag) throw new Error('密文格式不对')
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'))
    decipher.setAuthTag(Buffer.from(tag, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8')
  }
  async get(name: string): Promise<string | undefined> {
    const v = (await readBag(this.file))[name]
    return v === undefined ? undefined : this.decrypt(v)
  }
  async set(name: string, value: string | undefined): Promise<void> {
    const bag = await readBag(this.file)
    if (value === undefined) delete bag[name]
    else bag[name] = this.encrypt(value)
    await writeBag(this.file, bag)
  }
}

/** 测试用：只在内存里 */
export class MemorySecretStore implements SecretStore {
  readonly encrypted = false
  private readonly bag = new Map<string, string>()
  async get(name: string): Promise<string | undefined> {
    return this.bag.get(name)
  }
  async set(name: string, value: string | undefined): Promise<void> {
    if (value === undefined) this.bag.delete(name)
    else this.bag.set(name, value)
  }
}
