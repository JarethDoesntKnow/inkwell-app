/** Match registered public pages after collapsing redundant path separators. */
export function publicPathParams(pattern: string, pathname: string) {
  if (!pathname.startsWith('/')) return;
  const parts = pattern.slice(1).split('/');
  const values = pathname.split('/').filter(Boolean);
  if (parts.length !== values.length ||
      !parts.every((part, i) => part.startsWith(':') || part === values[i])) return;
  return Object.fromEntries(parts.flatMap((part, i) => part.startsWith(':') ? [[part.slice(1), values[i]]] : []));
}
