/**
 * Separate test database guard (Phase 13 WS9).
 *
 * All *.db.test.ts suites MUST use `getTestDatabaseUrl()`, which reads
 * `TEST_DATABASE_URL` and REFUSES to run if the database name does not end in
 * `_test`. Production data is never a test fixture.
 */
try {
  process.loadEnvFile('../../.env');
} catch {
  // CI or environment-injected TEST_DATABASE_URL.
}

export function assertTestDatabaseUrl(raw: string): string {
  let dbName = '';
  try {
    dbName = new URL(raw).pathname.replace(/^\/+/, '');
  } catch {
    throw new Error(`Invalid TEST_DATABASE_URL: cannot parse database name.`);
  }
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run DB tests against "${dbName}": database name MUST end in "_test" (set TEST_DATABASE_URL).`,
    );
  }
  return raw;
}

export function getTestDatabaseUrl(): string | null {
  const raw = process.env.TEST_DATABASE_URL?.trim();
  if (!raw) return null;
  return assertTestDatabaseUrl(raw);
}
