import { createAuthRoutes } from '../kernel/auth/routes.js';
import { publicIntegrations } from '../bootstrap/integrations.js';
import { listNotifications, notificationRoutes } from '#modules/notifications';
import { goalsRoutes } from '#modules/goals';
import { createAccountBackupRoutes } from '#modules/backups';


export const authRoutes = createAuthRoutes(publicIntegrations);
authRoutes.route('/', createAccountBackupRoutes(listNotifications));
authRoutes.route('/', notificationRoutes);
authRoutes.route('/', goalsRoutes);
