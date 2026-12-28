import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSettingsStore } from '../src/browser/settings/store.ts'
import { SETTINGS_EN, SETTINGS_ZH } from '../src/browser/settings/copy.ts'
import { selectedHistoryModifier, visibleHistoryModifiers } from '../src/browser/settings/model.ts'

/** Bind one dictionary to a minimal translate function. */
function translate(dictionary) {
  return (key) => dictionary[key] ?? key
}

/** Run one check with a temporary global navigator, then restore it. */
function withNavigator(navigator, run) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { value: navigator, configurable: true, writable: true })
  try {
    run()
  } finally {
    if (previous === undefined) delete globalThis.navigator
    else Object.defineProperty(globalThis, 'navigator', previous)
  }
}

test('macOS shows Command, Option and Control labels and keeps all modifier choices', () => {
  withNavigator({ platform: 'MacIntel' }, () => {
    const store = createSettingsStore({ appUrl: (route) => route })
    const t = translate(SETTINGS_EN)
    assert.deepEqual(['primary', 'alt', 'ctrl', 'shift', 'off'].map((mode) => store.modifierText(t, mode)), [
      '⌘ Command',
      '⌥ Option',
      '⌃ Control',
      '⇧ Shift',
      'Off'
    ])
    assert.deepEqual(['primary', 'alt', 'ctrl', 'shift', 'off'].map((mode) => store.modifierText(translate(SETTINGS_ZH), mode)), [
      '⌘ Command',
      '⌥ Option',
      '⌃ Control',
      '⇧ Shift',
      '关闭'
    ])
    assert.equal(store.shortcutText(t, 'primary'), '⌘ + ↑ / ↓')
    assert.equal(store.shortcutText(t, 'ctrl'), '⌃ + ↑ / ↓')
    assert.equal(store.matchesHistoryModifier({ metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, 'primary'), true)
    assert.equal(store.matchesHistoryModifier({ metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }, 'primary'), false)
    assert.deepEqual(visibleHistoryModifiers(true), ['primary', 'alt', 'ctrl', 'shift', 'off'])
    assert.equal(selectedHistoryModifier('ctrl', true), 'ctrl')
  })
})

test('Windows and Linux show Ctrl/Alt/Shift and hide the duplicate Control option', () => {
  withNavigator({ platform: 'Win32' }, () => {
    const store = createSettingsStore({ appUrl: (route) => route })
    const t = translate(SETTINGS_EN)
    assert.deepEqual(['primary', 'alt', 'ctrl', 'shift', 'off'].map((mode) => store.modifierText(t, mode)), [
      'Ctrl',
      'Alt',
      'Ctrl',
      'Shift',
      'Off'
    ])
    assert.equal(store.shortcutText(t, 'primary'), 'Ctrl + ↑ / ↓')
    assert.equal(store.shortcutText(t, 'ctrl'), 'Ctrl + ↑ / ↓')
    assert.equal(store.matchesHistoryModifier({ metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }, 'primary'), true)
    assert.equal(store.matchesHistoryModifier({ metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, 'primary'), false)
    assert.deepEqual(visibleHistoryModifiers(false), ['primary', 'alt', 'shift', 'off'])
    assert.equal(selectedHistoryModifier('ctrl', false), 'primary')
    assert.equal(selectedHistoryModifier('alt', false), 'alt')
  })
})
