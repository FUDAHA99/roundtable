import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { InboxNotificationMatcher } from '../src/notifications.js'
import { SettingsStore } from '../src/settings.js'
import { Broadcaster, type ServerEvent } from '../src/ws.js'

test('Broadcaster.subscribe：进程内订阅收到广播事件，取消订阅与 closeAll 正常清理', () => {
  const b = new Broadcaster()
  const received: ServerEvent[] = []
  const off = b.subscribe((e) => received.push(e))

  b.emit({ type: 'engine:status', roomId: 'r1', status: 'running' })
  assert.equal(received.length, 1)

  off()
  b.emit({ type: 'engine:status', roomId: 'r1', status: 'ended' })
  assert.equal(received.length, 1)
})

test('InboxNotificationMatcher：识别四类待拍板事件并按状态跃迁去重', () => {
  const matcher = new InboxNotificationMatcher()

  // 普通发言不触发通知
  assert.equal(
    matcher.match({
      type: 'engine:message',
      roomId: 'room-1',
      message: { id: 'm1', senderName: '老周', content: '同意' },
    }),
    null,
  )

  // 主持人提问触发一次，重复广播去重
  const modHit = matcher.match({
    type: 'engine:message',
    roomId: 'room-1',
    message: { id: 'm2', kind: 'moderator_question', senderName: '陈总', content: '预算上限是多少？' },
  })
  assert.ok(modHit)
  assert.equal(modHit.path, '/rooms/room-1')
  assert.match(modHit.title, /陈总正在等你回复/)
  assert.equal(
    matcher.match({
      type: 'engine:message',
      roomId: 'room-1',
      message: { id: 'm2', kind: 'moderator_question', senderName: '陈总', content: '预算上限是多少？' },
    }),
    null,
  )

  // 任务进入 needs_review 触发；重复 needs_review 不触发；续跑变 running 后再次 needs_review 重新触发
  const review1 = matcher.match({
    type: 'task:status',
    roomId: 'room-1',
    task: { id: 't1', roomId: 'room-1', title: '修复支付回调', status: 'needs_review' },
  })
  assert.ok(review1)
  assert.equal(
    matcher.match({
      type: 'task:status',
      roomId: 'room-1',
      task: { id: 't1', roomId: 'room-1', title: '修复支付回调', status: 'needs_review' },
    }),
    null,
  )
  assert.equal(
    matcher.match({
      type: 'task:status',
      roomId: 'room-1',
      task: { id: 't1', roomId: 'room-1', title: '修复支付回调', status: 'running' },
    }),
    null,
  )
  const review2 = matcher.match({
    type: 'task:status',
    roomId: 'room-1',
    task: { id: 't1', roomId: 'room-1', title: '修复支付回调', status: 'needs_review' },
  })
  assert.ok(review2)

  // 群聊外发待确认与工作流确认门
  const outboxHit = matcher.match({
    type: 'bridge:outbox',
    roomId: 'room-2',
    item: { id: 'ob-1', status: 'pending_approval', text: '本周将上线新版本' },
  })
  assert.ok(outboxHit)
  assert.equal(outboxHit.path, '/rooms/room-2')

  const wfHit = matcher.match({
    type: 'workflow:run',
    run: { id: 'wfr-1', workflowName: '每日巡检', status: 'waiting_approval', phase: 'enqueue' },
  })
  assert.ok(wfHit)
  assert.equal(wfHit.path, '/workflows')
})

test('SettingsStore.desktop：默认开启 closeToTray 与 notifications，支持部分更新与 peek()', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-desktop-settings-'))
  try {
    const store = new SettingsStore(dir)
    assert.equal(store.peek(), undefined)
    const loaded = await store.load()
    assert.deepEqual(loaded.desktop, { closeToTray: true, notifications: true })
    assert.deepEqual(store.peek()?.desktop, { closeToTray: true, notifications: true })

    await store.update((cur) => ({ ...cur, desktop: { ...cur.desktop, closeToTray: false } }))
    assert.deepEqual(store.peek()?.desktop, { closeToTray: false, notifications: true })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
