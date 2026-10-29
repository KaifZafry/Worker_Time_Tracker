/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Admin sidebar navy (reference: #111827-ish) and worker-panel near-black navy.
        sidebar: '#111827',
        worker: { bg: '#050816', card: '#0f172a', line: '#1e293b', muted: '#64748b' },
        page: '#f6f8fb',
      },
      fontFamily: { sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'] },
    },
  },
  plugins: [],
};
