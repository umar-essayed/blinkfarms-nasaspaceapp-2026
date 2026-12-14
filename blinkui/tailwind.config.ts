import type { Config } from 'tailwindcss';

/**
 * BlinkFarms "field ledger" palette.
 * ink = soil, paper = papyrus, wheat, canal, clay, leaf.
 * Legacy `forest`/`cream` scales are remapped onto the same identity so
 * components outside the UI slice inherit it without edits.
 */
const config: Config = {
  content: [
    './src/**/*.{js,ts,jsx,tsx,mdx}',
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          'Cairo',
          '-apple-system',
          'BlinkMacSystemFont',
          'Segoe UI',
          'Roboto',
          'sans-serif',
        ],
      },
      colors: {
        ink: {
          DEFAULT: '#17281D',
          2: '#24382A',
          3: '#33493A',
        },
        paper: {
          DEFAULT: '#F4EFE3',
          2: '#ECE3D0',
          card: '#FDFAF2',
        },
        leaf: {
          DEFAULT: '#2E6B34',
          soft: '#DCE8D4',
        },
        canal: {
          DEFAULT: '#14666B',
          soft: '#D3E6E4',
        },
        wheat: {
          DEFAULT: '#7E560B',
          fill: '#D9A441',
          soft: '#F3E3BC',
        },
        clay: {
          DEFAULT: '#A83E22',
          soft: '#F4DCD2',
        },
        muted: '#46543F',
        // Legacy aliases (remapped, not the old PPG swatches)
        forest: {
          50: '#EEF2E6',
          100: '#DCE8D4',
          200: '#B9CFAC',
          300: '#8FB183',
          400: '#5E8A5C',
          500: '#3E6E40',
          600: '#2E5A35',
          700: '#24382A',
          800: '#1C2E22',
          900: '#17281D',
          950: '#101D15',
        },
        cream: {
          50: '#FDFAF2',
          100: '#F4EFE3',
          200: '#ECE3D0',
          300: '#DECFB2',
          400: '#C9AF83',
          500: '#AE8F5C',
          600: '#8A6F42',
          700: '#6B5634',
          800: '#4E3F27',
          900: '#362B1B',
          950: '#211A10',
        },
      },
      boxShadow: {
        stamp: '4px 4px 0 rgba(23,40,29,0.12)',
        'stamp-sm': '2px 2px 0 rgba(23,40,29,0.14)',
      },
    },
  },
  plugins: [],
};
export default config;
