import { Outcome } from './types';

// Colors follow Argo CD's own status palette.
export const COLORS: Record<Outcome, string> = {
  fail: '#E96D76',
  error: '#C9404A',
  warn: '#F4C030',
  skip: '#8FA4B1',
  pass: '#18BE94',
};

// Most severe outcome first.
export const ORDER: Outcome[] = ['fail', 'error', 'warn', 'skip', 'pass'];
