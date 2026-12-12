'use client';

import type { ReactNode } from 'react';
import { AnimateUIProvider } from '@animate-ui/react/provider';
import { ReducedMotionConfig } from '@animate-ui/react/utils/motion';

export function Providers({ children }: { children: ReactNode }) {
  return (
    <AnimateUIProvider tempo={0.85}>
      <ReducedMotionConfig>{children}</ReducedMotionConfig>
    </AnimateUIProvider>
  );
}
