export function publicFields<const K extends string>(labels: Record<K, string | { labels: readonly string[] }>) {
  const keys = Object.keys(labels) as K[];
  return {
    labels: [...new Set(keys.flatMap(key => {
      const label = labels[key];
      return typeof label === 'string' ? (label ? [label] : []) : label.labels;
    }))],
    pick<T extends Record<K, unknown>>(record: T): Pick<T, K> {
      return Object.fromEntries(keys.map(key => [key, record[key]])) as Pick<T, K>;
    },
  };
}

export const publicProjectFields = publicFields({ name: 'the project name' });
export const publicDocumentFields = publicFields({ name: 'the document name' });

export function shareDisclosure(fields: { labels: readonly string[] }, hasDocument: boolean) {
  const names = [
    ...publicProjectFields.labels, ...(hasDocument ? publicDocumentFields.labels : []), ...fields.labels,
  ];
  return `The live link shows ${new Intl.ListFormat('en').format(names)}.`;
}
