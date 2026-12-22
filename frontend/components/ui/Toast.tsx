'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import Icon from './Icon';

interface ToastState {
  id: number;
  message: string;
  error?: boolean;
  undo?: () => Promise<unknown> | void;
}
type Show = (message: string, opts?: { error?: boolean; undo?: ToastState['undo'] }) => void;

const ToastContext = createContext<Show>(() => {});
export const useToast = (): Show => useContext(ToastContext);
export const errorText = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong. Try again.');

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const nextId = useRef(0);
  const show = useCallback<Show>((message, opts) => setToast({ id: ++nextId.current, message, ...opts }), []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.undo ? 9_000 : 4_500);
    return () => clearTimeout(t);
  }, [toast]);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div aria-live="polite" className="fixed z-[70] inset-x-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] md:bottom-6 flex justify-center pointer-events-none">
        {toast && (
          <div
            key={toast.id}
            className={`pointer-events-auto flex items-center gap-3 max-w-lg pl-4 pr-2 py-2 rounded-xl border shadow-2xl text-sm bg-zinc-800 animate-[fadeIn_.15s_ease-out] ${
              toast.error ? 'border-red-400/40 text-red-200' : 'border-zinc-700 text-zinc-100'
            }`}
          >
            <span className="min-w-0 break-words py-1">{toast.message}</span>
            {toast.undo && (
              <button
                className="shrink-0 px-2 py-1 rounded-md font-semibold text-brand-hover hover:bg-white/5"
                onClick={async () => {
                  const undo = toast.undo!;
                  setToast(null);
                  try {
                    await undo();
                  } catch (err) {
                    show(errorText(err), { error: true });
                  }
                }}
              >
                Undo
              </button>
            )}
            <button className="shrink-0 p-1.5 rounded-md text-zinc-500 hover:text-zinc-200" onClick={() => setToast(null)} aria-label="Dismiss">
              <Icon name="close" className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}
