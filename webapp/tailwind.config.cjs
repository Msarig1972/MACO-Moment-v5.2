/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './index.html',
    './src/**/*.{ts,tsx}',
  ],
  darkMode: ['class'],
  theme: {
    extend: {
      colors: {
        bg: {
          DEFAULT: '#0a0a0a',
          soft: '#0f0f10',
        }
      },
      borderColor: {
        DEFAULT: '#262626'
      }
    },
  },
  plugins: [],
}
