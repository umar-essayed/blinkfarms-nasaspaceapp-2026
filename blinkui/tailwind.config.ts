import type { Config } from 'tailwindcss';

/**
 * BlinkFarms design system — round 4: Omar's original identity (d8cfd16)
 * restored. Forest ruin + cream frosting, organic translucent cards,
 * soft large radii, Cairo 400..900 as the only font. Mirrors the
 * --bf-* tokens in globals.css (the single source of truth).
 *
 * The forest/cream scales below are copied verbatim from d8cfd16.
 * Semantic names (bg/surface/text/primary/…) and legacy aliases
 * (ink/paper/leaf/canal/wheat/clay) are remapped onto the original
 * palette so existing components inherit the identity without edits.
 *
 * Contrast (WCAG AA, small text >= 4.5:1, verified numerically):
 * - text #243023 on bg #F8F5EE = 12.67; text-2 #576855 = 5.48.
 * - text-3 is the original muted #7E907C darkened within the same
 *   family to #5F735D (was 3.13 on cream, now 4.71).
 * - earth-amber #B87314 (accent / warning fill) is 3.51 on cream:
 *   graphic/fill only. Warning text uses it darkened: #8F560E (5.50).
 * - Cream text on primary forest #384536 = 9.31.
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
          "'Cairo'",
          '-apple-system',
          'BlinkMacSystemFont',
          "'Segoe UI'",
          'Roboto',
          'sans-serif',
        ],
      },
      fontSize: {
        caption: ['0.75rem', { lineHeight: '1.125rem' }],
        sm: ['0.875rem', { lineHeight: '1.375rem' }],
        base: ['1rem', { lineHeight: '1.625rem' }],
        lg: ['1.125rem', { lineHeight: '1.75rem' }],
        xl: ['1.25rem', { lineHeight: '1.875rem' }],
        '2xl': ['1.5rem', { lineHeight: '2.125rem' }],
        '3xl': ['2rem', { lineHeight: '2.625rem' }],
      },
      colors: {
        bg: '#F8F5EE',
        surface: { DEFAULT: '#FFFFFF', 2: '#F6F2EA', 3: '#EFDFC8' },
        text: {
          DEFAULT: '#243023',
          2: '#576855',
          3: '#5F735D',
          inverse: '#F8F5EE',
        },
        border: {
          DEFAULT: 'rgba(56, 69, 54, 0.12)',
          strong: 'rgba(56, 69, 54, 0.24)',
        },
        primary: {
          DEFAULT: '#384536',
          hover: '#2F3C2E',
          active: '#253024',
          soft: '#F3F6F3',
        },
        accent: '#B87314',
        info: { DEFAULT: '#435840', soft: '#F3F6F3' },
        warning: { DEFAULT: '#8F560E', fill: '#B87314', soft: '#F3E9D9' },
        danger: { DEFAULT: '#A8382B', hover: '#8F2E23', soft: '#F0E2DB' },
        success: { DEFAULT: '#2F6E3E', soft: '#E4E8DC' },
        earth: { green: '#2F6E3E', amber: '#B87314', red: '#A8382B' },
        // Legacy aliases -> original palette (do not add new usages)
        ink: { DEFAULT: '#243023', 2: '#243023', 3: '#5F735D' },
        paper: { DEFAULT: '#F8F5EE', 2: '#F6F2EA', card: '#FFFFFF' },
        leaf: { DEFAULT: '#384536', soft: '#F3F6F3' },
        canal: { DEFAULT: '#435840', soft: '#F3F6F3' },
        wheat: { DEFAULT: '#8F560E', fill: '#B87314', soft: '#F3E9D9' },
        clay: { DEFAULT: '#A8382B', soft: '#F0E2DB' },
        muted: '#576855',
        // Omar's original scales, verbatim from d8cfd16
        forest: {
          50: '#F3F6F3',
          100: '#E3E9E2',
          200: '#C7D3C5',
          300: '#A3B6A0',
          400: '#758F72',
          500: '#546C51',
          600: '#435840',
          700: '#384536', // Forest Ruin
          800: '#2F3C2E',
          900: '#253024',
          950: '#172016',
        },
        cream: {
          50: '#FAF8F4',
          100: '#F6F2EA',
          200: '#EFDFC8', // Cream Frosting
          300: '#E4CFB2',
          400: '#D5B892',
          500: '#BA976D',
          600: '#9E784F',
          700: '#7D5C39',
          800: '#5F452A',
          900: '#42301D',
          950: '#271B0F',
        },
      },
      borderRadius: {
        sm: '10px', DEFAULT: '16px', md: '16px', lg: '24px',
        xl: '24px', '2xl': '24px', '3xl': '32px',
      },
      boxShadow: {
        sm: '0 4px 20px -2px rgba(56, 69, 54, 0.05)',
        DEFAULT: '0 4px 20px -2px rgba(56, 69, 54, 0.05)',
        md: '0 12px 32px -4px rgba(56, 69, 54, 0.09)',
        lg: '0 16px 40px -6px rgba(56, 69, 54, 0.14)',
        stamp: '0 4px 20px -2px rgba(56, 69, 54, 0.05)',
        'stamp-sm': '0 4px 20px -2px rgba(56, 69, 54, 0.05)',
      },
      minHeight: { touch: '44px' },
      minWidth: { touch: '44px' },
      width: { sidebar: '248px' },
    },
  },
  plugins: [],
};
export default config;
