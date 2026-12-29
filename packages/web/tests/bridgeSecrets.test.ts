import assert from 'node:assert/strict'
import test from 'node:test'
import type { BridgeConnection } from '../src/api/types'
import { bridgeCredentialErrors, bridgeSecretNames } from '../src/lib/bridgeSecrets'

test('新连接按平台命名，逐项避开其他连接占用的默认名和后缀', () => {
  const connections: Array<Pick<BridgeConnection, 'id' | 'secretNames'>> = [
    { id: 'a', secretNames: { appId: 'FEISHU_APP_ID', appSecret: 'FEISHU_APP_SECRET_2' } },
    { id: 'b', secretNames: { custom: 'FEISHU_APP_ID_2', appSecret: 'FEISHU_APP_SECRET' } },
    { id: 'c', secretNames: { custom: 'FEISHU_APP_ID_4' } },
  ]
  assert.deepEqual(bridgeSecretNames('feishu', connections), { appId: 'FEISHU_APP_ID_3', appSecret: 'FEISHU_APP_SECRET_3' })
  assert.deepEqual(bridgeSecretNames('wecom', connections), { botId: 'WECOM_BOT_ID', botSecret: 'WECOM_BOT_SECRET' })
  assert.deepEqual(bridgeSecretNames('fake', connections), {})
  assert.deepEqual(bridgeSecretNames('feishu', []), { appId: 'FEISHU_APP_ID', appSecret: 'FEISHU_APP_SECRET' })
  // 密钥库里已有同名密钥（比如 MCP 工具在用）也避开，填值不会覆盖它
  assert.deepEqual(bridgeSecretNames('feishu', [], undefined, ['FEISHU_APP_ID', 'FEISHU_APP_ID_2', 'OTHER']), {
    appId: 'FEISHU_APP_ID_3',
    appSecret: 'FEISHU_APP_SECRET',
  })
  const own = { id: 'a', secretNames: { appId: 'FEISHU_APP_ID', appSecret: 'FEISHU_APP_SECRET' } }
  assert.deepEqual(
    bridgeSecretNames('feishu', [own], own, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET']),
    own.secretNames,
    '编辑时沿用自己的名字，不因为密钥已存在而改名',
  )
})

test('编辑沿用现有名称，包括已有共享名；缺少的项才分配默认名', () => {
  const editing = { id: 'a', secretNames: { appId: 'MY_APP_ID', appSecret: 'SHARED_SECRET' } }
  const other = { id: 'b', secretNames: { appSecret: 'SHARED_SECRET' } }
  assert.deepEqual(bridgeSecretNames('feishu', [editing, other], editing), editing.secretNames)
  const incomplete = { id: 'a', secretNames: { appId: 'FEISHU_APP_ID' } }
  assert.deepEqual(bridgeSecretNames('feishu', [incomplete], incomplete), { appId: 'FEISHU_APP_ID', appSecret: 'FEISHU_APP_SECRET' })
})

const names = { appId: 'FEISHU_APP_ID', appSecret: 'FEISHU_APP_SECRET' }
test('凭据只在目标名已经保存时可以留空，改名后重新判断', () => {
  assert.deepEqual(bridgeCredentialErrors('feishu', names, {}, Object.values(names)), {})
  assert.deepEqual(Object.keys(bridgeCredentialErrors('feishu', names, { appId: '  ' }, [])).sort(), ['appId', 'appSecret'])
  assert.deepEqual(Object.keys(bridgeCredentialErrors('feishu', { ...names, appSecret: 'NEW_SECRET' }, {}, Object.values(names))), [
    'appSecret',
  ])
})

test('飞书凭据去空白后校验，App ID 长度和字符严格，粘反给中文提示', () => {
  const valid = { appId: ' cli_0123456789abcdef \n', appSecret: ' secret-value ' }
  assert.deepEqual(bridgeCredentialErrors('feishu', names, valid, []), {})
  for (const appId of ['cli_0123456789abcde', 'cli_0123456789abcdef0', 'cli_0123456789abcdeg', 'CLI_0123456789abcdef']) {
    assert.match(bridgeCredentialErrors('feishu', names, { ...valid, appId }, []).appId, /App ID 是 cli_ 开头的 20 位字符/)
  }
  assert.equal(
    bridgeCredentialErrors('feishu', names, { ...valid, appSecret: ' cli_0123456789abcdef ' }, []).appSecret,
    '这看起来是 App ID，不是 App Secret',
  )
})

test('高级密钥名使用中文错误，企业微信不套用飞书值格式', () => {
  for (const invalid of ['', 'lowercase', '1SECRET', '有空格 NAME', 'A'.repeat(65)]) {
    assert.match(bridgeCredentialErrors('feishu', { ...names, appId: invalid }, {}, Object.values(names)).appIdName, /大写字母/)
  }
  assert.deepEqual(
    bridgeCredentialErrors('wecom', { botId: ' A_2 ', botSecret: 'B'.repeat(64) }, { botId: ' bot ', botSecret: ' secret ' }, []),
    {},
  )
  assert.deepEqual(bridgeCredentialErrors('fake', {}, {}, []), {})
})
