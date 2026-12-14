import type { Config } from 'tailwindcss';

/**
 * BlinkFarms design system — one token set for every surface.
 *
 * Identity: a field instrument, not a themed notebook. Neutral canvas,
 * white surfaces, one deep-green primary, semantic colors only for state.
 * No gradients, no glass, no decorative texture.
 *
 * Rules encoded here:
 * - Spacing: Tailwind's 4pt scale (1=4px …); layout rhythm on 8pt steps.
 * - Type: IBM Plex Sans Arabic (400/500/600/700), 12/14/16/20/24/32 scale,
 *   generous Arabic line-height. Hierarchy = size + weight, never 900.
 * - Radius: 6 / 10 / 14 / 18 / full. Shadow: three soft elevations only.
 * - Touch: `min-h-touch` / `min-w-touch` = 44px for every interactive target.
 * - Contrast: every text/background pair below is WCAG AA (>= 4.5:1 for
 *   small text; verified numerically, see docs/DESIGN_SYSTEM.md).
 *
 * Legacy names (ink/paper/leaf/canal/wheat/clay/forest/cream) are remapped
 * onto these tokens so older components inherit the system without edits.
 * New code should use the semantic names: bg/surface/text/primary/…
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
          "'IBM Plex Sans Arabic'",
          'Tajawal',
          'Cairo',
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
        bg: '#F5F6F3',
        surface: { DEFAULT: '#FFFFFF', 2: '#EEF1EA', 3: '#E3E8DE' },
        text: {
          DEFAULT: '#1A241C',
          2: '#435144',
          3: '#5A6B5C',
          inverse: '#FFFFFF',
        },
        border: { DEFAULT: '#D8DED3', strong: '#B9C4B4' },
        primary: {
          DEFAULT: '#1F5C36',
          hover: '#184A2B',
          active: '#123A21',
          soft: '#E2EFE3',
        },
        info: { DEFAULT: '#0F5E63', soft: '#E0EFEF' },
        warning: { DEFAULT: '#7A4E00', fill: '#D9A441', soft: '#FBF0D3' },
        danger: { DEFAULT: '#B3261E', hover: '#8F1D17', soft: '#FBE9E7' },
        success: { DEFAULT: '#1F6B3A', soft: '#E2EFE3' },
        // Legacy aliases -> same tokens (do not add new usages)
        ink: { DEFAULT: '#1A241C', 2: '#243428', 3: '#435144' },
        paper: { DEFAULT: '#F5F6F3', 2: '#EEF1EA', card: '#FFFFFF' },
        leaf: { DEFAULT: '#1F5C36', soft: '#E2EFE3' },
        canal: { DEFAULT: '#0F5E63', soft: '#E0EFEF' },
        wheat: { DEFAULT: '#7A4E00', fill: '#D9A441', soft: '#FBF0D3' },
        clay: { DEFAULT: '#B3261E', soft: '#FBE9E7' },
        muted: '#435144',
        forest: {
          50: '#EEF1EA', 100: '#E2EFE3', 200: '#C9DCC9', 300: '#9DBFA3',
          400: '#5E8A68', 500: '#356B45', 600: '#1F5C36', 700: '#184A2B',
          800: '#123A21', 900: '#1A241C', 950: '#101812',
        },
        cream: {
          50: '#FFFFFF', 100: '#F5F6F3', 200: '#EEF1EA', 300: '#E3E8DE',
          400: '#B9C4B4', 500: '#5A6B5C', 600: '#435144', 700: '#33402F',
          800: '#243428', 900: '#1A241C', 950: '#101812',
        },
      },
      borderRadius: {
        sm: '6px', DEFAULT: '10px', md: '10px', lg: '14px',
        xl: '14px', '2xl': '18px', '3xl': '18px',
      },
      boxShadow: {
        sm: '0 1px 2px rgba(26, 36, 28, 0.06)',
        DEFAULT: '0 1px 3px rgba(26, 36, 28, 0.08)',
        md: '0 4px 16px rgba(26, 36, 28, 0.10)',
        lg: '0 12px 32px rgba(26, 36, 28, 0.16)',
        stamp: '0 1px 3px rgba(26, 36, 28, 0.08)',
        'stamp-sm': '0 1px 2px rgba(26, 36, 28, 0.06)',
      },
      minHeight: { touch: '44px' },
      minWidth: { touch: '44px' },
      width: { sidebar: '248px' },
    },
  },
  plugins: [],
};
export default config;
