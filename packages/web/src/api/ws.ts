export type ServerEvent = { type: string; roomId?: string; companyId?: string; [key: string]: unknown }
export type WsStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed'

export function connectWs() {
  const rooms = new Set<string>()
  const batchHandlers = new Set<(events: ServerEvent[]) => void>()
  const statusListeners = new Set<() => void>()
  let status: WsStatus = 'connecting'
  let socket: WebSocket | null = null
  let stopped = false
  let retryDelay = 1_000
  let reconnectTimer: number | undefined
  let heartbeatTimer: number | undefined
  let awaitingPong = false

  const updateStatus = (next: WsStatus) => {
    if (status === next) return
    status = next
    statusListeners.forEach((listener) => listener())
  }

  const send = (message: { type: string; roomId?: string }) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
  }

  const reconnect = () => {
    if (stopped || reconnectTimer !== undefined) return
    updateStatus('reconnecting')
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = undefined
      open()
    }, retryDelay)
    retryDelay = Math.min(retryDelay * 2, 30_000)
  }

  const open = () => {
    if (stopped) return
    const url = new URL('/ws', window.location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const current = new WebSocket(url)
    socket = current

    current.onopen = () => {
      if (stopped) return
      retryDelay = 1_000
      awaitingPong = false
      rooms.forEach((roomId) => send({ type: 'subscribe', roomId }))
      updateStatus('connected')
      heartbeatTimer = window.setInterval(() => {
        if (awaitingPong) {
          current.close()
          return
        }
        awaitingPong = true
        send({ type: 'ping' })
      }, 25_000)
    }

    current.onmessage = (event: MessageEvent<string>) => {
      let message: { type?: string; events?: unknown }
      try {
        message = JSON.parse(event.data) as typeof message
      } catch {
        return
      }
      if (message?.type === 'pong') awaitingPong = false
      if (message?.type === 'batch' && Array.isArray(message.events)) {
        batchHandlers.forEach((handler) => handler(message.events as ServerEvent[]))
      }
    }

    current.onclose = () => {
      window.clearInterval(heartbeatTimer)
      heartbeatTimer = undefined
      if (socket === current) socket = null
      reconnect()
    }
    current.onerror = () => current.close()
  }

  open()

  return {
    subscribe(roomId: string) {
      if (stopped || rooms.has(roomId)) return
      rooms.add(roomId)
      send({ type: 'subscribe', roomId })
    },
    unsubscribe(roomId: string) {
      if (!rooms.delete(roomId)) return
      send({ type: 'unsubscribe', roomId })
    },
    onBatch(handler: (events: ServerEvent[]) => void) {
      batchHandlers.add(handler)
      return () => {
        batchHandlers.delete(handler)
      }
    },
    status$: {
      getSnapshot: () => status,
      subscribe(listener: () => void) {
        statusListeners.add(listener)
        return () => {
          statusListeners.delete(listener)
        }
      },
    },
    close() {
      stopped = true
      window.clearTimeout(reconnectTimer)
      window.clearInterval(heartbeatTimer)
      socket?.close()
      socket = null
      rooms.clear()
      batchHandlers.clear()
      updateStatus('closed')
      statusListeners.clear()
    },
  }
}
