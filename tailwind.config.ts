import type { Config } from 'tailwindcss';

// RGB channels keep Tailwind's opacity utilities working with the site palette.
function palette(name: 'primary' | 'secondary') {
  return Object.fromEntries([50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].map(level =>
    [level, 'rgb(var(--pcp-' + name + '-' + level + ') / <alpha-value>)'],
  ));
}

const primary = palette('primary');
const secondary = palette('secondary');

const config: Config = {
  darkMode: 'class',
  content: [
    './src/**/*.{js,ts,jsx,tsx,mdx}',
    './lib/ui/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: { primary, secondary, sky: primary, violet: secondary },
      boxShadow: {
        soft: '0 18px 50px rgba(15, 23, 42, 0.08)',
      },
      keyframes: {
        'fade-in-up': {
          '0%': { opacity: '0', transform: 'translateY(14px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'fade-in': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
      },
      animation: {
        'fade-in-up': 'fade-in-up 0.55s ease-out both',
        'fade-in': 'fade-in 0.6s ease-out both',
      },
    },
  },
  plugins: [],
};

export default config;
