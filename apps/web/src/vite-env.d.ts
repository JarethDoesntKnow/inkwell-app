/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />
declare module 'nspell' {
  interface NSpell { correct(w: string): boolean; suggest(w: string): string[]; add(w: string): void }
  export default function nspell(aff: string, dic: string): NSpell;
}
