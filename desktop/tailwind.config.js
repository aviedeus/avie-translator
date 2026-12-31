/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/renderer/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: {
          950: '#080b10',
          900: '#0b0e14',
          850: '#10151f',
          800: '#151c29',
          750: '#1b2434',
          700: '#243044',
          600: '#33425c',
        },
        jade: {
          400: '#2dd4bf',
          500: '#14b8a6',
          600: '#0d9488',
        },
      },
      fontFamily: {
        sans: ['"Inter"', '"Segoe UI Variable"', '"Segoe UI"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"Cascadia Mono"', '"Consolas"', 'monospace'],
      },
    },
  },
  plugins: [],
};
