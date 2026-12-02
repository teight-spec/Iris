import React, {useLayoutEffect, useRef} from 'react';

const ICON_PATHS: Record<string, React.ReactNode> = {
  layers: <path d="m3 10 9-5 9 5-9 5zM4 14l8 4 8-4" />,
  memory: (
    <>
      <path d="M6 4h12v17l-6-4-6 4z" />
      <path d="M9 8h6M9 11h4" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="12" rx="3" />
      <path d="M6 10v2a6 6 0 0 0 12 0v-2M12 18v4M8 22h8" />
    </>
  ),
  chat: (
    <>
      <path d="M4 4h16v12H9l-5 4z" />
      <path d="M8 8h8M8 12h5" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  send: (
    <>
      <path d="m4 11 16-7-6 16-3-7z" />
      <path d="m11 13 9-9" />
    </>
  ),
  close: <path d="m6 6 12 12M6 18 18 6" />,
  settings: (
    <>
      <path d="M5 6h14M5 12h14M5 18h14" />
      <path d="M9 3v6M15 9v6M9 15v6" />
    </>
  ),
  file: <path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6" />,
  attach: <path d="m8 12 7-7a3 3 0 0 1 4 4L9 19a5 5 0 0 1-7-7L13 2M6 14l9-9" />,
  arrow: <path d="M5 12h14m-6-6 6 6-6 6" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  room: <path d="M3 5h11v9H7l-4 3zM14 9h7v11l-4-3h-7v-3" />,
  check: <path d="m5 12 4 4L19 6" />,
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  edit: <path d="m4 16 12-12 4 4L8 20H4zM13 7l4 4" />,
  chevron: <path d="m9 5 7 7-7 7" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 6v6l4 2" />
    </>
  ),
  spark: <path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z" />,
};

export function Icon({name, size = 19}: {name: string; size?: number}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICON_PATHS[name] ?? ICON_PATHS.spark}
    </svg>
  );
}

const IRIS_PETALS = ['#5b457b', '#735c96', '#9a83b4', '#b7a7d0', '#85749f', '#645583'];

export function Avatar({name = 'Iris', seed = 0, size = 32}: {name?: string; seed?: number; size?: number}) {
  const iconSize = size * 0.72;
  return (
    <span className={'avatar a' + (seed % 7)} style={{width: size, height: size}} aria-hidden="true">
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {seed === 0 ? (
          <>
            <circle cx="12" cy="12" r="10.55" fill="#ede8f6" stroke="#c2b4d2" strokeWidth=".55" />
            {IRIS_PETALS.map((color, i) => (
              <path
                key={color}
                d="M12 2.6C17.1 2.5 21.2 6.5 21.4 11.7L15.4 9.1 11.3 8.55 7.35 4Z"
                transform={`rotate(${i * 60} 12 12)`}
                fill={color}
                stroke="#fcfafb"
                strokeWidth=".25"
              />
            ))}
            <path
              d="m12 8.55 3 1.73v3.44l-3 1.73-3-1.73v-3.44z"
              fill="#fffcff"
              stroke="#b9a9cd"
              strokeWidth=".3"
            />
          </>
        ) : seed % 3 === 1 ? (
          <>
            <circle cx="12" cy="12" r="8" />
            <path d="m12 5 7 7-7 7-7-7zM12 9v6M9 12h6" />
          </>
        ) : seed % 3 === 2 ? (
          <>
            <path d="m12 3 9 16H3z" />
            <path d="m8 15 4-7 4 7M8 16h8" />
          </>
        ) : (
          <>
            <rect x="4" y="4" width="16" height="16" rx="5" />
            <path d="m12 4 8 8-8 8-8-8z" />
            <circle cx="12" cy="12" r="2" />
          </>
        )}
      </svg>
      <span className="sr">{name}</span>
    </span>
  );
}

export function Dialog({
  title,
  close,
  children,
  wide = false,
  busy = false,
  className = '',
}: {
  title: string;
  close: () => void;
  children: React.ReactNode;
  wide?: boolean;
  busy?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const trigger = useRef(document.activeElement as HTMLElement | null);

  useLayoutEffect(() => {
    const modal = ref.current;
    modal?.showModal();
    return () => {
      if (modal?.open) modal.close();
      if (trigger.current?.isConnected) {
        trigger.current.focus();
      } else {
        (document.querySelector('[aria-label="设置"]') as HTMLElement | null)?.focus();
      }
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={[wide ? 'wide' : '', className].filter(Boolean).join(' ')}
      onCancel={e => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button
          type="button"
          className="icon"
          disabled={busy}
          aria-label={'关闭' + title}
          onClick={close}
        >
          <Icon name="close" />
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function ErrorText({children}: {children?: React.ReactNode}) {
  return children ? (
    <p className="error" role="alert">
      {children}
    </p>
  ) : null;
}
