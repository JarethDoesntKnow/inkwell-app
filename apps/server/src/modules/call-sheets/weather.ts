import { HTTPException } from 'hono/http-exception';
import { isLocalDate, isTimeZone, plainObject } from '@inkwell/shared/kernel';
import { isWeather, type WeatherSnapshot } from '@inkwell/shared/modules/call-sheets';

type Request = { latitude: number; longitude: number; date: string; timezone: string };
type Config = { endpoint: string; version: string; secret?: string; attribution: string; retentionMs: number };
type Entry = { snapshot: WeatherSnapshot; freshUntil: number; removeAt: number };

export function configuredWeather() {
  const endpoint = process.env.CALL_SHEET_WEATHER_URL;
  if (!endpoint) return undefined;
  const retention = Number(process.env.CALL_SHEET_WEATHER_RETENTION_MS ?? 86_400_000);
  return {
    endpoint, version: process.env.CALL_SHEET_WEATHER_VERSION ?? '1', secret: process.env.CALL_SHEET_WEATHER_SECRET,
    attribution: (process.env.CALL_SHEET_WEATHER_ATTRIBUTION ?? '').slice(0, 2_000),
    retentionMs: Number.isFinite(retention) ? Math.min(Math.max(retention, 0), 7 * 86_400_000) : 0,
  };
}

export const forecastCacheKey = (config: Pick<Config, 'endpoint' | 'version'>, request: Request) =>
  JSON.stringify([config.endpoint, config.version, request.latitude.toFixed(2), request.longitude.toFixed(2), request.date, request.timezone]);

function parseRequest(raw: Record<string, unknown>, now: number): Request {
  const { latitude, longitude, date, timezone } = raw;
  const valid = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max;
  if (!valid(latitude, 90) || !valid(longitude, 180) || !isLocalDate(date) || !isTimeZone(timezone) ||
    Math.abs(Date.parse(date) - now) > 16 * 86_400_000) throw new HTTPException(422, { message: 'Choose forecast coordinates, timezone and a date within 16 days.' });
  return { latitude: Math.round(latitude * 100) / 100, longitude: Math.round(longitude * 100) / 100, date, timezone };
}

export function createWeather(config: Config | undefined, fetcher = fetch, clock = Date.now) {
  const cache = new Map<string, Entry>();
  const inFlight = new Map<string, Promise<WeatherSnapshot | null>>();
  const limits = new Map<string, number>();
  async function fetchForecast(request: Request): Promise<WeatherSnapshot | null> {
    if (!config) return null;
    const url = new URL(config.endpoint);
    for (const [key, value] of Object.entries(request)) url.searchParams.set(key, String(value));
    const response = await fetcher(url, {
      headers: config.secret ? { Authorization: 'Bearer ' + config.secret } : undefined,
      redirect: 'error', signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok || !response.body) return null;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let received = 0, body = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > 32_768) { await reader.cancel(); return null; }
        body += decoder.decode(value, { stream: true });
      }
    } finally { reader.releaseLock(); }
    const raw: unknown = JSON.parse(body + decoder.decode());
    if (!plainObject(raw) || raw.forecastDate !== request.date || raw.timezone !== request.timezone) return null;
    const snapshot = {
      source: 'provider', provider: 'Instance forecast adapter', observedAt: raw.observedAt ?? null,
      fetchedAt: new Date(clock()).toISOString(), forecastDate: raw.forecastDate, timezone: raw.timezone,
      summary: raw.summary, lowC: raw.lowC ?? null, highC: raw.highC ?? null, precipProbability: raw.precipProbability ?? null,
      windKph: raw.windKph ?? null, attribution: config.attribution, stale: false,
    };
    return isWeather(snapshot) ? snapshot : null;
  }
  return async (projectId: string, raw: Record<string, unknown>) => {
    if (!config) return { snapshot: null, message: 'Weather provider is unavailable. Enter weather manually.' };
    const now = clock(), request = parseRequest(raw, now), key = forecastCacheKey(config, request);
    for (const [id, entry] of cache) if (entry.removeAt <= now) cache.delete(id);
    for (const [id, until] of limits) if (until <= now) limits.delete(id);
    const prior = cache.get(key);
    if (prior && prior.freshUntil > now) return { snapshot: prior.snapshot, message: '' };
    let pending = inFlight.get(key);
    if (!pending) {
      if (limits.has(projectId) || inFlight.size >= 32) return {
        snapshot: prior ? { ...prior.snapshot, stale: true } : null, message: 'Too many forecast requests. Try again shortly or enter weather manually.',
      };
      limits.set(projectId, now + 10_000);
      pending = fetchForecast(request).catch(() => null).then(snapshot => {
        if (snapshot && config.retentionMs > 0) {
          const fetched = clock();
          if (cache.size >= 512) cache.delete(cache.keys().next().value!);
          cache.set(key, { snapshot, freshUntil: fetched + Math.min(3_600_000, config.retentionMs), removeAt: fetched + config.retentionMs });
        }
        return snapshot;
      }).finally(() => inFlight.delete(key));
      inFlight.set(key, pending);
    }
    const snapshot = await pending;
    return snapshot ? { snapshot, message: '' } : {
      snapshot: prior && prior.removeAt > clock() ? { ...prior.snapshot, stale: true } : null,
      message: 'Forecast unavailable. Enter weather manually or use a saved forecast.',
    };
  };
}
