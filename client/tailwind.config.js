/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Pearl & Royal Indigo. The neutral and accent scales are remapped so every existing
        // `slate-*` / `blue-*` utility picks up the theme (and its dark variants) without per-page edits.
        sidebar: { DEFAULT: '#1C2145', active: '#353B76' },
        worker: { bg: '#050816', card: '#0f172a', line: '#1e2a45', muted: '#8d9cc0', ink: '#eef2ff', soft: '#b6c3e2', teal: '#10cbb6', go: '#10d5a2', warn: '#ff9349', stop: '#bd243a' },
        page: '#F6F7FC',
        slate: {
          50: '#F6F7FC', 100: '#EEF0F9', 200: '#E7E9F4', 300: '#CFD2E6', 400: '#9095B0',
          500: '#6B7090', 600: '#505579', 700: '#363B5F', 800: '#232744', 900: '#1C2145', 950: '#141834',
        },
        blue: {
          50: '#F0EDFF', 100: '#E3DEFF', 200: '#CBC6FA', 300: '#ABA6F2', 400: '#8985E6',
          500: '#6662D9', 600: '#6662D9', 700: '#5551C2', 800: '#4441A0', 900: '#35337D',
        },
        emerald: { 50: '#E8F6F0', 100: '#CFEDE0', 400: '#3DBB92', 500: '#1DA575', 600: '#178A62', 700: '#126F4F' },
        amber: { 50: '#FBF3E4', 100: '#F5E6C6', 400: '#D4A24E', 500: '#B88127', 600: '#9A6B1F', 700: '#7D5718' },
        red: { 50: '#FCEFEC', 100: '#F8DDD7', 400: '#E48C7E', 500: '#D97160', 600: '#C25A49', 700: '#A14637' },
      },
      fontFamily: { sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'] },
      boxShadow: {
        card: '0 1px 2px rgba(28,33,69,0.04), 0 1px 3px rgba(28,33,69,0.04)',
        lift: '0 4px 12px rgba(28,33,69,0.08), 0 1px 3px rgba(28,33,69,0.05)',
        pop: '0 12px 32px rgba(28,33,69,0.18)',
      },
    },
  },
  plugins: [],
};
