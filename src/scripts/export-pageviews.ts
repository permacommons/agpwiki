#!/usr/bin/env node

import { initializePostgreSQL } from '../db.js';
import { closeFinishedDays, getPageViewDownloadDir, writeMissingDownloads } from '../services/page-view-day-service.js';

// Closes every finished UTC day that is still open, then writes the daily
// and monthly download files that are missing. Run it from a timer shortly
// after midnight UTC; a run after downtime catches up on every day missed.
const main = async () => {
  const dal = await initializePostgreSQL();
  try {
    const now = new Date();
    const closed = await closeFinishedDays(dal, now);
    console.log(closed.length ? `Closed ${closed.length} day(s): ${closed.join(', ')}` : 'No day to close.');
    const written = await writeMissingDownloads(dal, getPageViewDownloadDir(), now);
    console.log(
      written.length
        ? `Wrote ${written.length} file(s) to ${getPageViewDownloadDir()}: ${written.join(', ')}`
        : 'No download file missing.'
    );
  } finally {
    await dal.disconnect();
  }
};

main().catch(error => {
  console.error('Failed to export page views:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
