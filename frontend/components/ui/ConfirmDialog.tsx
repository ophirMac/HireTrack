'use client';

import { useEffect, useRef } from 'react';

/** Native <dialog>: focus trap, Escape and backdrop come from the browser. */
export default function ConfirmDialog({
  title,
  body,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  body: React.ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current.close()}
      className="card w-[calc(100%-2rem)] max-w-sm p-0 text-zinc-100 backdrop:bg-black/60"
    >
      <div className="p-6">
        <h2 className="text-lg font-semibold">{title}</h2>
        <div className="text-sm text-zinc-400 mt-2 mb-6">{body}</div>
        <div className="flex justify-end gap-2">
          <button className="btn-quiet" onClick={() => ref.current?.close()}>Cancel</button>
          <button
            className="btn-danger"
            onClick={() => {
              ref.current?.close();
              onConfirm();
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
