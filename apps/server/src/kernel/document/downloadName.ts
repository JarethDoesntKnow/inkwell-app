export function safeFile(s: string) {
  return s.replace(/[^\p{L}\p{N} ._-]+/gu, '_').trim() || 'script';
}
