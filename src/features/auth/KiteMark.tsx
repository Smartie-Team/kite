/** The app's icon, as in `public/icon.svg`. Drawn in place, so it's there with the first frame. */
export function KiteMark({ size = 64 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1024 1024" aria-hidden className="kite-mark">
      <defs>
        <linearGradient id="kite-sky" x1="0.1" y1="0" x2="0.9" y2="1"><stop offset="0" stopColor="#ffc52e" /><stop offset=".42" stopColor="#ff6a2b" /><stop offset=".78" stopColor="#ff2463" /><stop offset="1" stopColor="#d3128f" /></linearGradient>
        <radialGradient id="kite-sun" cx=".2" cy=".08" r=".75"><stop offset="0" stopColor="#fff2a0" stopOpacity=".85" /><stop offset="1" stopColor="#ffd24a" stopOpacity="0" /></radialGradient>
        <linearGradient id="kite-gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#fff6d6" /><stop offset="1" stopColor="#ffe08a" /></linearGradient>
        <linearGradient id="kite-pink" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffd0dc" /><stop offset="1" stopColor="#ff9dbb" /></linearGradient>
        <filter id="kite-shadow" x="-40%" y="-40%" width="180%" height="190%"><feGaussianBlur stdDeviation="30" /></filter>
        <clipPath id="kite-round"><rect width="1024" height="1024" rx="236" /></clipPath>
      </defs>
      <g clipPath="url(#kite-round)">
        <rect width="1024" height="1024" fill="url(#kite-sky)" />
        <rect width="1024" height="1024" fill="url(#kite-sun)" />
        <g transform="translate(24 -4)" strokeLinecap="round" strokeLinejoin="round">
          <path d="M690 130 300 330 420 700 800 460Z" fill="#8e0b4e" opacity=".42" filter="url(#kite-shadow)" transform="translate(14 52)" />
          <path d="M420 700C404 800 270 770 250 856c-14 66 66 88 116 40" fill="none" stroke="#fff" strokeWidth="44" />
          <path d="M690 130 300 330 548 397Z" fill="#fff" />
          <path d="M690 130 800 460 548 397ZM300 330 420 700 548 397Z" fill="url(#kite-gold)" />
          <path d="M800 460 420 700 548 397Z" fill="url(#kite-pink)" />
          <path d="M690 130 300 330 420 700 800 460Z" fill="none" stroke="#fff" strokeWidth="14" />
        </g>
      </g>
    </svg>
  );
}
