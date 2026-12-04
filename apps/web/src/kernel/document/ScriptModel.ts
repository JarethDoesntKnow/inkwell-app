import type { Doc } from 'yjs';
import { ydocToScript } from '@inkwell/shared/kernel';
import { type ScriptDoc } from '@inkwell/shared/kernel';

export class ScriptModel {
  private cached: ScriptDoc | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();

  constructor(private readonly ydoc: Doc) {}

  invalidate() {
    this.cached = null;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      for (const listener of this.listeners) listener();
    }, 250);
  }

  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  get script(): ScriptDoc {
    return this.cached ??= ydocToScript(this.ydoc);
  }
}
