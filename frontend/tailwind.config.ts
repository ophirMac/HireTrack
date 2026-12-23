import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './lib/**/*.{ts,tsx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        surface: {
          DEFAULT: '#11131a',
          card: '#181b24',
          elevated: '#212532',
          border: '#2d3242',
        },
        brand: {
          DEFAULT: '#7f8df8',
          hover: '#a0abff',
          solid: '#5563dd', // behind white text
        },
        // One colour per stage, used the same way everywhere
        stage: {
          applied: '#8aa6dc',
          interviewing: '#f0b74e',
          offer: '#56cf9a',
          rejected: '#c47480',
        },
        // Neutral scale tinted to match the ink surfaces
        zinc: {
          100: '#eceef4',
          200: '#d9dce6',
          300: '#bdc2d1',
          400: '#9ca3b7',
          500: '#838aa0',
          600: '#6f768c',
          700: '#3d4457',
          800: '#272c3a',
          900: '#1a1d27',
        },
      },
      fontFamily: {
        sans: ['"Instrument Sans Variable"', 'system-ui', 'sans-serif'],
        display: ['"Bricolage Grotesque Variable"', '"Instrument Sans Variable"', 'system-ui', 'sans-serif'],
      },
      animation: {
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      },
    },
  },
  plugins: [],
};

export default config;
