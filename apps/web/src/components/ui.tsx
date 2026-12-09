import { ChevronDown, X } from 'lucide-react';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { cn } from '../lib/cn';

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------
export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
  size?: 'xs' | 'sm' | 'md' | 'lg';
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    { className, variant = 'primary', size = 'md', type = 'button', ...props },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          'inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-md)] font-medium transition-colors duration-100 disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none whitespace-nowrap active:brightness-95',
          variant === 'primary' &&
            'border border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-accent-ink)] hover:border-[var(--color-accent-hover)] hover:bg-[var(--color-accent-hover)]',
          variant === 'secondary' &&
            'border border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-ink)] hover:border-[var(--color-rule-2)] hover:bg-[var(--color-paper-3)]',
          variant === 'outline' &&
            'border border-[var(--color-rule-2)] bg-[var(--color-surface)] text-[var(--color-ink)] hover:border-[var(--color-muted)] hover:bg-[var(--color-paper-2)]',
          variant === 'ghost' &&
            'border border-transparent text-[var(--color-ink-2)] hover:bg-[var(--color-paper-2)] hover:text-[var(--color-ink)]',
          variant === 'danger' &&
            'border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)] hover:border-[var(--color-danger)] hover:bg-[var(--color-danger)] hover:text-[var(--color-accent-ink)]',
          size === 'xs' && 'h-[26px] px-2 text-xs',
          size === 'sm' && 'h-8 px-2.5 text-xs',
          size === 'md' && 'h-9 px-3 text-[13px]',
          size === 'lg' && 'h-10 px-4 text-[13px]',
          className,
        )}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

// ---------------------------------------------------------------------------
// Card (Architectural 1px hairline panel — never border + heavy shadow)
// ---------------------------------------------------------------------------
export function Card({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'rounded-[var(--radius-lg)] border border-[var(--color-rule)] bg-[var(--color-surface)]',
        className,
      )}
      {...props}
    />
  );
}

// ---------------------------------------------------------------------------
// Badge (Compact architectural rectangular tag — sentence case, untracked)
// ---------------------------------------------------------------------------
export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?:
    | 'neutral'
    | 'emerald'
    | 'amber'
    | 'rose'
    | 'slate'
    | 'indigo'
    | 'sky'
    | 'cobalt';
}

export function Badge({
  className,
  tone = 'neutral',
  ...props
}: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap',
        tone === 'neutral' &&
          'border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-ink-2)]',
        tone === 'emerald' &&
          'border-[var(--color-deal-border)] bg-[var(--color-deal-bg)] text-[var(--color-deal)]',
        tone === 'amber' &&
          'border-[var(--color-warn-border)] bg-[var(--color-warn-bg)] text-[var(--color-warn)]',
        tone === 'rose' &&
          'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]',
        tone === 'slate' &&
          'border-[var(--color-graphite)] bg-[var(--color-graphite)] text-[var(--color-graphite-ink)]',
        tone === 'indigo' &&
          'border-[var(--color-discovery-border)] bg-[var(--color-discovery-bg)] text-[var(--color-discovery)]',
        tone === 'sky' &&
          'border-[var(--color-info-border)] bg-[var(--color-info-bg)] text-[var(--color-info)]',
        tone === 'cobalt' &&
          'border-[var(--color-accent-border)] bg-[var(--color-accent-wash)] text-[var(--color-accent)]',
        className,
      )}
      {...props}
    />
  );
}

// ---------------------------------------------------------------------------
// Input & Textarea
// ---------------------------------------------------------------------------
export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    className={cn(
      'h-8 w-full rounded-[var(--radius-md)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] px-2.5 text-[13px] text-[var(--color-ink)] placeholder:text-[var(--color-subtle)] transition-colors duration-100 focus:border-[var(--color-accent)] focus:outline-none disabled:bg-[var(--color-paper-2)] disabled:opacity-60',
      className,
    )}
    {...props}
  />
));
Input.displayName = 'Input';

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'w-full rounded-[var(--radius-md)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] px-3 py-2 text-[13px] leading-relaxed text-[var(--color-ink)] placeholder:text-[var(--color-subtle)] transition-colors duration-100 focus:border-[var(--color-accent)] focus:outline-none disabled:bg-[var(--color-paper-2)] disabled:opacity-60',
      className,
    )}
    {...props}
  />
));
Textarea.displayName = 'Textarea';

// ---------------------------------------------------------------------------
// Switch
// ---------------------------------------------------------------------------
export function Switch({
  checked,
  onCheckedChange,
  disabled,
  ariaLabel,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'relative inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-100 disabled:opacity-50',
        checked
          ? 'border-[var(--color-accent)] bg-[var(--color-accent)]'
          : 'border-[var(--color-rule-2)] bg-[var(--color-paper-3)]',
      )}
    >
      <span
        className={cn(
          'pointer-events-none block h-3.5 w-3.5 rounded-full bg-[var(--color-surface)] transition-transform duration-100',
          checked ? 'translate-x-[15px]' : 'translate-x-[1px]',
        )}
      />
    </button>
  );
}

// ---------------------------------------------------------------------------
// ScoreMeter (Compact horizontal tabular score + bar for high-density rows)
// ---------------------------------------------------------------------------
export function ScoreMeter({
  score,
  label,
  compact = false,
  className,
}: {
  score: number | null | undefined;
  label?: string;
  compact?: boolean;
  className?: string;
}) {
  const numeric =
    score !== null && score !== undefined
      ? Math.max(0, Math.min(100, Math.round(score)))
      : null;

  const barTone =
    numeric === null
      ? 'bg-[var(--color-rule-2)]'
      : numeric >= 85
        ? 'bg-[var(--color-deal)]'
        : numeric >= 70
          ? 'bg-[var(--color-accent)]'
          : numeric >= 55
            ? 'bg-[var(--color-warn)]'
            : 'bg-[var(--color-danger)]';

  const textTone =
    numeric === null
      ? 'text-[var(--color-muted)]'
      : numeric >= 85
        ? 'text-[var(--color-deal)]'
        : numeric >= 70
          ? 'text-[var(--color-accent)]'
          : numeric >= 55
            ? 'text-[var(--color-warn)]'
            : 'text-[var(--color-danger)]';

  return (
    <div
      className={cn(
        'inline-flex flex-col gap-1',
        compact ? 'w-14' : 'w-20',
        className,
      )}
    >
      <div className="flex items-baseline justify-between gap-1">
        {label && (
          <span className="text-[10px] font-medium text-[var(--color-muted)]">
            {label}
          </span>
        )}
        <span
          className={cn(
            'font-mono-num font-semibold leading-none',
            compact ? 'text-[13px]' : 'text-sm',
            !label && 'ml-auto',
            textTone,
          )}
        >
          {numeric !== null ? numeric : '—'}
        </span>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-[2px] bg-[var(--color-paper-3)]">
        <div
          className={cn('h-full rounded-[2px]', barTone)}
          style={{ width: `${numeric ?? 0}%` }}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ScoreRing (Kept exported for compatibility — upgraded to OKLCH tokens)
// ---------------------------------------------------------------------------
export function ScoreRing({
  score,
  size = 44,
  label,
}: {
  score: number | null | undefined;
  size?: number;
  label?: string;
}) {
  const numeric =
    score !== null && score !== undefined
      ? Math.max(0, Math.min(100, Math.round(score)))
      : null;
  const strokeWidth = size >= 50 ? 4 : 3;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const progress = numeric !== null ? (numeric / 100) * circumference : 0;

  const strokeColor =
    numeric === null
      ? 'var(--color-rule-2)'
      : numeric >= 85
        ? 'var(--color-deal)'
        : numeric >= 70
          ? 'var(--color-accent)'
          : numeric >= 55
            ? 'var(--color-warn)'
            : 'var(--color-danger)';

  return (
    <div className="inline-flex flex-col items-center gap-0.5">
      <div
        className="relative inline-flex items-center justify-center"
        style={{ width: size, height: size }}
      >
        <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--color-paper-3)"
            strokeWidth={strokeWidth}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeDasharray={circumference}
            strokeDashoffset={circumference - progress}
            strokeLinecap="round"
          />
        </svg>
        <span
          className={cn(
            'font-mono-num absolute font-semibold text-[var(--color-ink)]',
            size >= 50 ? 'text-xs' : 'text-[11px]',
          )}
        >
          {numeric !== null ? numeric : '—'}
        </span>
      </div>
      {label && (
        <span className="text-[10px] font-medium text-[var(--color-muted)]">
          {label}
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dialog (Modal)
// ---------------------------------------------------------------------------
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  maxWidthClass = 'max-w-lg',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  maxWidthClass?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-[var(--color-scrim)] backdrop-blur-[1px]"
        onClick={onClose}
      />
      <div
        className={cn(
          'relative z-10 w-full rounded-[var(--radius-lg)] bg-[var(--color-surface)] p-4 [box-shadow:var(--shadow-modal)]',
          maxWidthClass,
        )}
      >
        <div className="mb-3.5 flex items-start justify-between gap-4 border-b border-[var(--color-rule)] pb-3">
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold text-[var(--color-ink)]">
              {title}
            </h3>
            {description && (
              <p className="mt-0.5 truncate text-xs text-[var(--color-muted)]">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-[var(--radius-sm)] p-1 text-[var(--color-muted)] transition-colors duration-100 hover:bg-[var(--color-paper-2)] hover:text-[var(--color-ink)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Drawer (Right Slide-over)
// ---------------------------------------------------------------------------
export function Drawer({
  open,
  onClose,
  title,
  description,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-[var(--color-scrim)] backdrop-blur-[1px]"
        onClick={onClose}
      />
      <div className="relative z-10 flex h-full w-full max-w-xl flex-col border-l border-[var(--color-rule-2)] bg-[var(--color-surface)] [box-shadow:var(--shadow-modal)]">
        <div className="flex items-start justify-between gap-4 border-b border-[var(--color-rule)] bg-[var(--color-paper-2)] px-5 py-3.5">
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold text-[var(--color-ink)]">
              {title}
            </h3>
            {description && (
              <p className="mt-0.5 text-xs text-[var(--color-muted)]">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="rounded-[var(--radius-sm)] p-1 text-[var(--color-muted)] transition-colors duration-100 hover:bg-[var(--color-paper-3)] hover:text-[var(--color-ink)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Popover
// ---------------------------------------------------------------------------
export function Popover({
  trigger,
  open,
  onOpenChange,
  children,
  align = 'right',
}: {
  trigger: React.ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
  align?: 'left' | 'right';
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onOpenChange(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onOpenChange]);

  return (
    <div ref={ref} className="relative inline-block">
      <div onClick={() => onOpenChange(!open)}>{trigger}</div>
      {open && (
        <div
          className={cn(
            'absolute top-full z-40 mt-1.5 w-80 rounded-[var(--radius-lg)] bg-[var(--color-surface)] p-3.5 [box-shadow:var(--shadow-popover)]',
            align === 'right' ? 'right-0' : 'left-0',
          )}
        >
          {children}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Accordion
// ---------------------------------------------------------------------------
export function Accordion({
  title,
  subtitle,
  defaultOpen = false,
  children,
}: {
  title: string;
  subtitle?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-[var(--radius-lg)] border border-[var(--color-rule)] bg-[var(--color-surface)]">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors duration-100 hover:bg-[var(--color-paper-2)] cursor-pointer"
      >
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[var(--color-ink)]">
            {title}
          </div>
          {subtitle && (
            <div className="text-xs text-[var(--color-muted)]">{subtitle}</div>
          )}
        </div>
        <ChevronDown
          className={cn(
            'h-4 w-4 shrink-0 text-[var(--color-muted)] transition-transform duration-150',
            open && 'rotate-180',
          )}
        />
      </button>
      {open && (
        <div className="border-t border-[var(--color-rule)] px-4 py-3">
          {children}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toast Context
// ---------------------------------------------------------------------------
interface ToastItem {
  id: number;
  title: string;
  description?: string;
  tone?: 'default' | 'success' | 'error';
}

interface ToastContextValue {
  pushToast: (toast: Omit<ToastItem, 'id'>) => void;
}

const ToastContext = createContext<ToastContextValue>({
  pushToast: () => {},
});

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((toast: Omit<ToastItem, 'id'>) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={cn(
              'pointer-events-auto w-80 rounded-[var(--radius-lg)] border px-3.5 py-2.5 [box-shadow:var(--shadow-popover)]',
              t.tone === 'error'
                ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
                : t.tone === 'success'
                  ? 'border-[var(--color-deal-border)] bg-[var(--color-deal-bg)] text-[var(--color-deal)]'
                  : 'border-[var(--color-rule-2)] bg-[var(--color-surface)] text-[var(--color-ink)]',
            )}
          >
            <div className="text-[13px] font-medium">{t.title}</div>
            {t.description && (
              <div className="mt-0.5 text-xs opacity-85">{t.description}</div>
            )}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
