import { useCompanyStore } from '../src/stores/company'
import assert from 'node:assert/strict'
import test from 'node:test'
import type { RoomExtract, RunEvent, Task, TaskDiff } from '../src/api/types'
import { emptyRoomTasks, useTasksStore } from '../src/stores/tasks'

useCompanyStore.setState({ currentId: 'company-a' })

const roomId = 'room-a'
const at = '2026-09-30T08:00:00.000Z'
const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  roomId,
  title: id,
  description: '',
  executor: 'codex',
  policy: 'sandbox',
  status: 'queued',
  inPlace: false,
  runs: [],
  createdAt: at,
  updatedAt: at,
  ...extra,
})
const extract = (sessionId: string, extra: Partial<RoomExtract> = {}): RoomExtract => ({
  roomId,
  turnId: 'turn-a',
  sessionId,
  summary: sessionId,
  decisions: [],
  disagreements: [],
  open_questions: [],
  action_items: [],
  model: 'model',
  extracted_at: at,
  ...extra,
})
const event = (seq: number, text = `事件 ${seq}`): RunEvent => ({ seq, at, type: 'text', text })
const eventMessage = (seq: number, targetRoom = roomId) => ({
  type: 'task:event',
  roomId: targetRoom,
  taskId: 'task-a',
  runId: 'run-a',
  event: event(seq),
})

test('提取结果插到最前且重复结果只留一份，提取失败和下一次开始更新状态', () => {
  useTasksStore.setState({ rooms: {} })
  const store = useTasksStore.getState()
  store.applyEvents([{ type: 'session:extracted', roomId, extract: extract('older') }])
  store.applyEvents([{ type: 'engine:status', roomId, status: 'extracting' }])
  assert.equal(useTasksStore.getState().rooms[roomId].extracting, true)
  store.applyEvents([
    { type: 'session:extracted', roomId, extract: extract('latest') },
    { type: 'session:extracted', roomId, extract: extract('latest', { summary: '修订摘要' }) },
  ])
  const room = useTasksStore.getState().rooms[roomId]
  assert.deepEqual(
    room.sessions.map((session) => session.sessionId),
    ['latest', 'older'],
  )
  assert.equal(room.sessions[0].summary, '修订摘要')
  assert.equal(room.extracting, false)
  store.applyEvents([{ type: 'session:extract_failed', roomId, error: '模型无法连接' }])
  assert.equal(useTasksStore.getState().rooms[roomId].extractError, '模型无法连接')
  store.applyEvents([{ type: 'engine:status', roomId, status: 'extracting' }])
  assert.equal(useTasksStore.getState().rooms[roomId].extractError, '')
  useTasksStore.setState({ rooms: {} })
})

test('任务状态新增或替换且按创建时间排列，旧状态和其他房间不会覆盖当前任务', () => {
  useTasksStore.setState({ rooms: {} })
  const store = useTasksStore.getState()
  const running = task('task-a', { status: 'running', updatedAt: '2026-09-30T08:01:00.000Z' })
  store.applyEvents([
    { type: 'task:status', roomId, task: task('task-a') },
    { type: 'task:status', roomId, task: running },
    { type: 'task:status', roomId, task: task('task-a') },
    { type: 'task:status', roomId: 'room-b', task: task('task-a', { roomId: 'room-b', status: 'failed' }) },
    { type: 'task:status', roomId, task: task('earlier', { createdAt: '2026-09-30T07:59:00.000Z' }) },
  ])
  assert.deepEqual(
    useTasksStore.getState().rooms[roomId].tasks.map((item) => item.id),
    ['earlier', 'task-a'],
  )
  assert.equal(useTasksStore.getState().rooms[roomId].tasks[1].status, 'running')
  assert.equal(useTasksStore.getState().rooms['room-b'].tasks[0].status, 'failed')
  useTasksStore.setState({ rooms: {} })
})

test('运行事件按 seq 去重排序，全量 HTTP 回来时保留并发增量且隔离房间', async (t) => {
  useTasksStore.setState({ rooms: {} })
  t.after(() => useTasksStore.setState({ rooms: {} }))
  let respond!: (response: Response) => void
  let reconnecting = false
  t.mock.method(globalThis, 'fetch', (input: string) => {
    if (!reconnecting)
      return new Promise<Response>((resolve) => {
        respond = resolve
      })
    if (input.endsWith('/sessions')) return Promise.resolve(Response.json({ sessions: [], extracting: false }))
    if (input.endsWith('/tasks')) return Promise.resolve(Response.json({ tasks: [task('task-a', { runs: ['run-a'] })] }))
    return Promise.resolve(Response.json({ run: { id: 'run-a' }, events: [1, 2, 3, 4, 5, 6].map((seq) => event(seq)) }))
  })
  const store = useTasksStore.getState()
  store.applyEvents([eventMessage(3), eventMessage(1), eventMessage(3), eventMessage(9, 'room-b')])
  const pending = store.loadEvents(roomId, 'task-a', 'run-a')
  store.applyEvents([eventMessage(4)])
  respond(Response.json({ run: { id: 'run-a' }, events: [event(2), event(1), event(3)] }))
  await pending
  assert.deepEqual(
    useTasksStore.getState().rooms[roomId].eventsByRun['run-a'].map((item) => item.seq),
    [1, 2, 3, 4],
  )
  assert.deepEqual(
    useTasksStore.getState().rooms['room-b'].eventsByRun['run-a'].map((item) => item.seq),
    [9],
  )
  assert.deepEqual(emptyRoomTasks.eventsByRun, {})
  reconnecting = true
  store.applyEvents([eventMessage(6)])
  await store.loadRoom(roomId)
  assert.deepEqual(
    useTasksStore.getState().rooms[roomId].eventsByRun['run-a'].map((item) => item.seq),
    [1, 2, 3, 4, 5, 6],
  )
})

test('房间 HTTP 快照保留请求期间的 WS 数据和提取状态，较早请求不能覆盖较新请求', async (t) => {
  useTasksStore.setState({ rooms: {} })
  t.after(() => useTasksStore.setState({ rooms: {} }))
  const responses: ((response: Response) => void)[] = []
  t.mock.method(globalThis, 'fetch', () => new Promise<Response>((resolve) => responses.push(resolve)))
  const store = useTasksStore.getState()
  store.applyEvents([{ type: 'session:extracted', roomId, extract: extract('history', { summary: '旧摘要' }) }])
  const pending = store.loadRoom(roomId)
  store.applyEvents([
    { type: 'task:status', roomId, task: task('live', { status: 'running' }) },
    { type: 'engine:status', roomId, status: 'extracting' },
    { type: 'session:extracted', roomId, extract: extract('latest', { extracted_at: '2026-09-30T08:01:00.000Z' }) },
  ])
  responses[0](
    Response.json({
      sessions: [extract('history', { summary: '重提取后的摘要', extracted_at: '2026-09-30T08:00:30.000Z' })],
      extracting: true,
    }),
  )
  responses[1](Response.json({ tasks: [task('live'), task('history')] }))
  await pending
  let room = useTasksStore.getState().rooms[roomId]
  assert.deepEqual(
    room.sessions.map((session) => session.sessionId),
    ['latest', 'history'],
  )
  assert.equal(room.sessions.find((session) => session.sessionId === 'history')?.summary, '重提取后的摘要')
  assert.equal(room.tasks.find((item) => item.id === 'live')?.status, 'running')
  assert.ok(room.tasks.some((item) => item.id === 'history'))
  assert.equal(room.extracting, false)
  assert.equal(room.loading, false)
  const older = store.loadRoom(roomId)
  const newer = store.loadRoom(roomId)
  responses[4](Response.json({ sessions: [extract('newest')], extracting: true }))
  responses[5](Response.json({ tasks: [task('newest')] }))
  await newer
  responses[2](Response.json({ sessions: [extract('stale')], extracting: false }))
  responses[3](Response.json({ tasks: [task('stale')] }))
  await older
  room = useTasksStore.getState().rooms[roomId]
  assert.ok(room.sessions.some((session) => session.sessionId === 'newest'))
  assert.ok(!room.sessions.some((session) => session.sessionId === 'stale'))
  assert.ok(!room.tasks.some((item) => item.id === 'stale'))
  assert.equal(room.extracting, true)
})

test('入队与重试的 HTTP 旧状态不回退 WS，提取先完成再返回 202 时不会继续转圈', async (t) => {
  useTasksStore.setState({ rooms: {} })
  t.after(() => useTasksStore.setState({ rooms: {} }))
  const responses: ((response: Response) => void)[] = []
  const bodies: (BodyInit | null | undefined)[] = []
  t.mock.method(globalThis, 'fetch', (_input: string, init?: RequestInit) => {
    bodies.push(init?.body)
    return new Promise<Response>((resolve) => responses.push(resolve))
  })
  const store = useTasksStore.getState()
  const queued = task('task-a')
  const pendingEnqueue = store.enqueue(roomId, [{ title: '任务', executor: 'codex' }])
  store.applyEvents([{ type: 'task:status', roomId, task: { ...queued, status: 'running' } }])
  responses[0](Response.json({ tasks: [queued] }))
  await pendingEnqueue
  assert.equal(useTasksStore.getState().rooms[roomId].tasks[0].status, 'running')
  const failed = { ...queued, status: 'failed' as const }
  store.upsertTask(failed)
  const pendingRetry = store.taskAction(failed, 'retry')
  store.applyEvents([{ type: 'task:status', roomId, task: { ...queued, status: 'running' } }])
  responses[1](Response.json(queued))
  await pendingRetry
  assert.equal(useTasksStore.getState().rooms[roomId].tasks[0].status, 'running')
  const pendingExtract = store.requestExtract(roomId, 'historical-turn')
  assert.deepEqual(JSON.parse(bodies[2] as string), { turnId: 'historical-turn' })
  assert.equal(useTasksStore.getState().rooms[roomId].extracting, true)
  store.applyEvents([{ type: 'session:extracted', roomId, extract: extract('finished') }])
  responses[2](Response.json({ ok: true }, { status: 202 }))
  await pendingExtract
  assert.equal(useTasksStore.getState().rooms[roomId].extracting, false)
})

test('审阅差异按任务缓存，状态更新只使对应任务的缓存失效并在重开时刷新', async (t) => {
  useTasksStore.setState({ rooms: {}, reviewDiff: {} })
  t.after(() => useTasksStore.setState({ rooms: {}, reviewDiff: {} }))
  const first: TaskDiff = {
    files: [{ status: 'M', path: 'first.txt' }],
    patch: '+第一版',
    stat: { files: 1, insertions: 1, deletions: 0 },
    truncated: false,
  }
  const refreshed = { ...first, patch: '+第二版' }
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', (path: string) => {
    paths.push(path)
    return Promise.resolve(Response.json(paths.length <= 2 ? first : refreshed))
  })
  const store = useTasksStore.getState()
  const review = task('review-a', { status: 'needs_review' })
  const other = task('review-b', { status: 'needs_review' })
  store.upsertTask(review)
  store.upsertTask(other)
  await store.loadReviewDiff(review)
  await store.loadReviewDiff(review)
  assert.deepEqual(paths, ['/api/companies/company-a/tasks/review-a/diff'])
  await store.loadReviewDiff(other)
  store.applyEvents([{ type: 'task:status', roomId, task: { ...review, status: 'running', updatedAt: '2026-09-30T08:01:00.000Z' } }])
  assert.equal(useTasksStore.getState().reviewDiff[review.id], undefined)
  assert.deepEqual(useTasksStore.getState().reviewDiff[other.id], first)
  const ready = { ...review, updatedAt: '2026-09-30T08:02:00.000Z' }
  store.applyEvents([{ type: 'task:status', roomId, task: ready }])
  await store.loadReviewDiff(ready)
  assert.equal(paths.length, 3)
  assert.deepEqual(useTasksStore.getState().reviewDiff[review.id], refreshed)
})

test('审阅差异请求未完成时任务开始续跑，迟到的旧差异不能回填缓存', async (t) => {
  useTasksStore.setState({ rooms: {}, reviewDiff: {} })
  t.after(() => useTasksStore.setState({ rooms: {}, reviewDiff: {} }))
  const responses: ((response: Response) => void)[] = []
  t.mock.method(globalThis, 'fetch', () => new Promise<Response>((resolve) => responses.push(resolve)))
  const store = useTasksStore.getState()
  const review = task('review-race', { status: 'needs_review' })
  store.upsertTask(review)
  const pending = store.loadReviewDiff(review)
  store.applyEvents([{ type: 'task:status', roomId, task: { ...review, status: 'running', updatedAt: '2026-09-30T08:01:00.000Z' } }])
  responses[0](Response.json({ files: [], patch: '+旧差异', stat: { files: 0, insertions: 1, deletions: 0 }, truncated: false }))
  await pending
  assert.equal(useTasksStore.getState().reviewDiff[review.id], undefined)
  const ready = { ...review, updatedAt: '2026-09-30T08:02:00.000Z' }
  store.applyEvents([{ type: 'task:status', roomId, task: ready }])
  const next = store.loadReviewDiff(ready)
  responses[1](Response.json({ files: [], patch: '+新差异', stat: { files: 0, insertions: 1, deletions: 0 }, truncated: false }))
  await next
  assert.equal(useTasksStore.getState().reviewDiff[review.id]?.patch, '+新差异')
})

test('审阅操作的 HTTP 响应不会覆盖同毫秒已抵达的 WS 任务详情', async (t) => {
  useTasksStore.setState({ rooms: {}, reviewDiff: {} })
  t.after(() => useTasksStore.setState({ rooms: {}, reviewDiff: {} }))
  const responses: ((response: Response) => void)[] = []
  const requests: { path: string; method?: string }[] = []
  t.mock.method(globalThis, 'fetch', (path: string, init?: RequestInit) => {
    requests.push({ path, method: init?.method })
    return new Promise<Response>((resolve) => responses.push(resolve))
  })
  const store = useTasksStore.getState()
  for (const action of ['merge', 'discard'] as const) {
    const review = task(`review-${action}`, { status: 'needs_review' })
    store.upsertTask(review)
    const pending = store.reviewAction(review, action)
    const completed: Task = { ...review, status: action === 'merge' ? 'merged' : 'discarded', updatedAt: '2026-09-30T08:01:00.000Z' }
    const live = {
      ...completed,
      title: 'WS 中更新的任务详情',
      ...(action === 'merge' ? { mergeSha: 'live-sha' } : { discardTag: 'retained-task' }),
    }
    store.applyEvents([{ type: 'task:status', roomId, task: live }])
    const response = { task: completed, ...(action === 'merge' ? { sha: 'live-sha' } : { note: '已保留标签' }) }
    responses.at(-1)!(Response.json(response))
    assert.deepEqual(await pending, response)
    assert.deepEqual(
      useTasksStore.getState().rooms[roomId].tasks.find((item) => item.id === review.id),
      live,
    )
  }
  assert.deepEqual(requests, [
    { path: '/api/companies/company-a/tasks/review-merge/merge', method: 'POST' },
    { path: '/api/companies/company-a/tasks/review-discard/discard', method: 'POST' },
  ])
})

test('answer 提交回答并合并返回的任务', async () => {
  const originalFetch = globalThis.fetch
  const store = useTasksStore.getState()
  store.reset()
  useCompanyStore.setState({ currentId: 'company-a' })
  const waiting = task('task/a', { status: 'needs_input' })
  const queued = { ...waiting, status: 'queued' as const }
  store.upsertTask(waiting)
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/companies/company-a/tasks/task%2Fa/answer')
    assert.equal(init?.method, 'POST')
    assert.deepEqual(JSON.parse(String(init?.body)), { answer: '使用测试环境' })
    return Response.json(queued)
  }
  try {
    assert.deepEqual(await store.answer(waiting, '使用测试环境'), queued)
    assert.deepEqual(useTasksStore.getState().rooms[roomId].tasks, [queued])
  } finally {
    globalThis.fetch = originalFetch
    store.reset()
  }
})

test('answer 不覆盖请求期间到达的同时间戳 WS 状态', async () => {
  const originalFetch = globalThis.fetch
  const store = useTasksStore.getState()
  store.reset()
  const waiting = task('answer-ws', { status: 'needs_input' })
  store.upsertTask(waiting)
  globalThis.fetch = async () => {
    store.applyEvents([{ type: 'task:status', roomId, task: { ...waiting, status: 'running' } }])
    return Response.json({ ...waiting, status: 'queued' })
  }
  try {
    await store.answer(waiting, '继续')
    assert.equal(useTasksStore.getState().rooms[roomId].tasks[0].status, 'running')
  } finally {
    globalThis.fetch = originalFetch
    store.reset()
  }
})

test('answer 失败保留等待状态，切公司后不回填旧响应', async () => {
  const originalFetch = globalThis.fetch
  const store = useTasksStore.getState()
  store.reset()
  const waiting = task('answer-reset', { status: 'needs_input' })
  store.upsertTask(waiting)
  globalThis.fetch = async () => Response.json({ code: 'answer_failed' }, { status: 409 })
  try {
    await assert.rejects(store.answer(waiting, '继续'))
    assert.equal(useTasksStore.getState().rooms[roomId].tasks[0].status, 'needs_input')
    globalThis.fetch = async () => {
      useCompanyStore.getState().select('company-b')
      return Response.json({ ...waiting, status: 'queued' })
    }
    await store.answer(waiting, '继续')
    assert.deepEqual(useTasksStore.getState().rooms, {})
  } finally {
    globalThis.fetch = originalFetch
    store.reset()
    useCompanyStore.setState({ currentId: 'company-a' })
  }
})
