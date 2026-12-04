import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { canonicalJson, dayDiff, formatSheetTime, isWeather, generalCallSheetFields, recipientCallSheetFields, weatherSite,
  type CallSheet, type WeatherSnapshot } from '@inkwell/shared/modules/call-sheets';
import { schedulePages, type ShootDay } from '@inkwell/shared/modules/shooting-schedule';
import { focusAfterRowRemoval } from '../../kernel/ui/focusAfterRowRemoval.js';
import { ModalFrame } from '../../kernel/ui/ModalFrame.js';
import { RetryButton } from '../../kernel/ui/RetryControl.js';
import { api } from '../../lib/api.js';

export function RefreshDialog({ sheet, day, version, close, save }: {
  sheet: CallSheet; day: ShootDay | undefined; version: string; close(): void;
  save(choices: { source: boolean; call: boolean; newCast: boolean }): void;
}) {
  const diff = day ? dayDiff(sheet, day) : null;
  const basis = canonicalJson([version, diff, sheet.source, sheet.generalCall, day?.generalCall ?? null]);
  const [review, setReview] = useState(() => ({ basis, choices: { source: !!diff, call: false, newCast: false } }));
  const choices = review.basis === basis ? review.choices : { source: false, call: false, newCast: false };
  if (review.basis !== basis) setReview({ basis, choices });
  const describe = (key: NonNullable<typeof diff>['changes'][number], value: CallSheet['source']) => {
    if (key === 'scenes') return value.scenes.map(row => [row.number, row.heading, schedulePages(row.eighths)].filter(Boolean).join(' · ')).join(', ') || 'No active scenes';
    if (key === 'cast') return value.cast.map(row => row.name).join(', ') || 'No cast';
    if (key === 'primaryLocation') return [value.primaryLocation?.name, value.primaryLocation?.address].filter(Boolean).join(' · ') || 'No set';
    return value[key] || 'Not set';
  };
  const canApply = !!day && !!diff && Object.values(choices).some(Boolean);
  return <ModalFrame title="Refresh from day" className="cs-dialog" onClose={close} foot={<button className="btn primary"
    aria-disabled={!canApply} onClick={() => {
      if (canApply) save(choices);
    }}>Apply selected changes</button>}>
    {!day || !diff ? <p role="alert">This shoot day is no longer available. Close this dialog to review the draft.</p> : <>
      <p>Review the changes before updating this draft.</p>
      {diff.changes.length ? <dl className="cs-diff">{diff.changes.map(key => <div key={key}>
        <dt>{({ dayLabel: 'Day label', primaryLocation: 'Set location' } as Record<string, string>)[key] ?? key}</dt>
        <dd>Draft · {describe(key, sheet.source)}</dd><dd>Day · {describe(key, diff.source)}</dd>
      </div>)}</dl> : <p>{diff.stale ? 'The day source status or estimates changed.' :
        diff.sourceConflict ? 'Refresh to resolve conflicting day snapshots.' : 'The source is current.'}</p>}
      {diff.missingCast.length > 0 && <p>Cast without recipient rows · {diff.missingCast.map(member => member.name).join(', ')}</p>}
      {diff.callChanged && <p>General call · {formatSheetTime(sheet.generalCall, sheet.source)} → {formatSheetTime(day.generalCall, day)}</p>}
      {diff.callConflict && <p>Use the day’s general call to resolve conflicting acceptances.</p>}
    </>}
    {([
      ['source', 'Refresh the generated day snapshot', !diff || (!diff.stale && !diff.sourceConflict)],
      ['call', 'Use the day’s general call', !diff || (!diff.callChanged && !diff.callConflict)],
      ['newCast', 'Add suggested rows for missing cast', !diff || !diff.missingCast.length || sheet.recipients.length >= 500],
    ] as const).map(([key, label, disabled]) => <label className="row" key={key}>
      <input
        type="checkbox"
        checked={!disabled && choices[key]}
        aria-disabled={disabled}
        onClick={event => { if (disabled) event.preventDefault(); }}
        onKeyDown={event => { if (disabled && (event.key === ' ' || event.key === 'Enter')) event.preventDefault(); }}
        onChange={event => {
          if (disabled) return;
          setReview({ basis, choices: { ...choices, [key]: event.currentTarget.checked } });
        }}
      />
      {label}
    </label>)}
  </ModalFrame>;
}

export function WeatherDialog({ sheet, day, version, endpoint, close, accept }: {
  sheet: CallSheet; day: ShootDay | undefined; version: string; endpoint: string; close(): void;
  accept(snapshot: WeatherSnapshot): void;
}) {
  const [preview, setPreview] = useState<{ snapshot: WeatherSnapshot; configRevision: string } | null>(null);
  const [requested, setRequested] = useState<{ key: string }>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const fetchButton = useRef<HTMLButtonElement>(null);
  const [coords, setCoords] = useState({ latitude: '', longitude: '' });
  const date = day?.live ? day.date : null;
  const timezone = day?.timezone;
  const site = day?.location ? [day.location.id, day.location.name, day.location.address] : null;
  const key = canonicalJson([version, endpoint, sheet.id, day?.id ?? null, date, timezone ?? null, site,
    weatherSite(sheet), sheet.weatherMode, sheet.weather, coords]);
  const [observed, setObserved] = useState(() => ({ key }));
  if (observed.key !== key) setObserved({ key });
  const current = useRef<{ observed: typeof observed; accept: typeof accept } | null>(null);
  useLayoutEffect(() => {
    current.current = { observed, accept };
    return () => { current.current = null; };
  }, [observed, accept]);
  const changed = requested !== undefined && requested !== observed;
  const usable = preview && !changed && !!preview.configRevision && preview.snapshot.source === 'provider' &&
    preview.snapshot.forecastDate === date && preview.snapshot.timezone === timezone;

  return <ModalFrame title="Fetch forecast" className="cs-dialog" onClose={close}>
    <form className="col" onSubmit={async event => {
      event.preventDefault();
      if (busy || !date || !timezone) return;
      setBusy(true); setMessage(''); setPreview(null); setRequested(observed);
      try {
        const data = await api<{ snapshot: WeatherSnapshot | null; message: string; configRevision: string }>(endpoint + '/weather', { body: {
          latitude: Number(coords.latitude), longitude: Number(coords.longitude), date, timezone,
        } });
        setPreview(data.snapshot && { snapshot: data.snapshot, configRevision: data.configRevision });
        setMessage(data.message);
      } catch (error) { setMessage((error as Error).message); }
      finally { setBusy(false); }
    }}>
      <p>{date} · {timezone}</p>
      {(['latitude', 'longitude'] as const).map(field => <label className="field" key={field}>{field === 'latitude' ? 'Latitude' : 'Longitude'}
        <input required type="number" step="any" min={field === 'latitude' ? -90 : -180} max={field === 'latitude' ? 90 : 180}
          value={coords[field]} onChange={event => setCoords({ ...coords, [field]: event.currentTarget.value })} />
      </label>)}
      <button ref={fetchButton} className="btn" aria-disabled={busy || !date || !timezone} aria-busy={busy}>Fetch forecast</button>
      {message && <p role="status">{message}</p>}
      {changed && <p role="status">The saved weather or shoot location changed. Fetch a new forecast for the current shoot date, timezone and coordinates.</p>}
      {preview && <div>
        <p>{preview.snapshot.summary} · {preview.snapshot.forecastDate} · {preview.snapshot.fetchedAt}{preview.snapshot.stale ? ' · Stale' : ''}</p>
        {!usable && !changed && <p role="status">This forecast no longer matches the request. Fetch a new forecast.</p>}
        <button className="btn primary" type="button" aria-disabled={busy || !usable} aria-busy={busy} onClick={async () => {
          if (busy || !usable || current.current?.observed !== observed) return;
          setBusy(true);
          try {
            const { configRevision } = await api<{ configRevision: string }>(endpoint + '/weather/configuration');
            if (configRevision !== preview.configRevision) {
              fetchButton.current?.focus();
              setPreview(null);
              setMessage('The weather provider configuration changed. Fetch a new forecast.');
            } else if (current.current?.observed === observed) current.current.accept(preview.snapshot);
          } catch (error) { setMessage((error as Error).message); }
          finally { setBusy(false); }
        }}>Use forecast</button>
      </div>}
      <p className="muted">Fetching a forecast is outside draft history. Use forecast saves the preview to this draft.</p>
    </form>
  </ModalFrame>;
}

export function ManualWeatherDialog({ sheet, close, save }: {
  sheet: CallSheet; close(): void; save(snapshot: WeatherSnapshot): void;
}) {
  const weather = sheet.weather?.source === 'manual' ? sheet.weather : null;
  const [summary, setSummary] = useState(weather?.summary ?? '');
  const [error, setError] = useState('');
  const [numbers, setNumbers] = useState({
    lowC: weather?.lowC?.toString() ?? '', highC: weather?.highC?.toString() ?? '',
    precipProbability: weather?.precipProbability == null ? '' : String(weather.precipProbability * 100),
    windKph: weather?.windKph?.toString() ?? '',
  });
  const read = (key: keyof typeof numbers, divisor = 1) => numbers[key] === '' ? null : Number(numbers[key]) / divisor;
  return <ModalFrame title="Manual weather details" className="cs-dialog" onClose={close}>
    <form className="col" onSubmit={event => {
      event.preventDefault();
      const snapshot = {
        source: 'manual', provider: null, observedAt: null, fetchedAt: null,
        forecastDate: sheet.source.date, timezone: sheet.source.timezone, summary,
        lowC: read('lowC'), highC: read('highC'), precipProbability: read('precipProbability', 100),
        windKph: read('windKph'), attribution: '', stale: false,
      };
      if (!isWeather(snapshot) || (snapshot.lowC !== null && snapshot.highC !== null && snapshot.lowC > snapshot.highC)) {
        setError('Check the date, temperature range, precipitation and wind speed.');
        return;
      }
      save(snapshot);
    }}>
      <p>{sheet.source.date} · {sheet.source.timezone}</p>
      <label className="field">Summary<input maxLength={2000} value={summary} onChange={event => setSummary(event.currentTarget.value)} /></label>
      {([
        ['lowC', 'Low (°C)', -100, 70], ['highC', 'High (°C)', -100, 70],
        ['precipProbability', 'Precipitation (%)', 0, 100], ['windKph', 'Wind (km/h)', 0, 500],
      ] as const).map(([key, label, min, max]) => <label key={key} className="field">{label}
        <input type="number" min={min} max={max} step="any" value={numbers[key]}
          onChange={event => setNumbers({ ...numbers, [key]: event.currentTarget.value })} />
      </label>)}
      {error && <p role="alert">{error}</p>}
      <button className="btn primary">Save manual weather</button>
    </form>
  </ModalFrame>;
}

export function PublishDialog({ warnings, version, ready, close, publish }: {
  warnings: string[]; version: string; ready: boolean; close(): void; publish(acknowledge: boolean): Promise<void>;
}) {
  const [review, setReview] = useState(() => ({ version, acknowledge: false }));
  if (review.version !== version) setReview({ version, acknowledge: false });
  const acknowledge = review.version === version && review.acknowledge;
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const blocked = !ready || busy || (!!warnings.length && !acknowledge);
  return <ModalFrame title="Publish call sheet" className="cs-dialog" onClose={close} foot={<button className="btn primary" aria-disabled={blocked} aria-busy={busy}
    onClick={async () => {
      if (blocked) return;
      setBusy(true); setError('');
      try { await publish(acknowledge); } catch (error) { setError((error as Error).message); }
      finally { setBusy(false); }
    }}>Publish release</button>}>
    {!ready && <p role="status">Waiting for the draft and day source to sync…</p>}
    <p>Publication saves a numbered copy outside draft undo.</p>
    {!!warnings.length && <><ul>{warnings.map(value => <li key={value}>{value}</li>)}</ul>
      <label className="row"><input type="checkbox" checked={acknowledge} onChange={event => setReview({ version, acknowledge: event.currentTarget.checked })} />Acknowledge remaining warnings</label>
    </>}
    {error && <p role="alert">{error}</p>}
  </ModalFrame>;
}

type Grant = { id: string; recipientId: string | null; expiresAt: number | null; url?: string };
export function ShareDialog({ sheet, endpoint, close }: { sheet: CallSheet; endpoint: string; close(): void }) {
  const [recipientId, setRecipient] = useState(''), [days, setDays] = useState('');
  const createButton = useRef<HTMLButtonElement>(null);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [attempt, retry] = useState(0);
  const [retryingFor, setRetryingFor] = useState<string | null>(null);
  const [grantContext, setGrantContext] = useState<{ endpoint: string; attempt: number; failed?: boolean }>();
  const context = grantContext?.endpoint === endpoint && grantContext.attempt === attempt ? grantContext : undefined;
  const ready = !!context && !context.failed;
  const loading = !context;
  const showRetry = !!context?.failed || (retryingFor === endpoint && loading);
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    setError('');
    api<{ grants: Grant[] }>(endpoint).then(({ grants }) => {
      if (alive) { setRetryingFor(null); setGrants(grants); setGrantContext({ endpoint, attempt }); }
    }).catch(error => {
      if (alive) { setRetryingFor(null); setError(error.message); setGrantContext({ endpoint, attempt, failed: true }); }
    });
    return () => { alive = false; };
  }, [endpoint, attempt]);
  const fields = recipientId ? recipientCallSheetFields : generalCallSheetFields;
  const name = (id: string | null) => id ? sheet.recipients.find(row => row.id === id)?.displayName || 'Unnamed recipient' : 'General';
  return <ModalFrame title="Call sheet links" className="cs-dialog" onClose={close}>
    <form className="col" onSubmit={async event => {
      event.preventDefault();
      if (!ready || busy) return;
      setBusy(true); setError(''); setMessage('');
      try {
        const { grant } = await api<{ grant: Grant }>(endpoint, { body: {
          recipientId: recipientId || null, expiresAt: days ? Date.now() + Number(days) * 86_400_000 : null,
        } });
        setGrants(previous => [grant, ...previous]);
        setMessage('Link created. Copy it now to keep the URL.');
      } catch (error) { setError((error as Error).message); } finally { setBusy(false); }
    }}>
      <label className="field">Projection<select value={recipientId} onChange={event => setRecipient(event.currentTarget.value)}>
        <option value="">General</option>
        {sheet.recipients.map(row => <option key={row.id} value={row.id}>{row.displayName || 'Casting not assigned'}{row.job && ' · ' + row.job}</option>)}
      </select></label>
      <p>{recipientId ? "Anyone with this link can read this recipient's sheet." : 'Anyone with this link can read the general call sheet.'}</p>
      <p>The link shows {new Intl.ListFormat('en').format(fields.labels)}.</p>
      <label className="field">Expires after days<input type="number" min="1" max="3650" value={days}
        onChange={event => setDays(event.currentTarget.value)} placeholder="No expiry" /></label>
      <button ref={createButton} className="btn primary" aria-disabled={!ready || busy} aria-busy={busy}>Create link</button>
    </form>
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
    {!context && <p role="status">Loading links…</p>}
    <RetryButton
      visible={showRetry}
      busy={loading}
      label="Retry loading links"
      fallbackRef={createButton}
      onRetry={() => { setRetryingFor(endpoint); retry(attempt + 1); }}
    />
    <ul className="cs-rows">{ready && grants.map(grant => <li key={grant.id} data-grant-row>
      <strong>{name(grant.recipientId)}</strong>
      {grant.url && <><label className="field">Share URL<input readOnly value={location.origin + grant.url} onFocus={event => event.currentTarget.select()} /></label>
        <a href={grant.url} rel="noreferrer" target="_blank">Open shared sheet</a></>}
      <button className="btn" data-revoke aria-disabled={busy} onClick={async event => {
        if (busy) return;
        setBusy(true); setError('');
        const control = event.currentTarget;
        try {
          await api(endpoint.replace(/\/releases\/[^/]+\/grants$/, '/grants/') + grant.id, { method: 'DELETE' });
          focusAfterRowRemoval(control, '[data-grant-row]', '[data-revoke]', createButton.current);
          setGrants(previous => previous.filter(item => item.id !== grant.id));
          setMessage('Link revoked. Previously downloaded PDFs are still available to recipients.');
        } catch (error) { setError((error as Error).message); }
        finally { setBusy(false); }
      }}>Revoke {name(grant.recipientId)} link</button>
    </li>)}</ul>
  </ModalFrame>;
}
