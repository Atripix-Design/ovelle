import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nativeWidgets } from './check-native-widgets.mjs'

test('flags literal native calendar widgets even through a shared Field', () => {
  const found = nativeWidgets('test.tsx', `<><Field type={'datetime-local'} /><input type="time" /><Field type="text" /></>`)
  assert.deepEqual(found.map(item => [item.widget, item.isTemporal]), [['Field type="datetime-local"', true], ['input type="time"', true]])
})

test('keeps semantic elements and design-system controls usable', () => {
  const found = nativeWidgets('test.tsx', `<><button type="button" /><input type="text" /><DateTimePicker /><Select /><select /><input type="range" /></>`)
  assert.deepEqual(found.map(item => item.widget), ['select', 'input type="range"'])
})

test('flags date widget fallbacks in conditional JSX expressions', () => {
  const found = nativeWidgets('test.tsx', `<Field type={useCustom ? 'text' : ('date' as const)} />`)
  assert.deepEqual(found.map(item => item.widget), ['Field type="date"'])
})
