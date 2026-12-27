export function KiteMark({ size = 64 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className="kite-mark">
      <defs><linearGradient id="kite-bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#ffb35c" /><stop offset="1" stopColor="#f2545b" /></linearGradient></defs>
      <rect width="64" height="64" rx="15" fill="url(#kite-bg)" />
      <path d="M41 10 21 21l6.5 18.5L47 28z" fill="#fff" />
      <path d="M41 10 27.5 39.5M21 21l26 7" stroke="#f2545b" strokeWidth="1.6" fill="none" />
      <path d="M27.5 39.500c-1 6-8 3.500-8.500 8.500-.4 3.600 4 4.200 6 2" stroke="#fff" strokeWidth="2.600" strokeLinecap="round" fill="none" />
    </svg>
  );
}
