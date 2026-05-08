// Neon serverless DB connection. The driver opens an HTTP connection per
// query so there's no pool to manage — we just wrap calls in a retry helper
// for the occasional transient 5xx Neon serves under load.

import { neon } from '@neondatabase/serverless';

export function getDb() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL not set in Vercel environment variables');
  }
  return neon(process.env.DATABASE_URL);
}

export async function withRetry(fn, retries = 3, delayMs = 500) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err?.message || '';
      const transient = msg.includes('Server error')
                     || msg.includes('connection')
                     || msg.includes('timeout')
                     || msg.includes('ECONNRESET');
      if (transient && i < retries - 1) {
        await new Promise(r => setTimeout(r, delayMs * (i + 1)));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}
