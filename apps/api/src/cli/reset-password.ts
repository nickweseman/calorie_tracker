/**
 * CLI password reset for local recovery on the host PC (Phase 14 WS5):
 *   node --env-file=.env apps/api/src/cli/reset-password.ts <email> <new-password>
 *
 * Updates the user's argon2id password hash and revokes existing browser sessions.
 */
import { eq } from 'drizzle-orm';
import { createDb } from '../db/client.ts';
import { sessions, users } from '../db/schema.ts';
import { hashPassword, normalizeEmail } from '../lib/auth.ts';

async function main() {
  const [, , rawEmail, newPassword] = process.argv;
  if (!rawEmail || !newPassword || newPassword.length < 8) {
    console.error(
      'Usage: node --env-file=.env apps/api/src/cli/reset-password.ts <email> <new-password (min 8 chars)>',
    );
    process.exit(1);
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is not set. Pass --env-file=.env.');
    process.exit(1);
  }

  const email = normalizeEmail(rawEmail);
  const { db, close } = createDb(databaseUrl);
  try {
    const [user] = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (!user) {
      console.error(`No user found with email: ${email}`);
      process.exit(1);
    }
    const passwordHash = await hashPassword(newPassword);
    await db.update(users).set({ passwordHash }).where(eq(users.id, user.id));
    await db.delete(sessions).where(eq(sessions.userId, user.id));
    console.log(`Password updated and active sessions cleared for ${user.email}.`);
  } finally {
    await close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
