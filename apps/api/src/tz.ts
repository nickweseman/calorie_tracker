/**
 * Imported first by index.ts, before anything else can read the clock: days
 * are America/Chicago (SPEC -> Data model and rules), whatever zone the host
 * is set to. toDateKey() names the zone itself; this makes everything else
 * that uses local time -- Date#getHours, log timestamps -- agree with it.
 */
process.env.TZ = process.env.TZ || 'America/Chicago';

export const TZ = process.env.TZ;
