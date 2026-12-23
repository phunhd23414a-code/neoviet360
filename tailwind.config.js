/**
 * Builds styles/tailwind.css (scripts/build-css.js). Pages are made from the parts in components/UI.js and use Tailwind for
 * layout only: spacing, flex and grid. There are no colour, shadow or blur utilities on purpose; colours live in styles/tokens.css.
 */
module.exports = {
  content: [
    './index.html',
    './{analytics,banking,components,ecosystem,global,pages,payment,profile,utils}/**/*.js'
  ],
  corePlugins: ['preflight', 'accessibility', 'position', 'inset', 'margin', 'padding', 'display', 'height', 'minHeight', 'maxHeight', 'width', 'minWidth', 'maxWidth',
    'zIndex', 'flex', 'flexBasis', 'flexGrow', 'flexShrink', 'flexDirection', 'flexWrap', 'gridTemplateColumns', 'gridColumn', 'alignItems', 'alignContent', 'alignSelf', 'justifyContent',
    'justifyItems', 'justifySelf', 'placeItems', 'gap', 'overflow', 'overscrollBehavior', 'whitespace', 'wordBreak', 'resize', 'listStyleType', 'textAlign',
    'fontSize', 'fontWeight', 'borderWidth', 'borderStyle', 'borderRadius'],
  theme: {
    extend: {
      fontFamily: { sans: 'var(--nv-font)', mono: 'var(--nv-font)' },
      fontSize: { xs: ['14px', '1.45'], sm: ['14px', '1.45'] }, // nothing smaller than the small step
      borderColor: { DEFAULT: 'var(--nv-line)' },
      borderRadius: { xl: 'var(--nv-r)', '2xl': 'var(--nv-r-box)' }
    }
  }
};
