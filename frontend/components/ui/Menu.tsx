'use client';

import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import Icon from './Icon';

export interface MenuItem {
  label: string;
  hint?: string;
  dot?: string;
  danger?: boolean;
  checked?: boolean;
  onSelect: () => void;
}

/** Fixed positioning, so scrolling and clipped containers can't cut it off. */
export default function Menu({ label, groups }: { label: string; groups: Array<{ title?: string; items: MenuItem[] }> }) {
  const [pos, setPos] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const open = pos !== null;

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus();
    const onPointer = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !button.current?.contains(t)) setPos(null);
    };
    const close = () => setPos(null);
    document.addEventListener('pointerdown', onPointer);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const toggle = () => {
    if (open) return setPos(null);
    const r = button.current!.getBoundingClientRect();
    const right = Math.max(8, window.innerWidth - r.right);
    const up = window.innerHeight - r.bottom < 330 && r.top > 330;
    setPos(up ? { bottom: window.innerHeight - r.top + 4, right } : { top: r.bottom + 4, right });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const items = [...(panel.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      setPos(null);
      button.current?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (e.key === 'Tab') setPos(null);
  };

  return (
    <>
      <button
        ref={button}
        onClick={toggle}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className={clsx('grid place-items-center w-9 h-9 rounded-lg text-zinc-500 hover:text-zinc-100 hover:bg-surface-elevated transition-colors', open && 'bg-surface-elevated text-zinc-100')}
      >
        <Icon name="more" className="w-5 h-5" />
      </button>
      {open && (
        <div
          ref={panel}
          role="menu"
          onKeyDown={onKeyDown}
          style={pos}
          className="fixed z-50 w-60 py-1.5 rounded-xl bg-surface-elevated border border-zinc-700 shadow-2xl animate-[fadeIn_.1s_ease-out]"
        >
          {groups.map((g, gi) => (
            <div key={gi} className={clsx(gi > 0 && 'mt-1.5 pt-1.5 border-t border-surface-border')}>
              {g.title && <p className="px-3.5 py-1 text-xs text-zinc-500">{g.title}</p>}
              {g.items.map((it) => (
                <button
                  key={it.label}
                  role="menuitem"
                  onClick={() => {
                    setPos(null);
                    it.onSelect();
                  }}
                  className={clsx(
                    'w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-sm hover:bg-white/5 focus:bg-white/5 focus:outline-none',
                    it.danger ? 'text-red-300' : 'text-zinc-200'
                  )}
                >
                  {it.dot && <span className="w-2 h-2 rounded-full shrink-0" style={{ background: it.dot }} />}
                  <span className="flex-1 min-w-0">
                    {it.label}
                    {it.hint && <span className="block text-xs text-zinc-500">{it.hint}</span>}
                  </span>
                  {it.checked && <Icon name="check" className="w-4 h-4 text-zinc-400" />}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
