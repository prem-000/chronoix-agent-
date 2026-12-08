import { ulid } from 'ulid';

export const SCHEMA_VERSION = '1.0.0';

export type IdPrefix = 'ws' | 'aud' | 'task' | 'step' | 'ev' | 'msg' | 'conv' | 'plan' | 'diag' | 'run' | 'rr' | 'eval' | 'exec' | 'mem';

export function createId(prefix: IdPrefix): string {
  return `${prefix}_${ulid()}`;
}

export function getSystemTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export interface RuntimeTimestamp {
  utc: string;
  local: string;
  timezone: string;
}

/**
 * Generates timestamps exclusively from the runtime clock (ADR-018).
 */
export function nowRuntimeTimestamp(timezone?: string): RuntimeTimestamp {
  const now = new Date();
  const tz = timezone || getSystemTimezone();
  const utc = now.toISOString();

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZoneName: 'longOffset',
  });

  const parts = formatter.formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';

  const tzName = get('timeZoneName');
  let offset = '+00:00';
  const match = tzName.match(/GMT([+-]\d{2}:\d{2})/);
  if (match && match[1]) {
    offset = match[1];
  }

  const hour = get('hour') === '24' ? '00' : get('hour');
  const local = `${get('year')}-${get('month')}-${get('day')}T${hour}:${get('minute')}:${get('second')}${offset}`;

  return { utc, local, timezone: tz };
}
