import { useEffect, useId, useRef, type ReactNode } from "react";

type SheetProps = {
  title: string;
  children: ReactNode;
  close: () => void;
  footer?: ReactNode;
};

export function Sheet({title, children, close, footer}: SheetProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby={heading} className="find-sheet"
      onCancel={close} onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div>
        <header>
          <h2 id={heading}>{title}</h2>
          <button aria-label="Close" className="find-round" onClick={close}>×</button>
        </header>
        <div className="find-scroll">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </dialog>
  );
}

const paths = {
  save: "M6 3h12a1 1 0 0 1 1 1v17l-7-5-7 5V4a1 1 0 0 1 1-1Z",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Zm-2 5.4 5 5",
  filters: "M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0m6 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0m-6 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  locate: "m3 11 18-8-8 18-2-8-8-2Z",
  flag: "M4 21V4c5-4 9 4 16 0v10c-7 4-11-4-16 0",
  stadium: "M2 21h20M4 21V7l7-4v18m0-14h6v14m0-11h3v11M7.5 9v1m0 3v1m0 3v1",
  star: "m12 2 3 6.3 7 .9-5.1 5 1.2 7-6.1-3.3-6.1 3.3 1.2-7-5.1-5 7-.9Z"
};

export function FindIcon({name, filled = false}: {name: keyof typeof paths; filled?: boolean}) {
  return (
    <svg aria-hidden="true" width="1.2em" height="1.2em" viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.85}
      strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}
