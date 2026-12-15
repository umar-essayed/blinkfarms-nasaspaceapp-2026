'use client';

/**
 * Shared UI primitives — the only way pages should render buttons, inputs,
 * badges, alerts, and empty/loading states. Styling lives in globals.css
 * (.bf-*) on the design tokens; this file only wires semantics + states.
 */
import React from 'react';
import { AlertTriangleIcon, CheckIcon, InfoIcon } from './Icons';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  variant = 'primary',
  loading = false,
  className = '',
  children,
  disabled,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  loading?: boolean;
}) {
  return (
    <button
      type={props.type ?? 'button'}
      className={`bf-btn bf-btn-${variant} ${className}`}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && <span className="bf-spinner" aria-hidden="true" />}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  className = '',
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type={props.type ?? 'button'}
      aria-label={label}
      title={label}
      className={`bf-icon-btn ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function Badge({
  tone = 'neutral',
  children,
  className = '',
}: {
  tone?: 'neutral' | 'success' | 'info' | 'warning' | 'danger';
  children: React.ReactNode;
  className?: string;
}) {
  const toneClass = tone === 'neutral' ? '' : `bf-badge-${tone}`;
  return <span className={`bf-badge ${toneClass} ${className}`}>{children}</span>;
}

export function Alert({
  tone = 'info',
  children,
  className = '',
}: {
  tone?: 'info' | 'warning' | 'danger' | 'success';
  children: React.ReactNode;
  className?: string;
}) {
  const Icon =
    tone === 'success' ? CheckIcon : tone === 'info' ? InfoIcon : AlertTriangleIcon;
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={`bf-alert bf-alert-${tone} ${className}`}
    >
      <Icon className="w-5 h-5 shrink-0 mt-0.5" size={20} />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Honest empty state: says what is missing and what to do, invents nothing. */
export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="bf-card bf-empty" style={{ borderRadius: 24 }} role="status">
      <p className="bf-h3">{title}</p>
      {description && <p className="max-w-sm">{description}</p>}
      {action}
    </div>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`bf-skeleton ${className}`} aria-hidden="true" />;
}

/** Loading block: skeleton shape + a spoken label, never a bare spinner. */
export function LoadingState({
  label,
  className = '',
}: {
  label: string;
  className?: string;
}) {
  return (
    <div className={`space-y-3 ${className}`} role="status" aria-busy="true">
      <Skeleton className="h-6 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
      <p className="bf-caption">{label}</p>
    </div>
  );
}

/**
 * Error block with the house rule: say what happened AND what to do.
 * `detail` is the honest cause (source down, offline, session ended);
 * never render a success claim here.
 */
export function ErrorState({
  title,
  detail,
  action,
  className = '',
}: {
  title: string;
  detail?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`bf-state bf-state-error ${className}`} role="alert">
      <p className="bf-h3">{title}</p>
      {detail && <p className="bf-body-sm mt-1.5">{detail}</p>}
      {action && <div className="mt-4 flex gap-2 justify-center flex-wrap">{action}</div>}
    </div>
  );
}

/**
 * Transient confirmation toast. Announced politely, dismissible, and it
 * must only be shown for things that actually happened — a failed save
 * gets an Alert/ErrorState, not a toast. Auto-dismiss is the caller's
 * timer; `onDismiss` renders a real 44px close target.
 */
export function Toast({
  children,
  onDismiss,
  dismissLabel = 'إغلاق / Close',
}: {
  children: React.ReactNode;
  onDismiss?: () => void;
  dismissLabel?: string;
}) {
  return (
    <div className="bf-toast">
      <div className="bf-toast-inner" role="status" aria-live="polite">
        <span className="min-w-0">{children}</span>
        {onDismiss && (
          <button type="button" onClick={onDismiss} aria-label={dismissLabel}>
            ✕
          </button>
        )}
      </div>
    </div>
  );
}

export function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string | null;
  children: React.ReactNode;
}) {
  // Wire the control to its hint/error for screen readers; rendering the
  // message with an id nobody references announces nothing (r12-states).
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  const control = React.isValidElement(children)
    ? React.cloneElement(children as React.ReactElement<Record<string, unknown>>, {
        'aria-describedby':
          (children.props as Record<string, unknown>)['aria-describedby'] ?? describedBy,
        'aria-invalid':
          (children.props as Record<string, unknown>)['aria-invalid'] ??
          (error ? true : undefined),
      })
    : children;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="bf-label block">
        {label}
      </label>
      {control}
      {error ? (
        <p id={`${id}-error`} className="bf-field-error" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="bf-field-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Provenance line under any figure: source + observation/retrieval time.
 * Renders only what it is given; missing parts are omitted, never filled in.
 */
export function SourceLine({
  source,
  observedAt,
  retrievedAt,
  lang = 'ar',
}: {
  source?: string | null;
  observedAt?: string | null;
  retrievedAt?: string | null;
  lang?: 'ar' | 'en';
}) {
  // Labels stay in page direction; every value (source name, date, time)
  // is isolated LTR so RTL text never reorders it.
  const parts: React.ReactNode[] = [];
  const part = (label: string, value: string) => (
    <span key={label}>
      {label}:{' '}
      <span dir="ltr" className="bf-num">
        {value}
      </span>
    </span>
  );
  if (source) parts.push(part(lang === 'ar' ? 'المصدر' : 'Source', source));
  if (observedAt)
    parts.push(part(lang === 'ar' ? 'تاريخ الرصد' : 'Observed', observedAt));
  if (retrievedAt)
    parts.push(part(lang === 'ar' ? 'وقت الجلب' : 'Retrieved', retrievedAt));
  if (parts.length === 0) return null;
  return (
    <p className="bf-caption">
      {parts.map((p, i) => (
        <React.Fragment key={i}>
          {i > 0 && ' · '}
          {p}
        </React.Fragment>
      ))}
    </p>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="bf-h1">{title}</h1>
        {description && <p className="bf-body-sm mt-1.5">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}
