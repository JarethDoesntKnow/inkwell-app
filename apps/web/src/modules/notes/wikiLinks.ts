export function wikiLinkPattern() {
  return /\[\[([^\]]+)\]\]/g;
}

export function parseWikiLinks(markdown: string) {
  return Array.from(markdown.matchAll(wikiLinkPattern()), match => {
    const [name, alias] = match[1].split('|').map(part => part.trim());
    return { name, alias, from: match.index, to: match.index + match[0].length };
  });
}

export function parseBacklinkNames(line: string) {
  return Array.from(line.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g), match => match[1].trim());
}

export function withoutWikiLinkSyntax(markdown: string) {
  return markdown.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_match, target, alias) => alias || target);
}
