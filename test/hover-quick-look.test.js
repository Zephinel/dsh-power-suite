import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shouldQuickLookDismissOnScroll } from '../src/browser/hover-quick-look/model.ts'

test('Quick Look keeps itself open on scrolls inside the card or under a pointer inside it', () => {
  assert.equal(shouldQuickLookDismissOnScroll(true, true), false, 'inside card scroll')
  assert.equal(shouldQuickLookDismissOnScroll(true, false), false, 'card scroll after pointer left')
  assert.equal(shouldQuickLookDismissOnScroll(false, true), false, 'scroll chained outside while pointer stays in the card')
})

test('Quick Look still dismisses for a scroll outside the card when the pointer is outside', () => {
  assert.equal(shouldQuickLookDismissOnScroll(false, false), true)
})
