import { createPortal } from 'react-dom';
import { useNotifications } from './useNotifications.js';

export default function NotificationRibbon() {
  const { notificationButton, notificationMenu } = useNotifications();
  return <>{notificationButton}{notificationMenu && createPortal(notificationMenu, document.body)}</>;
}
