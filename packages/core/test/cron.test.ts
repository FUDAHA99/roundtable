import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeCron, isValidCron, localParts, nextCronRun, parseCron } from '../src/workflow/cron.js'

test('parseCron：* 、范围、步长、列表、周 7=0；非法表达式报中文错', () => {
  const s = parseCron('0 9 * * 1')
  assert.deepEqual([...s.minute], [0])
  assert.deepEqual([...s.hour], [9])
  assert.equal(s.domStar, true)
  assert.deepEqual([...s.dow], [1])
  const t = parseCron('*/15 8-10 1,15 * 5-7')
  assert.deepEqual([...t.minute], [0, 15, 30, 45])
  assert.deepEqual([...t.hour], [8, 9, 10])
  assert.deepEqual([...t.dom], [1, 15])
  assert.deepEqual([...t.dow].sort(), [0, 5, 6, 7])
  assert.throws(() => parseCron('0 9 * *'), /5 段/)
  assert.throws(() => parseCron('60 9 * * *'), /超出范围/)
  assert.throws(() => parseCron('a 9 * * *'), /不合法/)
  assert.equal(isValidCron('0 9 * * 1'), true)
  assert.equal(isValidCron('x'), false)
})

test('nextCronRun：按时区算下一次；周一 9 点；跨月；小时不匹配时能快速跳过', () => {
  // 2026-09-30 是周三；上海时间
  const from = new Date('2026-09-30T04:00:00Z') // 上海 12:00 周三
  const monday = nextCronRun('0 9 * * 1', from, 'Asia/Shanghai')!
  assert.equal(monday.toISOString(), '2026-10-05T01:00:00.000Z', '下周一 09:00 上海 = 01:00Z')
  const daily = nextCronRun('30 18 * * *', from, 'Asia/Shanghai')!
  assert.equal(daily.toISOString(), '2026-09-30T10:30:00.000Z')
  const firstOfMonth = nextCronRun('0 0 1 * *', from, 'Asia/Shanghai')!
  assert.equal(firstOfMonth.toISOString(), '2026-09-30T16:00:00.000Z', '10 月 1 日 00:00 上海')
  const utc = nextCronRun('0 9 * * 1', from, 'UTC')!
  assert.equal(utc.toISOString(), '2026-10-05T09:00:00.000Z')
  // from 恰好在触发分钟：不含 from 本身
  const at = new Date('2026-10-05T01:00:00Z')
  assert.equal(nextCronRun('0 9 * * 1', at, 'Asia/Shanghai')!.toISOString(), '2026-10-12T01:00:00.000Z')
  assert.deepEqual(localParts(new Date('2026-09-30T16:30:00Z'), 'Asia/Shanghai'), { minute: 30, hour: 0, dom: 1, month: 10, dow: 4 })
  assert.throws(() => nextCronRun('0 9 * * 1', from, 'Not/AZone'))
})

test('describeCron：常见形状讲成人话', () => {
  assert.equal(describeCron('0 9 * * 1'), '每周一 09:00')
  assert.equal(describeCron('30 18 * * *'), '每天 18:30')
  assert.equal(describeCron('0 10 1 * *'), '每月 1 日 10:00')
  assert.equal(describeCron('*/5 * * * *'), '*/5 * * * *')
})
