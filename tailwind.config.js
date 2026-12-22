/** Builds styles/tailwind.css (scripts/build-css.js). Same version and theme as the old CDN script. */
module.exports = {
  content: [
    './index.html',
    './{analytics,banking,components,ecosystem,global,pages,payment,profile,utils}/**/*.js'
  ],
  // Class names put together at run time, which the scan cannot see.
  safelist: [
    'max-w-md', 'max-w-lg', 'max-w-2xl', 'max-w-4xl', 'max-w-5xl', 'max-w-6xl', // Modal.open(html, size)
    { pattern: /^bg-status-(success|alert|highlight|insight|premium|warning)\/(10|15)$/ }, // InsightsPage, Header
    { pattern: /^border-status-(success|alert|highlight)\/20$/ },
    { pattern: /^text-status-(success|alert|highlight|insight|premium|warning)$/ }
  ],
  theme: {
    extend: {
      fontFamily: { sans: ['Inter', 'sans-serif'], display: ['Outfit', 'sans-serif'] },
      colors: {
        ai: {
          bg: '#020b08', surface: 'rgba(6, 24, 18, 0.6)', card: 'rgba(10, 30, 25, 0.7)', hover: 'rgba(15, 45, 38, 0.8)',
          primary: '#00E676', accent: '#00F5FF', highlight: '#7DF9FF', text: '#F8FAFC', muted: '#94A3B8', border: 'rgba(0, 230, 118, 0.15)'
        },
        status: { success: '#00E676', warning: '#FFB800', premium: '#A855F7', insight: '#00F5FF', alert: '#FF5F56', highlight: '#00E676' }
      },
      animation: { 'pulse-slow': 'pulse 4s cubic-bezier(0.4, 0, 0.6, 1) infinite', float: 'float 6s ease-in-out infinite' },
      keyframes: { float: { '0%, 100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(-10px)' } } }
    }
  }
};
