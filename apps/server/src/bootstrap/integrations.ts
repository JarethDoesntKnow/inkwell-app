import { getIntegrations } from '../db.js';
import { speechCapability } from '#modules/read-aloud';
import { callCapability } from '#modules/calls';

/** Public (non-secret) view of the integrations for the client. */
export function publicIntegrations() {
  const i = getIntegrations();
  return {
    registration: i.registration,
    tts: speechCapability(i.tts),
    translate: { kind: i.translate.kind, configured: i.translate.kind !== 'none' && !!i.translate.url },
    video: callCapability(i.video),
    backup: { enabled: i.backup.enabled, intervalHours: i.backup.intervalHours, webdav: !!i.backup.webdav.url, s3: !!i.backup.s3.endpoint && !!i.backup.s3.bucket },
  };
}
