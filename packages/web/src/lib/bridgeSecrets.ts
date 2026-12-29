import { CONNECTION_SECRET_KEYS, type BridgeConnection, type Platform } from '../api/types'

const defaults: Record<Platform, Record<string, string>> = {
  feishu: { appId: 'FEISHU_APP_ID', appSecret: 'FEISHU_APP_SECRET' },
  wecom: { botId: 'WECOM_BOT_ID', botSecret: 'WECOM_BOT_SECRET' },
  telegram: { botToken: 'TELEGRAM_BOT_TOKEN' },
  fake: {},
}

/**
 * 这条连接的凭据存到哪些密钥名。编辑时沿用它自己的名字；新建时用默认名，
 * 但避开别的连接在用的名字和密钥库里已有的名字（existing），这样填值永远不会覆盖别处在用的密钥。
 */
export function bridgeSecretNames(
  platform: Platform,
  connections: Pick<BridgeConnection, 'id' | 'secretNames'>[],
  editing?: Pick<BridgeConnection, 'id' | 'secretNames'>,
  existing: readonly string[] = [],
): Record<string, string> {
  const used = new Set([...connections.filter((c) => c.id !== editing?.id).flatMap((c) => Object.values(c.secretNames)), ...existing])
  return Object.fromEntries(
    CONNECTION_SECRET_KEYS[platform].map((key) => {
      if (editing?.secretNames[key]) return [key, editing.secretNames[key]]
      const base = defaults[platform][key]
      let name = base
      for (let suffix = 2; used.has(name); suffix++) name = `${base}_${suffix}`
      return [key, name]
    }),
  )
}

export function bridgeCredentialErrors(
  platform: Platform,
  names: Record<string, string>,
  values: Record<string, string>,
  savedNames: readonly string[],
): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const key of CONNECTION_SECRET_KEYS[platform]) {
    const name = (names[key] ?? '').trim()
    const value = (values[key] ?? '').trim()
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(name)) errors[`${key}Name`] = '密钥名要以大写字母开头，只能用大写字母、数字和下划线，最多 64 位'
    if (!value && !savedNames.includes(name)) errors[key] = '还没有保存这项凭据，请填写'
    if (value && key === 'appId' && !/^cli_[0-9a-fA-F]{16}$/.test(value))
      errors[key] = 'App ID 是 cli_ 开头的 20 位字符，在开放平台「凭证与基础信息」里复制'
    if (key === 'appSecret' && value.startsWith('cli_')) errors[key] = '这看起来是 App ID，不是 App Secret'
    if (value && key === 'botToken' && !/^\d{5,16}:[A-Za-z0-9_-]{20,80}$/.test(value))
      errors[key] = 'Bot Token 格式应为 数字ID:密钥串（在 Telegram 搜索 @BotFather 发送 /newbot 获取）'
  }
  return errors
}
