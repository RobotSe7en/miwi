import assert from 'node:assert/strict'
import { test } from 'vitest'
import { focusAfterChange } from '../src/ui/settings-focus.ts'

test('改名或排序变化后优先找到同一项', () => {
  const ids = Object.freeze(['c', 'a', 'b'])
  assert.equal(focusAfterChange(ids, 'c', 2), 'c')
  assert.equal(focusAfterChange(ids, 'a', 0), 'a')
})
test('移除中间一项时焦点留在原来的位置', () => {
  assert.equal(focusAfterChange(['a', 'c', 'd'], 'b', 1), 'c')
  assert.equal(focusAfterChange(['b', 'c'], 'a', 0), 'b')
})
test('移除最后一项时回到上一项', () => {
  assert.equal(focusAfterChange(['a', 'b'], 'c', 2), 'b')
  assert.equal(focusAfterChange(['a'], 'x', 27), 'a')
})
test('空列表应交还给页面的主操作', () => {
  assert.equal(focusAfterChange([], 'a', 0), undefined)
})
test('索引异常时仍返回可见项，未删除的条目始终优先', () => {
  const ids = Object.freeze(['first', 'next', 'last'])
  for (const index of [-2, NaN, -Infinity, Infinity]) {
    assert.equal(focusAfterChange(ids, 'removed', index), 'first')
    assert.equal(focusAfterChange(ids, 'next', index), 'next')
  }
  assert.equal(focusAfterChange(ids, 'removed', 1.8), 'next')
  assert.equal(focusAfterChange(ids, 'removed', ids.length), 'last')
})
