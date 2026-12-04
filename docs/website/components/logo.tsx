// the WarrenDNS mark, same drawing as the web interface's favicon and warrendns.net
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox='0 0 32 32' aria-hidden='true' className={className}>
      <rect width='32' height='32' rx='7' fill='#f6821f' />
      <path d='M5 9.5H12.5M19.5 9.5H27M16 9.5V17M16 17L9.5 23M16 17L22.5 23' fill='none' stroke='#fff' strokeWidth='2.6' strokeLinecap='round' />
      <circle cx='16' cy='17' r='2.8' fill='#fff' />
      <circle cx='9.5' cy='23.5' r='2.8' fill='#fff' />
      <circle cx='22.5' cy='23.5' r='2.8' fill='#fff' />
    </svg>
  );
}
