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
 * - Type: Cairo (400/600/800), 12/14/16/20/24/32 scale,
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
        bg: '#FFFFFF',
        surface: { DEFAULT: '#FFFFFF', 2: '#F4F7F4', 3: '#E3E8E4' },
        text: {
          DEFAULT: '#14201A',
          2: '#54655B',
          3: '#54655B',
          inverse: '#FFFFFF',
        },
        border: { DEFAULT: '#E3E8E4', strong: '#C9D4CC' },
        primary: {
          DEFAULT: '#14532D',
          hover: '#0F4022',
          active: '#0B331B',
          soft: '#E7F0E9',
        },
        info: { DEFAULT: '#14532D', soft: '#E7F0E9' },
        warning: { DEFAULT: '#92400E', fill: '#B45309', soft: '#FBF3E4' },
        danger: { DEFAULT: '#B91C1C', hover: '#991B1B', soft: '#FDECEC' },
        success: { DEFAULT: '#166534', soft: '#E7F0E9' },
        // Legacy aliases -> same tokens (do not add new usages)
        ink: { DEFAULT: '#14201A', 2: '#14201A', 3: '#54655B' },
        paper: { DEFAULT: '#FFFFFF', 2: '#F4F7F4', card: '#FFFFFF' },
        leaf: { DEFAULT: '#14532D', soft: '#E7F0E9' },
        canal: { DEFAULT: '#14532D', soft: '#E7F0E9' },
        wheat: { DEFAULT: '#92400E', fill: '#B45309', soft: '#FBF3E4' },
        clay: { DEFAULT: '#B91C1C', soft: '#FDECEC' },
        muted: '#54655B',
        forest: {
          50: '#F4F7F4', 100: '#E7F0E9', 200: '#CFE0D4', 300: '#9DBFA8',
          400: '#5E8A68', 500: '#2F6B45', 600: '#14532D', 700: '#0F4022',
          800: '#0B331B', 900: '#14201A', 950: '#14201A',
        },
        cream: {
          50: '#FFFFFF', 100: '#FFFFFF', 200: '#F4F7F4', 300: '#E3E8E4',
          400: '#C9D4CC', 500: '#54655B', 600: '#54655B', 700: '#54655B',
          800: '#14201A', 900: '#14201A', 950: '#14201A',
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
