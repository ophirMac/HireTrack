const PATHS = {
  list: 'M4 6h16M4 12h16M4 18h10',
  inbox: 'M4 13l2.5-8h11L20 13v6H4v-6zm0 0h4.5l1.5 2.5h4l1.5-2.5H20',
  leads: 'M12 3v3m0 12v3m9-9h-3M6 12H3m13 0a4 4 0 11-8 0 4 4 0 018 0z',
  card: 'M3 10h18M7 15h3M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z',
  sync: 'M4 4v5h5M20 20v-5h-5M5.1 15a7.5 7.5 0 0013.6 1.5M18.9 9A7.5 7.5 0 005.3 7.5',
  plus: 'M12 5v14M5 12h14',
  search: 'M20 20l-4.5-4.5M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  close: 'M6 6l12 12M18 6L6 18',
  back: 'M15 5l-7 7 7 7',
  chevron: 'M9 5l7 7-7 7',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  external: 'M14 5h5v5M19 5l-9 9M11 6H6a1 1 0 00-1 1v11a1 1 0 001 1h11a1 1 0 001-1v-5',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4',
  link: 'M10 14a4 4 0 005.7 0l3-3A4 4 0 0013 5.3l-1 1M14 10a4 4 0 00-5.7 0l-3 3A4 4 0 0011 18.7l1-1',
  trash: 'M5 7h14M10 11v6M14 11v6M9 7V4h6v3M6.5 7l1 13h9l1-13',
} as const;

export type IconName = keyof typeof PATHS;

export default function Icon({ name, className = 'w-4 h-4' }: { name: IconName; className?: string }) {
  return (
    <svg
      className={`shrink-0 ${className}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 3 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
