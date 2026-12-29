#!/usr/bin/env node
// 命令行入口：roundtable-server --mode server --port 8787 --data-dir /data [--web-dist <dir>] [--host 0.0.0.0]
// 服务器模式下用 DATA_KEY 环境变量加密 API 密钥；没有 DATA_KEY 时明文存储并打印警告。
import { parseArgs } from 'node:util'
import { join } from 'node:path'
import { AesGcmSecretStore, PlainFileSecretStore, startServer } from '../src/index.js'

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'server' },
    port: { type: 'string' },
    host: { type: 'string' },
    'data-dir': { type: 'string', default: process.env.ROUNDTABLE_DATA_DIR ?? './data' },
    'web-dist': { type: 'string', default: process.env.ROUNDTABLE_WEB_DIST },
    'cookie-secure': { type: 'boolean', default: process.env.COOKIE_SECURE === '1' },
    help: { type: 'boolean', short: 'h', default: false },
  },
})

if (values.help) {
  console.log(`用法：roundtable-server [--mode server|desktop] [--port 8787] [--host 0.0.0.0] [--data-dir ./data] [--web-dist <目录>] [--cookie-secure]
环境变量：DATA_KEY（服务器模式加密 API 密钥）、ROUNDTABLE_DATA_DIR、ROUNDTABLE_WEB_DIST、COOKIE_SECURE=1`)
} else {
  const mode = values.mode === 'desktop' ? 'desktop' : 'server'
  const dataDir = values['data-dir']!
  const keyFile = join(dataDir, 'settings.key')
  const dataKey = process.env.DATA_KEY
  const secretStoreFactory = dataKey
    ? (file: string) => new AesGcmSecretStore(file, dataKey)
    : (file: string) => new PlainFileSecretStore(file)
  if (!dataKey && mode === 'server') console.warn('警告：没有设置 DATA_KEY，API 密钥与公司密钥将明文保存（settings.key / secrets.key）')
  const secretStore = secretStoreFactory(keyFile)
  startServer({
    mode,
    dataDir,
    port: values.port !== undefined ? Number(values.port) : undefined,
    host: values.host,
    webDist: values['web-dist'],
    secretStore,
    secretStoreFactory,
    cookieSecure: values['cookie-secure'],
    log: (line) => console.log(line),
  })
    .then((running) => {
      if (running.localToken) console.log(`桌面模式登录地址：${running.url}/api/auth/local?token=${running.localToken}`)
      const stop = () => {
        running.shutdown().then(() => {
          process.exitCode = 0
        })
      }
      process.on('SIGINT', stop)
      process.on('SIGTERM', stop)
    })
    .catch((e) => {
      console.error(`启动失败：${(e as Error).message}`)
      process.exitCode = 1
    })
}
