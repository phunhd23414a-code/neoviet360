/**
 * Builds styles/tailwind.css (scripts/build-css.js). New pages use the parts in components/UI.js and need almost no utilities.
 * The colour names below were made for the old dark theme; each now points at a token (styles/tokens.css) that works on white,
 * so pages that are not redone yet stay readable. styles/legacy.css does the rest.
 */
const token = (name, scale = 1) => ({ opacityValue } = {}) =>
  (opacityValue === undefined || Number.isNaN(Number(opacityValue)) || Number(opacityValue) === 1
    ? `var(${name})`
    : `color-mix(in srgb, var(${name}) ${+(Number(opacityValue) * 100 * scale).toFixed(1)}%, transparent)`);
const solid = (name) => () => `var(${name})`;

const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const family = (color) => Object.fromEntries(SHADES.map((shade) => [shade, color]));
const FAMILIES = {
  green: ['emerald', 'green', 'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'lime'],
  bad: ['red', 'rose', 'pink'],
  warn: ['orange', 'amber', 'yellow'],
  grey: ['gray', 'slate', 'zinc']
};
const palette = ({ green, bad, warn, grey, muted, page }) => ({
  ...Object.fromEntries(Object.entries({ green, bad, warn, grey }).flatMap(([kind, color]) => FAMILIES[kind].map((name) => [name, family(color)]))),
  ai: { bg: page, surface: page, card: page, hover: solid('--nv-hover'), primary: green, accent: green, highlight: green, text: solid('--nv-ink'), muted, border: solid('--nv-line') },
  status: { success: green, highlight: green, insight: green, premium: green, warning: warn, alert: bad }
});

const text = {
  ...palette({ green: solid('--nv-green-ink'), bad: solid('--nv-bad'), warn: solid('--nv-warn'), grey: solid('--nv-ink-2'), muted: solid('--nv-ink-2'), page: solid('--nv-page') }),
  white: ({ opacityValue } = {}) => (Number(opacityValue) < 0.75 ? 'var(--nv-ink-2)' : 'var(--nv-ink)'),
  black: solid('--nv-page') // only used on green buttons
};
const fill = {
  ...palette({ green: token('--nv-green', 0.7), bad: token('--nv-bad', 0.7), warn: token('--nv-chart-2', 0.9), grey: solid('--nv-line'), muted: solid('--nv-ink-2'), page: solid('--nv-page') }),
  white: ({ opacityValue } = {}) => (Number(opacityValue) < 0.75 ? token('--nv-ink', 0.7)({ opacityValue }) : 'var(--nv-page)'),
  black: ({ opacityValue } = {}) => (Number(opacityValue) >= 0.5 ? 'var(--nv-veil)' : Number(opacityValue) < 0.5 ? 'var(--nv-hover)' : 'var(--nv-ink)')
};
const line = {
  ...palette({ green: token('--nv-green'), bad: token('--nv-bad'), warn: token('--nv-warn'), grey: solid('--nv-line'), muted: solid('--nv-ink-2'), page: solid('--nv-page') }),
  white: solid('--nv-line'),
  black: solid('--nv-line')
};
const basics = { transparent: 'transparent', current: 'currentColor', inherit: 'inherit' };

module.exports = {
  content: [
    './index.html',
    './{analytics,banking,components,ecosystem,global,pages,payment,profile,utils}/**/*.js'
  ],
  // Class names put together at run time, which the scan cannot see.
  safelist: [
    { pattern: /^bg-status-(success|alert|highlight|insight|premium|warning)\/15$/ }, // InsightsPage
    { pattern: /^text-status-(success|alert|highlight|insight|premium|warning)$/ }
  ],
  corePlugins: { backdropFilter: false, backdropBlur: false, backdropSaturate: false, dropShadow: false, textTransform: false },
  theme: {
    colors: { ...basics, ...fill },
    textColor: { ...basics, ...text },
    placeholderColor: { ...basics, ...text },
    textDecorationColor: { ...basics, ...text },
    borderColor: { DEFAULT: 'var(--nv-line)', ...basics, ...line },
    divideColor: { DEFAULT: 'var(--nv-line)', ...basics, ...line },
    boxShadow: Object.fromEntries(['sm', 'DEFAULT', 'md', 'lg', 'xl', '2xl', 'inner', 'none'].map((size) => [size, 'none'])),
    letterSpacing: { tighter: '-.02em', tight: '-.01em', normal: '0', wide: '0', wider: '0', widest: '0' },
    extend: {
      fontFamily: { sans: 'var(--nv-font)', display: 'var(--nv-font)', mono: 'var(--nv-font)' },
      fontSize: { xs: ['13px', '1.45'] },
      borderRadius: { xl: 'var(--nv-r)', '2xl': 'var(--nv-r-box)', '3xl': 'var(--nv-r-box)' }
    }
  },
  // The data still holds a few lower-case codes that pages print with "capitalize"; tracked capitals are gone.
  plugins: [({ addUtilities }) => addUtilities({ '.capitalize': { textTransform: 'capitalize' } })]
};
