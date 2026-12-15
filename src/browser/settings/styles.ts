/**
 * Stylesheet for the suite's Plugins-page settings section.
 *
 * CSS text, selectors and tokens used to sit inline in `src/client.js` and are
 * unchanged.
 *
 * @module
 */

/**
 * Settings-section stylesheet.
 *
 * The choice pills follow the same segmented-control recipe as the Intelligent
 * UI extension's settings rows: a translucent six-percent label track, an
 * 8 px pill that turns into the layer-1 canvas when selected, and a one-pixel
 * shadow instead of the old layer-4 fill. These settings pills use the shell's
 * focus-visible outline, matching the Intelligent UI control; the rainbow ring
 * remains the convention for other plugin inputs, not this detail page.
 */
export const SETTINGS_CSS = `
.dps-settings{display:flex;flex-direction:column;gap:14px;max-width:620px;color:var(--dsw-alias-label-primary)}
.dps-settings-head{display:flex;flex-direction:column;gap:3px}
.dps-settings-title{margin:0;font-size:15px;font-weight:600;line-height:22px}
.dps-settings-hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.dps-settings-group{display:flex;flex-direction:column;gap:10px;padding-top:14px;border-top:1px solid var(--dsw-alias-border-l1)}
.dps-settings-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px 16px;padding:14px 16px;border-radius:16px;background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-2));box-shadow:0 1px 2px rgb(0 0 0 / 3%)}
.dps-settings-copy{min-width:0}
.dps-settings-label{font-size:13px;font-weight:500;line-height:20px}
.dps-settings-note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dps-settings-note[data-error=true]{color:var(--dsw-alias-state-error-primary)}
.dps-choice{display:inline-flex;align-items:center;gap:2px;flex:none;margin:0;padding:2px;border:0;border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 6%,transparent)}
.dps-choice-option{position:relative;display:inline-flex;align-items:center;border-radius:8px;cursor:pointer}
.dps-choice-option input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.dps-choice-text{min-width:38px;white-space:nowrap;padding:4px 10px;border-radius:8px;font-size:12px;line-height:18px;text-align:center;color:var(--dsw-alias-label-secondary)}
.dps-choice-option:hover:has(input:not(:disabled)):not([data-selected=true]) .dps-choice-text{background:var(--dsw-alias-interactive-bg-hover)}
.dps-choice-option[data-selected=true] .dps-choice-text{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 1px 2px rgb(0 0 0 / 8%)}
.dps-choice-option:has(input:focus-visible){outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dps-choice-option:has(input:disabled){cursor:default}
.dps-choice-option:has(input:disabled) .dps-choice-text{opacity:.5;cursor:default}
.dps-visually-hidden{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
`
