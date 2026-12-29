import { create } from 'zustand'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import type { BridgeConnection, ChatBinding, Health, OutboxItem } from '../api/types'
import type { ServerEvent } from '../api/ws'
import { companyPath, useCompanyStore } from './company'

export type ConnectionInput = Pick<BridgeConnection, 'platform' | 'name' | 'secretNames' | 'inboundMode'> &
  Partial<Pick<BridgeConnection, 'enabled' | 'domain' | 'remoteControl'>>
export type BindingPatch = Partial<
  Pick<ChatBinding, 'forward' | 'approval' | 'idle' | 'autoStartPerDay' | 'aliases' | 'ownerUserIds' | 'chatName'>
>
type BindCode = { code: string; expiresAt: string; connectionId?: string }
type Inbound = { bindingId: string; messageId: string; state: 'joined' | 'queued' | 'started' | 'owner'; name: string }
export type RoomBridge = {
  binding: ChatBinding | null
  connection: BridgeConnection | null
  outbox: OutboxItem[]
  code?: BindCode
  inbound?: Inbound
  loading: boolean
  error: string
}
export const emptyRoomBridge: RoomBridge = { binding: null, connection: null, outbox: [], loading: false, error: '' }
type BridgeState = {
  connections: BridgeConnection[]
  devFake: boolean
  loading: boolean
  error: string
  rooms: Record<string, RoomBridge>
  reset(): void
  load(): Promise<void>
  loadRoom(roomId: string): Promise<void>
  applyEvents(events: ServerEvent[]): void
  create(input: ConnectionInput): Promise<void>
  update(id: string, input: Partial<Omit<ConnectionInput, 'platform'>>): Promise<void>
  remove(id: string): Promise<void>
  connect(id: string): Promise<void>
  disconnect(id: string): Promise<void>
  controlCode(id: string): Promise<{ code: string; expiresAt: string }>
  unbindControlChat(id: string): Promise<void>
  bindCode(roomId: string, connectionId: string): Promise<void>
  updateBinding(roomId: string, patch: BindingPatch): Promise<void>
  restore(roomId: string): Promise<void>
  unbind(roomId: string): Promise<void>
  outboxAction(item: OutboxItem, action: 'approve' | 'discard' | 'retry', text?: string): Promise<void>
}
const roomPath = (id: string) => `${companyPath()}/rooms/${encodeURIComponent(id)}/bridge`
const connectionPath = (id: string) => `${companyPath()}/bridge/connections/${encodeURIComponent(id)}`

export const useBridgeStore = create<BridgeState>((set, get) => {
  let generation = 0
  let revision = 0
  const changes = new Map<string, number>()
  const requests = new Map<string, object>()
  const healthById = new Map<string, Health>()
  const touch = (key: string) => changes.set(key, ++revision)
  const changed = (key: string, since: number) => (changes.get(key) ?? 0) > since
  const room = (id: string) => get().rooms[id] ?? emptyRoomBridge
  const updateRoom = (id: string, patch: Partial<RoomBridge>) => set((s) => ({ rooms: { ...s.rooms, [id]: { ...room(id), ...patch } } }))
  function health(id: string, value: Health) {
    healthById.set(id, value)
    touch(`h:${id}`)
    set((s) => {
      const known = s.connections.find((c) => c.id === id)
      return {
        connections: s.connections.map((c) => (c.id === id ? { ...c, health: value } : c)),
        // 房间的连接还没对上（例如别处刚绑定）时，用列表里的连接补上
        rooms: Object.fromEntries(
          Object.entries(s.rooms).map(([key, r]) => [
            key,
            r.connection?.id === id
              ? { ...r, connection: { ...r.connection, health: value } }
              : !r.connection && r.binding?.connectionId === id && known
                ? { ...r, connection: { ...known, health: value } }
                : r,
          ]),
        ),
      }
    })
  }
  function connection(value: BridgeConnection) {
    touch(`c:${value.id}`)
    const next = { ...value, health: healthById.get(value.id) ?? value.health ?? { state: 'stopped' as const, since: value.updatedAt } }
    // 原地替换，保持服务端的创建顺序（不把改过的连接挪到最后，也不改变默认选中的连接）
    set((s) => ({
      connections: s.connections.some((c) => c.id === value.id)
        ? s.connections.map((c) => (c.id === value.id ? next : c))
        : [...s.connections, next],
      rooms: Object.fromEntries(
        Object.entries(s.rooms).map(([key, r]) => [key, r.binding?.connectionId === next.id ? { ...r, connection: next } : r]),
      ),
    }))
  }
  function removed(id: string) {
    touch(`c:${id}`)
    healthById.delete(id)
    set((s) => ({ connections: s.connections.filter((c) => c.id !== id) }))
    for (const [key, r] of Object.entries(get().rooms)) if (r.binding?.connectionId === id) binding(key, null)
  }
  function binding(id: string, value: ChatBinding | null, opts: { fromSnapshot?: boolean } = {}) {
    const previous = room(id).binding
    // 加载快照遇到「没绑定 → 没绑定」不算变化：别清掉还在有效期内的绑定码，也别让进行中的生成绑定码请求被当成过期。
    // 事件照常记录（它可能比进行中的快照更新）
    if (opts.fromSnapshot && !value && !previous) return
    touch(`b:${id}`)
    const found = value ? get().connections.find((c) => c.id === value.connectionId) : undefined
    const keep = value && room(id).connection?.id === value.connectionId ? room(id).connection : null
    if (value && !found && !keep) void get().load()
    updateRoom(id, { binding: value, connection: value ? (found ?? keep) : null, code: value ? undefined : room(id).code })
    // 解绑只广播 binding；后端同时作废此绑定的待发项。
    if (!value && previous)
      for (const item of room(id).outbox) {
        if (item.bindingId === previous.id && ['pending_approval', 'queued', 'failed'].includes(item.status))
          outbox({ ...item, status: 'discarded', error: '已解绑' })
      }
  }
  function outbox(item: OutboxItem) {
    const previous = room(item.roomId).outbox.find((x) => x.id === item.id)
    if (previous && previous.updatedAt > item.updatedAt) return
    touch(`o:${item.id}`)
    updateRoom(item.roomId, {
      outbox: [...room(item.roomId).outbox.filter((x) => x.id !== item.id), item].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    })
  }
  async function mutate<T>(path: string, method: string, body?: unknown): Promise<T> {
    try {
      return await api<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    } catch (cause) {
      throw new Error(describeError(cause), { cause })
    }
  }
  async function saveConnection(id: string | null, input: unknown) {
    const started = generation,
      before = revision
    const value = await mutate<BridgeConnection>(
      id ? connectionPath(id) : `${companyPath()}/bridge/connections`,
      id ? 'PATCH' : 'POST',
      input,
    )
    if (started !== generation) return
    if (!changed(`h:${value.id}`, before)) health(value.id, value.health)
    if (!changed(`c:${value.id}`, before)) connection(value)
  }
  async function control(id: string, action: string) {
    const started = generation,
      before = revision
    const value = await mutate<{ health: Health }>(`${connectionPath(id)}/${action}`, 'POST')
    if (started === generation && !changed(`h:${id}`, before)) health(id, value.health)
  }
  async function saveBinding(id: string, action: 'patch' | 'restore', patch?: BindingPatch) {
    const started = generation,
      before = revision
    const value = await mutate<{ binding: ChatBinding }>(
      `${roomPath(id)}${action === 'restore' ? '/restore' : ''}`,
      action === 'restore' ? 'POST' : 'PATCH',
      patch,
    )
    if (started === generation && !changed(`b:${id}`, before)) binding(id, value.binding)
  }
  return {
    connections: [],
    devFake: false,
    loading: false,
    error: '',
    rooms: {},
    reset() {
      ++generation
      revision = 0
      changes.clear()
      requests.clear()
      healthById.clear()
      set({ connections: [], devFake: false, loading: false, error: '', rooms: {} })
    },
    async load() {
      const started = generation,
        before = revision,
        request = {}
      requests.set('connections', request)
      set({ loading: true, error: '' })
      try {
        const result = await api<{ connections: BridgeConnection[]; devFake: boolean }>(`${companyPath()}/bridge/connections`)
        if (started !== generation || requests.get('connections') !== request) return
        const current = get().connections
        // 按服务端顺序；请求期间本地改过的连接用本地版本，原位不动
        // 请求期间本地删掉的连接不要被旧快照加回来
        const merged = result.connections.flatMap((c) =>
          changed(`c:${c.id}`, before)
            ? current.filter((x) => x.id === c.id)
            : [{ ...c, health: changed(`h:${c.id}`, before) ? healthById.get(c.id)! : c.health }],
        )
        merged.push(...current.filter((c) => changed(`c:${c.id}`, before) && !result.connections.some((x) => x.id === c.id)))
        for (const c of merged) healthById.set(c.id, c.health)
        set({ connections: merged, devFake: result.devFake, loading: false })
        for (const [id, r] of Object.entries(get().rooms))
          if (r.binding) updateRoom(id, { connection: merged.find((c) => c.id === r.binding!.connectionId) ?? null })
      } catch (cause) {
        if (started === generation && requests.get('connections') === request) set({ loading: false, error: describeError(cause) })
      }
    },
    async loadRoom(id) {
      const started = generation,
        before = revision,
        request = {}
      requests.set(id, request)
      updateRoom(id, { loading: true, error: '' })
      try {
        const result = await api<Pick<RoomBridge, 'binding' | 'connection' | 'outbox'>>(roomPath(id))
        if (started !== generation || requests.get(id) !== request) return
        if (result.connection && !changed(`c:${result.connection.id}`, before)) {
          if (!changed(`h:${result.connection.id}`, before)) healthById.set(result.connection.id, result.connection.health)
          connection(result.connection)
        }
        if (!changed(`b:${id}`, before)) binding(id, result.binding, { fromSnapshot: true })
        for (const item of result.outbox) if (!changed(`o:${item.id}`, before)) outbox(item)
        updateRoom(id, { loading: false, error: '' })
      } catch (cause) {
        if (started === generation && requests.get(id) === request) updateRoom(id, { loading: false, error: describeError(cause) })
      }
    },
    applyEvents(events) {
      for (const e of events) {
        if (e.companyId !== undefined && e.companyId !== useCompanyStore.getState().currentId) continue
        if (e.type === 'bridge:health' && typeof e.connectionId === 'string' && e.health) health(e.connectionId, e.health as Health)
        if (e.type === 'bridge:connection') {
          if (typeof e.removedId === 'string') removed(e.removedId)
          else if (e.connection) connection(e.connection as BridgeConnection)
        }
        if (!e.roomId) continue
        if (e.type === 'bridge:binding') binding(e.roomId, (e.binding as ChatBinding) ?? null)
        if (e.type === 'bridge:outbox' && e.item && (e.item as OutboxItem).roomId === e.roomId) outbox(e.item as OutboxItem)
        if (e.type === 'bridge:inbound')
          updateRoom(e.roomId, { inbound: { bindingId: e.bindingId, messageId: e.messageId, state: e.state, name: e.name } as Inbound })
      }
    },
    create: (input) => saveConnection(null, input),
    update: (id, input) => saveConnection(id, input),
    connect: (id) => control(id, 'connect'),
    disconnect: (id) => control(id, 'disconnect'),
    controlCode: (id) => mutate<{ code: string; expiresAt: string }>(`${connectionPath(id)}/control-code`, 'POST'),
    async unbindControlChat(id) {
      const started = generation,
        before = revision
      const value = await mutate<BridgeConnection>(`${connectionPath(id)}/control-chat`, 'DELETE')
      if (started === generation && !changed(`c:${id}`, before)) connection(value)
    },
    async remove(id) {
      const started = generation
      await mutate(connectionPath(id), 'DELETE')
      if (started === generation) removed(id)
    },
    async bindCode(id, connectionId) {
      const started = generation,
        before = revision
      const code = await mutate<BindCode>(`${roomPath(id)}/bind-code`, 'POST', { connectionId })
      if (started === generation && !changed(`b:${id}`, before)) updateRoom(id, { code: { ...code, connectionId } })
    },
    updateBinding: (id, patch) => saveBinding(id, 'patch', patch),
    restore: (id) => saveBinding(id, 'restore'),
    async unbind(id) {
      const started = generation,
        before = revision
      await mutate(roomPath(id), 'DELETE')
      if (started === generation) {
        if (!changed(`b:${id}`, before)) binding(id, null)
        await get().loadRoom(id)
      }
    },
    async outboxAction(item, action, text) {
      const started = generation,
        before = revision
      const result = await mutate<{ item: OutboxItem }>(
        `${companyPath()}/bridge/outbox/${encodeURIComponent(item.id)}/${action}`,
        'POST',
        action === 'approve' ? { text } : undefined,
      )
      if (started === generation && !changed(`o:${item.id}`, before)) outbox(result.item)
    },
  }
})
