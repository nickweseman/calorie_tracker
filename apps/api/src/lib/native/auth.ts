import { randomBytes, randomInt } from 'node:crypto';
import { and, desc, eq, gt, isNull, lt } from 'drizzle-orm';
import type { Database } from '../../db/client.ts';
import { nativeAccounts, nativeDevices, nativePairings, users } from '../../db/schema.ts';
import type { SessionUser } from '../auth.ts';
import { hash } from '../oauth.ts';

/**
 * Pairing and credentials for the native companion.
 *
 * One pairing hands out two tokens. The device token does only what the
 * widget, watch and background work need: post events, read the snapshot,
 * talk about HealthKit. The UI token carries the bundled web screens, and is
 * held to the allowlist in routes/native.ts. Both are 256-bit random values,
 * so a plain SHA-256 is enough to store them.
 */

const CODE_TTL_MS = 10 * 60 * 1000;
/** No 0/O, 1/I/L: the code may have to be read off another screen. */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export const normalizeCode = (code: string): string =>
  code.toUpperCase().replace(/[^0-9A-Z]/g, '');

export async function createPairing(
  db: Database,
  userId: string,
  now = new Date(),
): Promise<{ code: string; expiresAt: Date }> {
  // 12 characters of 31 is about 59 bits, for something that lives 10 minutes.
  const raw = Array.from({ length: 12 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  const expiresAt = new Date(now.getTime() + CODE_TTL_MS);
  await db.transaction(async (tx) => {
    // The newest code is the only one that works.
    await tx.delete(nativePairings).where(eq(nativePairings.userId, userId));
    await tx.insert(nativePairings).values({ codeHash: hash(raw), userId, expiresAt });
  });
  return { code: raw.replace(/(.{4})(?=.)/g, '$1-'), expiresAt };
}

export interface PairedDevice {
  deviceId: string;
  deviceToken: string;
  uiToken: string;
}

export async function redeemPairing(
  db: Database,
  input: { code: string; deviceName: string; appVersion?: string | undefined },
  now = new Date(),
): Promise<PairedDevice | null> {
  const deviceToken = `btd_${randomBytes(32).toString('base64url')}`;
  const uiToken = `btu_${randomBytes(32).toString('base64url')}`;
  return db.transaction(async (tx) => {
    // The conditional update is what makes a code single-use.
    const [pairing] = await tx
      .update(nativePairings)
      .set({ usedAt: now })
      .where(
        and(
          eq(nativePairings.codeHash, hash(normalizeCode(input.code))),
          isNull(nativePairings.usedAt),
          gt(nativePairings.expiresAt, now),
        ),
      )
      .returning({ userId: nativePairings.userId });
    if (!pairing) return null;
    await tx.insert(nativeAccounts).values({ userId: pairing.userId }).onConflictDoNothing();
    const [device] = await tx
      .insert(nativeDevices)
      .values({
        userId: pairing.userId,
        name: input.deviceName,
        appVersion: input.appVersion ?? null,
        deviceTokenHash: hash(deviceToken),
        uiTokenHash: hash(uiToken),
        lastSeenAt: now,
      })
      .returning({ id: nativeDevices.id });
    if (!device) throw new Error('device insert returned no row');
    return { deviceId: device.id, deviceToken, uiToken };
  });
}

export interface NativeOwner extends SessionUser {
  deviceId: string;
}

async function resolve(
  db: Database,
  column: typeof nativeDevices.deviceTokenHash | typeof nativeDevices.uiTokenHash,
  presented: string,
): Promise<NativeOwner | null> {
  const [row] = await db
    .select({
      deviceId: nativeDevices.id,
      lastSeenAt: nativeDevices.lastSeenAt,
      id: users.id,
      email: users.email,
      displayName: users.displayName,
    })
    .from(nativeDevices)
    .innerJoin(users, eq(users.id, nativeDevices.userId))
    .where(and(eq(column, hash(presented)), isNull(nativeDevices.revokedAt)))
    .limit(1);
  if (!row) return null;
  if (!row.lastSeenAt || Date.now() - row.lastSeenAt.getTime() > 60_000) {
    void db
      .update(nativeDevices)
      .set({ lastSeenAt: new Date() })
      .where(eq(nativeDevices.id, row.deviceId))
      .catch(() => {});
  }
  return { deviceId: row.deviceId, id: row.id, email: row.email, displayName: row.displayName };
}

/** The prefixes keep one kind of token from ever being tried as the other. */
export const resolveDeviceToken = async (db: Database, token: string) =>
  token.startsWith('btd_') ? resolve(db, nativeDevices.deviceTokenHash, token) : null;

export const resolveUiToken = async (db: Database, token: string) =>
  token.startsWith('btu_') ? resolve(db, nativeDevices.uiTokenHash, token) : null;

export const listDevices = (db: Database, userId: string) =>
  db
    .select({
      id: nativeDevices.id,
      name: nativeDevices.name,
      appVersion: nativeDevices.appVersion,
      lastSeenAt: nativeDevices.lastSeenAt,
      createdAt: nativeDevices.createdAt,
    })
    .from(nativeDevices)
    .where(and(eq(nativeDevices.userId, userId), isNull(nativeDevices.revokedAt)))
    .orderBy(desc(nativeDevices.createdAt));

export async function revokeDevice(db: Database, userId: string, id: string): Promise<boolean> {
  const gone = await db
    .update(nativeDevices)
    .set({ revokedAt: new Date() })
    .where(and(eq(nativeDevices.id, id), eq(nativeDevices.userId, userId)))
    .returning({ id: nativeDevices.id });
  return gone.length > 0;
}

export async function nativeAccount(db: Database, userId: string) {
  const [row] = await db
    .select()
    .from(nativeAccounts)
    .where(eq(nativeAccounts.userId, userId))
    .limit(1);
  return row ?? null;
}
export type NativeAccount = NonNullable<Awaited<ReturnType<typeof nativeAccount>>>;

export const pruneNativePairings = (db: Database): Promise<unknown> =>
  db.delete(nativePairings).where(lt(nativePairings.expiresAt, new Date()));
