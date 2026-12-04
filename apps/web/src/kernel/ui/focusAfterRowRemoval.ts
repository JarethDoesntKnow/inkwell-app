/** Move focus before removing a row, unless the user already moved elsewhere. */
export function focusAfterRowRemoval(
  control: HTMLElement, rowSelector: string, controlSelector: string, fallback: HTMLElement | null,
) {
  const row = control.closest(rowSelector);
  if (!row?.parentElement || !row.contains(document.activeElement)) return;
  const rows = Array.from(row.parentElement.children).filter(item => item.matches(rowSelector));
  const index = rows.indexOf(row);
  const candidates = [...rows.slice(index + 1), ...rows.slice(0, index).reverse()];
  for (const candidate of candidates) {
    const next = candidate.querySelector<HTMLElement>(controlSelector);
    next?.focus();
    if (next && document.activeElement === next) return;
  }
  fallback?.focus();
}
