import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const env = process.env;

export const config = {
  port: Number(env.PORT || 8787),
  host: env.HOST || '0.0.0.0',
  dataDir: resolve(env.DATA_DIR || resolve(process.cwd(), 'data')),
  publicUrl: env.PUBLIC_URL || '',
  /** Serve the built web app from this directory (production). */
  webDist: env.WEB_DIST || '',
  secureCookies: env.SECURE_COOKIES === '1',
  sessionDays: Number(env.SESSION_DAYS || 30),
};
mkdirSync(config.dataDir, { recursive: true });

/**
 * Integration settings. Environment variables provide defaults; an admin can
 * override them in Settings → Server (stored in SQLite). Every integration is
 * optional and the UI degrades gracefully when it is not configured.
 */
export interface Integrations {
  registration: 'open' | 'invite' | 'closed';
  tts: { kind: 'browser' | 'openai' | 'piper'; url: string; apiKey: string; model: string; voices: string };
  translate: { kind: 'none' | 'libretranslate' | 'openai'; url: string; apiKey: string; model: string };
  video: { kind: 'none' | 'jitsi' | 'livekit' | 'url'; url: string };
  backup: {
    enabled: boolean;
    dir: string;
    intervalHours: number;
    keep: number;
    webdav: { url: string; user: string; pass: string };
    s3: { endpoint: string; bucket: string; region: string; accessKey: string; secretKey: string; prefix: string };
  };
}

export function envIntegrations(): Integrations {
  return {
    registration: (env.REGISTRATION as Integrations['registration']) || 'open',
    tts: { kind: (env.TTS_KIND as Integrations['tts']['kind']) || (env.TTS_URL ? 'openai' : 'browser'), url: env.TTS_URL || '', apiKey: env.TTS_API_KEY || '', model: env.TTS_MODEL || 'kokoro', voices: env.TTS_VOICES || '' },
    translate: { kind: (env.TRANSLATE_KIND as Integrations['translate']['kind']) || (env.TRANSLATE_URL ? 'libretranslate' : 'none'), url: env.TRANSLATE_URL || '', apiKey: env.TRANSLATE_API_KEY || '', model: env.TRANSLATE_MODEL || '' },
    video: { kind: (env.VIDEO_KIND as Integrations['video']['kind']) || (env.VIDEO_URL ? 'jitsi' : 'none'), url: env.VIDEO_URL || '' },
    backup: {
      enabled: env.BACKUP_ENABLED !== '0',
      dir: env.BACKUP_DIR || resolve(config.dataDir, 'backups'),
      intervalHours: Number(env.BACKUP_INTERVAL_HOURS || 24),
      keep: Number(env.BACKUP_KEEP || 14),
      webdav: { url: env.BACKUP_WEBDAV_URL || '', user: env.BACKUP_WEBDAV_USER || '', pass: env.BACKUP_WEBDAV_PASS || '' },
      s3: {
        endpoint: env.BACKUP_S3_ENDPOINT || '',
        bucket: env.BACKUP_S3_BUCKET || '',
        region: env.BACKUP_S3_REGION || 'us-east-1',
        accessKey: env.BACKUP_S3_ACCESS_KEY || '',
        secretKey: env.BACKUP_S3_SECRET_KEY || '',
        prefix: env.BACKUP_S3_PREFIX || 'inkwell/',
      },
    },
  };
}
