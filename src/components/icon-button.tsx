import type { ComponentPropsWithoutRef } from 'react';
import type { LucideIcon } from 'lucide-react';

type IconButtonProps = Omit<ComponentPropsWithoutRef<'button'>, 'children' | 'aria-label'> & {
  label: string;
  icon: LucideIcon;
  size?: number;
};

export function IconButton({ label, icon: Icon, size = 16, title = label, type = 'button', ...button }: IconButtonProps) {
  return <button {...button} type={type} aria-label={label} title={title}>
    <Icon size={size} aria-hidden />
  </button>;
}
