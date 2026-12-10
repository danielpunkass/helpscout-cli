import { describe, expect, it } from 'vitest';
import { parseDateTime } from './dates.js';
import { HelpScoutCliError } from './errors.js';

// All inputs carry an explicit zone (Z or an offset) so these assertions are
// timezone-independent — parseDateTime normalizes everything to UTC.
describe('parseDateTime', () => {
  it('passes a UTC timestamp through and strips milliseconds', () => {
    expect(parseDateTime('2026-06-01T12:00:00Z')).toBe('2026-06-01T12:00:00Z');
    expect(parseDateTime('2026-06-01T12:00:00.999Z')).toBe('2026-06-01T12:00:00Z');
  });

  it('normalizes an explicit offset to UTC', () => {
    expect(parseDateTime('2026-06-01T12:00:00+02:00')).toBe('2026-06-01T10:00:00Z');
  });

  it('throws a 400 HelpScoutCliError on an unparseable date', () => {
    expect(() => parseDateTime('not-a-date')).toThrow(HelpScoutCliError);
    try {
      parseDateTime('not-a-date');
    } catch (err) {
      expect((err as HelpScoutCliError).statusCode).toBe(400);
    }
  });
});
