import type { ReactNode } from 'react';

type Color = 'green' | 'gray' | 'blue' | 'amber' | 'red';

const colors: Record<Color, string> = {
  green: 'bg-green-50 text-green-700 ring-green-600/20',
  gray: 'bg-gray-50 text-gray-600 ring-gray-500/10',
  blue: 'bg-blue-50 text-blue-700 ring-blue-700/10',
  amber: 'bg-amber-50 text-amber-700 ring-amber-600/20',
  red: 'bg-red-50 text-red-700 ring-red-600/10',
};

interface BadgeProps {
  color?: Color;
  children: ReactNode;
}

export function Badge({ color = 'gray', children }: BadgeProps) {
  return (
    <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${colors[color]}`}>
      {children}
    </span>
  );
}
