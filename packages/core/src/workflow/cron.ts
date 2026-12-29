// 极简 cron（5 段：分 时 日 月 周），支持 *、a-b、*/n、a-b/n、逗号列表，周 0–7（0 和 7 都是周日）。
// 时区用 Intl 换算：给定时区里"下一个匹配的分钟"。错过的不补：调度器只在应用运行时比对 nextRunAt。
export type CronSpec = {
  minute: Set<number>
  hour: Set<number>
  dom: Set<number>
  month: Set<number>
  dow: Set<number>
  domStar: boolean
  dowStar: boolean
}

function parseField(field: string, min: number, max: number, name: string): { set: Set<number>; star: boolean } {
  const set = new Set<number>()
  let star = false
  for (const part of field.split(',')) {
    const m = part.trim().match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/)
    if (!m) throw new Error(`cron 的${name}字段不合法：${part}`)
    const step = m[2] ? Number(m[2]) : 1
    if (step < 1) throw new Error(`cron 的${name}字段步长不合法：${part}`)
    let lo = min
    let hi = max
    if (m[1] === '*') {
      if (!m[2]) star = true
    } else {
      const [a, b] = m[1]!.split('-').map(Number) as [number, number | undefined]
      lo = a
      hi = b ?? (m[2] ? max : a)
    }
    if (lo < min || hi > max || lo > hi) throw new Error(`cron 的${name}字段超出范围：${part}`)
    for (let v = lo; v <= hi; v += step) set.add(v)
  }
  return { set, star }
}

export function parseCron(expr: string): CronSpec {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) throw new Error('cron 表达式必须是 5 段：分 时 日 月 周')
  const minute = parseField(fields[0]!, 0, 59, '分钟')
  const hour = parseField(fields[1]!, 0, 23, '小时')
  const dom = parseField(fields[2]!, 1, 31, '日')
  const month = parseField(fields[3]!, 1, 12, '月')
  const dow = parseField(fields[4]!, 0, 7, '周')
  if (dow.set.has(7)) dow.set.add(0)
  return { minute: minute.set, hour: hour.set, dom: dom.set, month: month.set, dow: dow.set, domStar: dom.star, dowStar: dow.star }
}

export function isValidCron(expr: string): boolean {
  try {
    parseCron(expr)
    return true
  } catch {
    return false
  }
}

type LocalParts = { minute: number; hour: number; dom: number; month: number; dow: number }

const formatters = new Map<string, Intl.DateTimeFormat>()
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      weekday: 'short',
    })
    formatters.set(timeZone, f)
  }
  return f
}

const DOW: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

export function localParts(at: Date, timeZone: string): LocalParts {
  const parts = formatter(timeZone).formatToParts(at)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return {
    minute: Number(get('minute')),
    hour: Number(get('hour')),
    dom: Number(get('day')),
    month: Number(get('month')),
    dow: DOW[get('weekday')] ?? 0,
  }
}

function matches(spec: CronSpec, p: LocalParts): boolean {
  if (!spec.minute.has(p.minute) || !spec.hour.has(p.hour) || !spec.month.has(p.month)) return false
  // 标准 cron：日与周都非 * 时二者任一命中即可
  const domOk = spec.dom.has(p.dom)
  const dowOk = spec.dow.has(p.dow)
  if (spec.domStar && spec.dowStar) return true
  if (spec.domStar) return dowOk
  if (spec.dowStar) return domOk
  return domOk || dowOk
}

/** from 之后（不含 from 所在分钟）的下一个匹配时刻；一年内找不到返回 undefined */
export function nextCronRun(expr: string, from: Date, timeZone = 'Asia/Shanghai'): Date | undefined {
  const spec = parseCron(expr)
  formatter(timeZone) // 时区不合法会在这里抛错
  const start = Math.floor(from.getTime() / 60_000) * 60_000 + 60_000
  const limit = start + 366 * 24 * 60 * 60_000
  for (let t = start; t <= limit; t += 60_000) {
    const p = localParts(new Date(t), timeZone)
    // 小时不匹配就整小时跳过，月不匹配就跳一天；避免逐分钟扫一年
    if (!spec.month.has(p.month)) {
      t += 24 * 60 * 60_000 - 60_000
      continue
    }
    if (!spec.hour.has(p.hour)) {
      t += (59 - p.minute) * 60_000
      continue
    }
    if (matches(spec, p)) return new Date(t)
  }
  return undefined
}

/** 界面用：把 cron 讲成人话（只覆盖常见形状） */
export function describeCron(expr: string): string {
  try {
    const [m, h, dom, mon, dow] = expr.trim().split(/\s+/)
    const time = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    const names = ['日', '一', '二', '三', '四', '五', '六', '日']
    if (dom === '*' && mon === '*' && dow === '*' && /^\d+$/.test(m!) && /^\d+$/.test(h!)) return `每天 ${time}`
    if (dom === '*' && mon === '*' && /^\d+$/.test(dow!) && /^\d+$/.test(m!) && /^\d+$/.test(h!)) return `每周${names[Number(dow)]} ${time}`
    if (mon === '*' && dow === '*' && /^\d+$/.test(dom!) && /^\d+$/.test(m!) && /^\d+$/.test(h!)) return `每月 ${dom} 日 ${time}`
    return expr
  } catch {
    return expr
  }
}
