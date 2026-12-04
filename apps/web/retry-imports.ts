import { parse } from '@babel/parser';
import type { Plugin } from 'vite';

// Keep Rolldown's namespace mapping and Vite's preload wrapper around each
// import. Only replace the native import at the point that fetches the chunk.
export function retryImports(): Plugin {
  return {
    name: 'inkwell:retry-imports',
    enforce: 'post',
    apply: 'build',
    renderChunk: {
      order: 'post',
      handler(code) {
        if (!code.includes('import(')) return;
        const imports: { start: number; end: number; specifier: string }[] = [];
        const ast = parse(code, { sourceType: 'module', createImportExpressions: true });
        function visit(node: unknown) {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node)) { node.forEach(visit); return; }
          const value = node as Record<string, unknown>;
          if (!value.type) return;
          if (value.type === 'ImportExpression') {
            const source = value.source as {
              type: string; value?: string; quasis?: { value: { cooked: string } }[];
            };
            const specifier = source.type === 'StringLiteral' ? source.value
              : source.quasis?.length === 1 ? source.quasis[0].value.cooked : undefined;
            if (specifier?.startsWith('./')) {
              imports.push({ start: value.start as number, end: value.end as number, specifier });
            }
          }
          for (const child of Object.values(value)) visit(child);
        }
        visit(ast.program);
        if (!imports.length) return;
        const loader = '__inkwellImportWithRetry';
        for (const { start, end, specifier } of imports.sort((a, b) => b.start - a.start)) {
          code = code.slice(0, start) + loader + '(' + JSON.stringify(specifier) + ', () => ' + code.slice(start, end) + ')' + code.slice(end);
        }
        return {
          code: `const ${loader} = (() => {
  const urls = new Map();
  let sequence = 0;
  return (path, load) => {
    const original = new URL(path, import.meta.url).href;
    const url = urls.get(original) ?? original;
    return (url === original ? load() : import(url)).catch(error => {
      if ((urls.get(original) ?? original) === url) {
        const next = new URL(original);
        next.searchParams.set('retry', Date.now() + '-' + ++sequence);
        urls.set(original, next.href);
      }
      throw error;
    });
  };
})();\n` + code,
          map: null,
        };
      },
    },
  };
}
