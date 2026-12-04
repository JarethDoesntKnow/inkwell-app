export function navigate(path: string) {
  history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export const onAdminPage = () => location.pathname.startsWith('/admin');
