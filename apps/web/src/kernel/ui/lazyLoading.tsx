import { Suspense, useLayoutEffect, type ReactNode } from 'react';

let pending = 0;
const listeners = new Set<() => void>();

export const isLazyLoading = () => pending > 0;

export function subscribeLazyLoading(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function beginLazyLoading() {
  if (++pending === 1) listeners.forEach(listener => listener());
  return () => {
    if (--pending === 0) listeners.forEach(listener => listener());
  };
}

export function LoadingFallback({ children, lockEditor }: { children: ReactNode; lockEditor: boolean }) {
  useLayoutEffect(() => lockEditor ? beginLazyLoading() : undefined, [lockEditor]);
  return children;
}

export function LazySuspense({ fallback, children, lockEditor = false }: { fallback: ReactNode; children: ReactNode; lockEditor?: boolean }) {
  return <Suspense fallback={<LoadingFallback lockEditor={lockEditor}>{fallback}</LoadingFallback>}>{children}</Suspense>;
}
