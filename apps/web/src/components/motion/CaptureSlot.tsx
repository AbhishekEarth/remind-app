'use client';

import type { ReactNode } from 'react';

interface CaptureSlotProps {
  children: ReactNode;
  isListening: boolean;
}

/**
 * Isolated motion boundary for web capture animations.
 * Swap custom web animation components here later without touching state or sync logic.
 */
export function CaptureSlot({ children, isListening }: CaptureSlotProps) {
  return (
    <div
      data-listening={isListening ? 'true' : 'false'}
      className="relative flex flex-col items-center justify-center transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]"
    >
      {children}
    </div>
  );
}
