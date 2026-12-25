// 在线检查更新：读取发行信息（GitHub Releases 的 latest 接口，或自建的简单版本清单 JSON），与当前版本比较。
// 查询失败一律降级为「暂时无法检查」，从不影响正常使用；结果缓存一段时间，避免频繁请求。
// 数据源可用环境变量 ROUNDTABLE_UPDATE_URL 覆盖，设为 off 则关闭。

export const DEFAULT_UPDATE_URL = 'https://api.github.com/repos/FUDAHA99/roundtable/releases/latest'
export const RELEASES_PAGE = 'https://github.com/FUDAHA99/roundtable/releases'

export type UpdateInfo = {
  current: string
  latest?: string
  hasUpdate: boolean
  url?: string
  notes?: string
  publishedAt?: string
  checkedAt: string
  /** 关闭了检查（ROUNDTABLE_UPDATE_URL=off） */
  disabled?: boolean
  error?: string
}

/** 只认 x.y.z（可带 v 前缀和 -后缀）；不是这种格式返回 undefined */
export function parseVersion(v: string | undefined): [number, number, number] | undefined {
  const m = v?.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined
}

/** a > b 返回正数，相等 0，a < b 负数；任一方不是合法版本返回 0 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i]! - pb[i]!
  }
  return 0
}

type ReleaseLike = {
  tag_name?: string
  version?: string
  html_url?: string
  url?: string
  body?: string
  notes?: string
  published_at?: string
  publishedAt?: string
}

export type UpdateCheckerOptions = {
  current: string
  url?: string
  fetchImpl?: typeof fetch
  ttlMs?: number
  timeoutMs?: number
  now?: () => number
}

export class UpdateChecker {
  private cache: { at: number; info: UpdateInfo } | undefined
  private inflight: Promise<UpdateInfo> | undefined
  private readonly url: string
  private readonly ttlMs: number
  private readonly timeoutMs: number
  private readonly now: () => number

  constructor(private readonly opts: UpdateCheckerOptions) {
    this.url = (opts.url ?? process.env.ROUNDTABLE_UPDATE_URL ?? DEFAULT_UPDATE_URL).trim()
    this.ttlMs = opts.ttlMs ?? 6 * 60 * 60_000
    this.timeoutMs = opts.timeoutMs ?? 8000
    this.now = opts.now ?? Date.now
  }

  async check(force = false): Promise<UpdateInfo> {
    if (!force && this.cache && this.now() - this.cache.at < this.ttlMs) return this.cache.info
    if (this.inflight) return this.inflight
    this.inflight = this.fetchInfo().finally(() => {
      this.inflight = undefined
    })
    const info = await this.inflight
    // 失败的结果只短暂缓存，网络恢复后能尽快查到
    this.cache = { at: info.error ? this.now() - this.ttlMs + 5 * 60_000 : this.now(), info }
    return info
  }

  private async fetchInfo(): Promise<UpdateInfo> {
    const current = this.opts.current
    const checkedAt = new Date(this.now()).toISOString()
    if (!this.url || this.url.toLowerCase() === 'off') {
      return { current, hasUpdate: false, checkedAt, disabled: true }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const res = await (this.opts.fetchImpl ?? fetch)(this.url, {
        headers: { accept: 'application/vnd.github+json, application/json', 'user-agent': `roundtable/${current}` },
        signal: controller.signal,
      })
      if (!res.ok) {
        const reason = res.status === 404 ? '发行信息不可访问（仓库可能是私有的）' : `服务返回 ${res.status}`
        return { current, hasUpdate: false, checkedAt, error: `暂时无法检查更新：${reason}` }
      }
      const data = (await res.json()) as ReleaseLike
      const latest = (data.tag_name ?? data.version ?? '').trim()
      if (!parseVersion(latest)) {
        return { current, hasUpdate: false, checkedAt, error: '暂时无法检查更新：发行信息里没有可识别的版本号' }
      }
      return {
        current,
        latest: latest.replace(/^v/, ''),
        hasUpdate: compareVersions(latest, current) > 0,
        url: data.html_url ?? data.url ?? RELEASES_PAGE,
        notes: (data.body ?? data.notes ?? '').slice(0, 4000) || undefined,
        publishedAt: data.published_at ?? data.publishedAt,
        checkedAt,
      }
    } catch (e) {
      const aborted = (e as Error).name === 'AbortError'
      return { current, hasUpdate: false, checkedAt, error: aborted ? '暂时无法检查更新：连接超时' : '暂时无法检查更新：网络不可用' }
    } finally {
      clearTimeout(timer)
    }
  }
}
