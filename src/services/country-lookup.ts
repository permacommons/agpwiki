import fs from 'node:fs';
import path from 'node:path';
import config from 'config';
import maxmind, { type CountryResponse, type Reader } from 'maxmind';
import debug from '../../util/debug.js';
import { UNKNOWN_COUNTRY } from '../lib/page-views.js';

export const getCountryDatabasePath = () =>
  path.resolve(process.cwd(), config.get<string>('pageViews.countryDatabasePath'));

let readerPromise: Promise<Reader<CountryResponse> | null> | null = null;

const openReader = async (): Promise<Reader<CountryResponse> | null> => {
  const file = getCountryDatabasePath();
  if (!fs.existsSync(file)) {
    debug.app(`Country database not found at ${file}; countries count as unknown. Run npm run update-country-db.`);
    return null;
  }
  // watchForUpdates reloads the file when the monthly update replaces it.
  return maxmind.open<CountryResponse>(file, { watchForUpdates: true, watchForUpdatesNonPersistent: true });
};

/** Load the country database, if there is one. Safe to call more than once. */
export const initializeCountryLookup = () => {
  readerPromise ??= openReader().catch(error => {
    debug.error('Failed to open the country database', { error });
    return null;
  });
  return readerPromise;
};

/**
 * The ISO country code for an IP address, or UNKNOWN_COUNTRY. The address
 * is only looked up, never kept.
 */
export const lookupCountry = async (ip: string | undefined): Promise<string> => {
  if (!ip) return UNKNOWN_COUNTRY;
  const reader = await initializeCountryLookup();
  if (!reader) return UNKNOWN_COUNTRY;
  const address = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (!maxmind.validate(address)) return UNKNOWN_COUNTRY;
  const code = reader.get(address)?.country?.iso_code;
  return code && /^[A-Z]{2}$/.test(code) ? code : UNKNOWN_COUNTRY;
};
