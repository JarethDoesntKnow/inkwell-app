import type { Integrations } from '../../config.js';

export function callCapability(video: Integrations['video']) {
  return { kind: video.kind, configured: video.kind !== 'none' && !!video.url, url: video.url };
}
