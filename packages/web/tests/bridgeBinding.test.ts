import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeBindingCommand } from '../src/lib/bridgeBinding'

test('绑定指令支持全角数字、重复词、大小写、前后提及和标点', () => {
  for (const input of [
    '绑定 601442',
    '@贾维斯，绑定绑定 601442',
    '绑定码：６０１４４２',
    'bind 601442',
    ' BIND: 601442 ',
    '绑定码绑定 BIND，601442',
    '，@贾维斯 @机器人：绑定 601442！ @贾维斯。',
    '绑定601442',
    '绑定 601442@机器人',
  ]) {
    assert.equal(normalizeBindingCommand(input), '绑定 601442', input)
  }
  assert.equal(normalizeBindingCommand('绑定 ０００００１'), '绑定 000001')
})

test('病态输入（一串 @ 和标点）很快返回，不会让页面卡住', () => {
  const started = Date.now()
  for (const input of [
    '@a，'.repeat(38) + '绑定 1x',
    '绑定 123456' + '@a'.repeat(54) + ' b',
    '@，'.repeat(59) + 'x',
    '@'.repeat(119) + 'x',
    '绑定 123456' + '@a@，'.repeat(27) + 'x',
  ]) {
    assert.equal(normalizeBindingCommand(input), null)
  }
  assert.ok(Date.now() - started < 100)
  assert.equal(normalizeBindingCommand('绑定 601442~'), '绑定 601442', '和后端一样认末尾的符号')
  assert.equal(normalizeBindingCommand('绑定 601442？'), '绑定 601442')
  for (const input of [
    '绑定 123456 @Roundtable-Bot',
    '@felix.fu 绑定 123456',
    '@张三(产品) 绑定 123456',
    '@_all 绑定 123456',
    '绑定 123456 @AI助手（测试）',
    '@Robinder 绑定 123456',
    '＠贾维斯 绑定 123456',
    '绑定 123456 ❤️',
  ]) {
    assert.equal(normalizeBindingCommand(input), '绑定 123456', input)
  }
})

test('普通想法和非六位数字不会被当成绑定指令', () => {
  for (const input of [
    '',
    '绑定 6014423',
    '绑定 60144',
    '绑定 ６０１４４２３',
    '请帮我绑定 601442 这个群',
    '绑定 601442 这个群',
    '绑定 601442 7',
    '绑定 -601442',
    '绑定 601 442',
    'rebind 601442',
    '绑定 601442abc',
    '绑定 601442，另一个想法',
  ]) {
    assert.equal(normalizeBindingCommand(input), null, input)
  }
})
