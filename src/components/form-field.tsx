import type { ComponentPropsWithoutRef, ReactElement } from 'react';

const base = 'w-full rounded-md border border-slate-200 bg-white text-sm outline-none focus:border-sky-500 dark:border-slate-700 dark:bg-slate-950';
export const fieldControl = base + ' px-3 py-2 text-slate-950 dark:text-slate-100';
export const textControl = fieldControl + ' focus:ring-2 focus:ring-sky-100 dark:focus:ring-sky-950';
export const compactControl = base + ' px-2 py-1.5';
export const captionLabel = 'mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400';

const labels = {
  standard: 'mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300',
  compact: 'mb-1 block text-sm text-slate-600 dark:text-slate-300',
  caption: captionLabel,
};

type LabelProps = { label: string; variant?: keyof typeof labels; wrapperClassName?: string };

export function FormField({ label, variant = 'standard', wrapperClassName = 'block', children }: LabelProps & { children: ReactElement }) {
  return <label className={wrapperClassName}>
    <span className={labels[variant]}>{label}</span>
    {children}
  </label>;
}

type TextFieldProps = LabelProps & Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'children' | 'value' | 'defaultValue' | 'onChange'> & {
  type?: 'text' | 'password';
  value: string;
  onValueChange: (value: string) => void;
};

export function TextField({ label, variant, wrapperClassName, onValueChange, className, ...input }: TextFieldProps) {
  const control = variant === 'compact' ? compactControl : textControl;
  return <FormField label={label} variant={variant} wrapperClassName={wrapperClassName}>
    <input {...input} className={className ? control + ' ' + className : control}
      onChange={event => onValueChange(event.currentTarget.value)} />
  </FormField>;
}
