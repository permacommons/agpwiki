#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { createGunzip } from 'node:zlib';
import maxmind, { type CountryResponse } from 'maxmind';

import { getCountryDatabasePath } from '../services/country-lookup.js';

// DB-IP publishes the free "IP to Country Lite" database each month under
// CC BY 4.0, which asks for credit on pages that show the data.
const monthUrl = (date: Date) =>
  `https://download.db-ip.com/free/dbip-country-lite-${date.toISOString().slice(0, 7)}.mmdb.gz`;

const download = async (url: string, target: string) => {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`${url}: HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body as WebReadableStream), createGunzip(), fs.createWriteStream(target));
};

const main = async () => {
  const target = getCountryDatabasePath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.download`;
  const now = new Date();
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  let lastError: unknown;
  // Early in a month this month's file may not be published yet.
  for (const url of [monthUrl(now), monthUrl(lastMonth)]) {
    try {
      await download(url, temp);
      const reader = await maxmind.open<CountryResponse>(temp);
      const probe = reader.get('8.8.8.8')?.country?.iso_code;
      if (!probe) throw new Error(`${url}: the downloaded database does not look like a country database`);
      fs.renameSync(temp, target);
      console.log(`Country database updated from ${url}`);
      return;
    } catch (error) {
      lastError = error;
      fs.rmSync(temp, { force: true });
    }
  }
  throw lastError;
};

main().catch(error => {
  console.error('Failed to update the country database:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
