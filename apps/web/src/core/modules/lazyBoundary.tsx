import { LoadingFallback } from '../../kernel/ui/lazyLoading.js';
import { Component, useLayoutEffect, useReducer, type ComponentType, type ReactNode } from 'react';
import { extractFailedChunkUrl, isChunkLoader, retryChunk } from '../../kernel/ui/retryChunk.js';

export type LoadSpec = { load(): Promise<{ default: ComponentType<any> }> };

type Module = Awaited<ReturnType<LoadSpec['load']>>;
type Entry = { pending: Promise<void>; module?: Module; failure?: { error: unknown } };
const cached = new WeakMap<LoadSpec, Entry>();
const failedImports = new WeakMap<LoadSpec, string>();

/** Clear the load result for a spec (used on Retry and in tests). */
export function evictLazyCache(spec: LoadSpec) {
  cached.delete(spec);
}

function loadComponent(spec: LoadSpec) {
  const existing = cached.get(spec);
  if (existing) return existing;
  const entry: Entry = {
    pending: Promise.resolve().then(async () => {
      if (import.meta.env.PROD || isChunkLoader(spec.load)) return spec.load();
      const failed = failedImports.get(spec);
      if (!failed) return spec.load();
      const result = await retryChunk(new URL(failed, location.href));
      failedImports.delete(spec);
      return result as Module;
    }).then(module => {
      entry.module = module;
    }, error => {
      if (!import.meta.env.PROD && !isChunkLoader(spec.load)) {
        const url = extractFailedChunkUrl(error);
        if (url) failedImports.set(spec, url);
      }
      entry.failure = { error };
    }),
  };
  cached.set(spec, entry);
  return entry;
}

function Loaded({ spec, props, loading, lockEditor }: {
  spec: LoadSpec; props: Record<string, unknown>; loading: ReactNode; lockEditor: boolean;
}) {
  const entry = loadComponent(spec);
  const [, refresh] = useReducer(previous => previous + 1, 0);
  const loadingModule = !entry.module && !entry.failure;
  useLayoutEffect(() => {
    if (!loadingModule) return;
    let active = true;
    void entry.pending.then(() => { if (active) refresh(); });
    return () => { active = false; };
  }, [entry, loadingModule]);
  if (entry.failure) throw entry.failure.error;
  const C = entry.module?.default;
  return C ? <C {...props} /> : <LoadingFallback lockEditor={lockEditor}>{loading}</LoadingFallback>;
}

interface BoundaryProps {
  spec: LoadSpec;
  loading: ReactNode;
  errorFallback: (onRetry: () => void) => ReactNode;
  props: Record<string, unknown>;
  lockEditor: boolean;
  lockOnRetry: boolean;
}

class ChunkErrorBoundary extends Component<BoundaryProps, { failed: boolean; attempt: number }> {
  state = { failed: false, attempt: 0 };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) {
    console.error('lazy module failed', error);
  }
  render() {
    if (this.state.failed) {
      return this.props.errorFallback(() => {
        cached.delete(this.props.spec);
        this.setState(s => ({ failed: false, attempt: s.attempt + 1 }));
      });
    }
    return <Loaded key={this.state.attempt} spec={this.props.spec} props={this.props.props} loading={this.props.loading}
      lockEditor={this.props.lockEditor || (this.state.attempt > 0 && this.props.lockOnRetry)} />;
  }
}

/**
 * Single central lazy-chunk boundary shared by App, public hosts, and workspace hosts.
 * Contains load errors, evicts the rejected load on Retry, and retries
 * failed browser dynamic-import URLs via `retryChunk` / `chunkLoader`.
 */
export function LazyChunkBoundary({ spec, loading, errorFallback, props = {}, lockEditor = false, lockOnRetry = false }: {
  spec: LoadSpec;
  loading: ReactNode;
  errorFallback: (onRetry: () => void) => ReactNode;
  props?: Record<string, unknown>;
  lockEditor?: boolean;
  lockOnRetry?: boolean;
}) {
  return <ChunkErrorBoundary spec={spec} loading={loading} errorFallback={errorFallback} props={props}
    lockEditor={lockEditor} lockOnRetry={lockOnRetry} />;
}
