// 用 Electron safeStorage（Windows 上是 DPAPI）加密 API 密钥，密文以 base64 存在 settings.key。
// safeStorage 不可用时（极少见：无 keychain 的 Linux）退回明文并在日志里警告。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { safeStorage } from 'electron'
import type { SecretStore } from '@roundtable/server'

type Bag = Record<string, string>

export class SafeStorageSecretStore implements SecretStore {
  readonly encrypted: boolean

  constructor(
    private readonly file: string,
    private readonly log: (line: string) => void = () => {},
  ) {
    this.encrypted = safeStorage.isEncryptionAvailable()
    if (!this.encrypted) this.log('警告：本机不支持 safeStorage 加密，API 密钥将明文保存')
  }

  private async read(): Promise<Bag> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const bag: Bag = {}
        for (const [k, v] of Object.entries(parsed)) if (typeof v === 'string') bag[k] = v
        return bag
      }
      return {}
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw e
    }
  }

  private async write(bag: Bag): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(bag, null, 2) + '\n', 'utf8')
    await rename(tmp, this.file)
  }

  async get(name: string): Promise<string | undefined> {
    const v = (await this.read())[name]
    if (v === undefined) return undefined
    if (!this.encrypted) return v
    return safeStorage.decryptString(Buffer.from(v, 'base64'))
  }

  async set(name: string, value: string | undefined): Promise<void> {
    const bag = await this.read()
    if (value === undefined) delete bag[name]
    else bag[name] = this.encrypted ? safeStorage.encryptString(value).toString('base64') : value
    await this.write(bag)
  }
}
