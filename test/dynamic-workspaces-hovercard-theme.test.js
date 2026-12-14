/**
 * Unit contract for the session info cards' light-mode theme.
 *
 * The shell keeps `--dsw-alias-hovercard-*` dark in both palettes, so its native
 * Session hover card stayed `#2C2C2E` in light mode. The plugin remaps those
 * published alias tokens on `body` in light mode only, which re-themes the shell
 * card without touching a CSS-module class name and leaves the dark recipe
 * untouched. The live values are measured by `test/browser/sidebar.e2e.mjs`
 * (b5-1 native oracle, b5-6 native/plugin alignment, c2-1 plugin surfaces);
 * this file only pins the rule's presence and shape in `DW_CSS`.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const dynamicSource = readFileSync(new URL('../src/browser/dynamic-workspaces/install.ts', import.meta.url), 'utf8')

/** The one light-mode rule that remaps the shell's hover-card aliases. */
const LIGHT_RULE = /body:not\(\[data-ds-dark-theme\]\)\{\s*(--dsw-alias-hovercard-[^}]*)\}/

test('light mode remaps the shell hover-card aliases to the plugin card steps', () => {
  const match = dynamicSource.match(LIGHT_RULE)
  assert.ok(match, 'DW_CSS must keep the light-mode native hover-card token rule')
  const declarations = match[1]
  assert.match(declarations, /--dsw-alias-hovercard-bg:var\(--dsw-alias-bg-layer-1,#fff\)/, 'light surface must be the plugin cards’ light surface')
  assert.match(declarations, /--dsw-alias-hovercard-label-primary:var\(--dsw-alias-label-primary,#0f1115\)/, 'primary label')
  assert.match(declarations, /--dsw-alias-hovercard-label-secondary:var\(--dsw-alias-label-secondary,#61666b\)/, 'secondary label')
  assert.match(declarations, /--dsw-alias-hovercard-label-tertiary:var\(--dsw-alias-label-tertiary,#81858c\)/, 'tertiary label')
})

test('only that light-mode rule redefines the shell hover-card aliases', () => {
  // Exactly one definition set in this stylesheet; cascade and specificity are
  // proved by the live e2e, not by this count.
  assert.equal(
    [...dynamicSource.matchAll(/--dsw-alias-hovercard-[a-z-]+:/g)].length,
    4,
    'the four hover-card aliases must be defined exactly once, inside the light-mode rule'
  )
})
