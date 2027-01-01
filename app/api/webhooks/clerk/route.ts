/**
 * Clerk Webhook Handler
 *
 * Syncs Clerk user events to our local users + user_notification_prefs tables.
 *
 * Events handled:
 *   - user.created  → Insert users row + user_notification_prefs with defaults
 *   - user.updated  → Update display_name, email, avatar_url
 *   - user.deleted  → Soft-delete: set banned_at, deactivate API keys, preserve history
 *
 * Webhook signature verification via Svix (Clerk's webhook delivery service).
 *
 * ERD Reference: §9 Clerk Integration
 */

import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { Webhook } from "svix";
import { getDb } from "@/lib/db/client";
import { apiKeys } from "@/lib/db/schema/api-keys";
import { userNotificationPrefs } from "@/lib/db/schema/user-notification-prefs";
import type { UserSelect } from "@/lib/db/schema/users";
import { users } from "@/lib/db/schema/users";
import { deleteKnockUser, identifyKnockUser } from "@/lib/knock/sync";
import { triggerWelcome } from "@/lib/knock/workflows";
import { flushTelemetry, reportError, reportMessage } from "@/lib/observability";

type ClerkEmailAddress = {
  email_address: string;
  id: string;
};

type ClerkUserEventData = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email_addresses: ClerkEmailAddress[];
  primary_email_address_id: string | null;
  image_url: string | null;
  username: string | null;
};

type ClerkWebhookEvent = {
  type: string;
  data: ClerkUserEventData;
};

function getDisplayName(data: ClerkUserEventData): string {
  const parts = [data.first_name, data.last_name].filter(Boolean);
  if (parts.length > 0) return parts.join(" ");
  if (data.username) return data.username;
  return "Anonymous";
}

function getPrimaryEmail(data: ClerkUserEventData): string | null {
  if (!data.primary_email_address_id || !data.email_addresses) return null;
  const primary = data.email_addresses.find((e) => e.id === data.primary_email_address_id);
  return primary?.email_address ?? data.email_addresses[0]?.email_address ?? null;
}

type DbClient = ReturnType<typeof getDb>;

async function getUserByClerkId(db: DbClient, clerkUserId: string): Promise<UserSelect | null> {
  const [existingUser] = await db.select().from(users).where(eq(users.clerkUserId, clerkUserId)).limit(1);
  return existingUser ?? null;
}

async function ensureNotificationPrefs(db: DbClient, userId: string): Promise<void> {
  await db
    .insert(userNotificationPrefs)
    .values({
      userId,
    })
    .onConflictDoNothing({ target: userNotificationPrefs.userId });
}

export async function POST(req: Request) {
  const WEBHOOK_SECRET = process.env.CLERK_WEBHOOK_SECRET;

  if (!WEBHOOK_SECRET) {
    reportMessage("CLERK_WEBHOOK_SECRET is not set", { scope: "webhook.clerk", level: "error" });
    await flushTelemetry();
    return NextResponse.json({ error: "Webhook secret not configured" }, { status: 500 });
  }

  // Verify webhook signature
  const headerPayload = await headers();
  const svixId = headerPayload.get("svix-id");
  const svixTimestamp = headerPayload.get("svix-timestamp");
  const svixSignature = headerPayload.get("svix-signature");

  if (!svixId || !svixTimestamp || !svixSignature) {
    return NextResponse.json({ error: "Missing svix headers" }, { status: 400 });
  }

  const payload = await req.text();

  const wh = new Webhook(WEBHOOK_SECRET);
  let event: ClerkWebhookEvent;

  try {
    event = wh.verify(payload, {
      "svix-id": svixId,
      "svix-timestamp": svixTimestamp,
      "svix-signature": svixSignature,
    }) as ClerkWebhookEvent;
  } catch (err) {
    // A failed signature check is expected background noise on a public
    // endpoint, so log it without paging anyone.
    console.error("Webhook verification failed:", err);
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 400 });
  }

  const db = getDb();

  try {
    switch (event.type) {
      case "user.created": {
        const data = event.data;
        const displayName = getDisplayName(data);
        const email = getPrimaryEmail(data);

        // Insert user + notification prefs atomically
        // Drizzle with neon-http doesn't support multi-statement transactions,
        // so we do sequential inserts. The notification prefs row references the
        // user row, so order matters.
        const [createdUser] = await db
          .insert(users)
          .values({
            clerkUserId: data.id,
            displayName,
            email,
            avatarUrl: data.image_url,
          })
          .onConflictDoNothing({ target: users.clerkUserId })
          .returning();

        const user = createdUser ?? (await getUserByClerkId(db, data.id));

        if (!user) {
          throw new Error(`Clerk user.created insert skipped but no existing user was found for ${data.id}`);
        }

        await ensureNotificationPrefs(db, user.id);

        if (createdUser) {
          // Sync user to Knock (fire-and-forget)
          void identifyKnockUser(createdUser);

          // Send welcome email (fire-and-forget)
          void triggerWelcome(createdUser.id);
        } else {
          console.log(`Duplicate user.created webhook ignored for existing user: ${data.id} → ${user.id}`);
        }

        console.log(`User provisioned: ${data.id} → ${user.id}`);
        break;
      }

      case "user.updated": {
        const data = event.data;
        const displayName = getDisplayName(data);
        const email = getPrimaryEmail(data);

        const [updatedUser] = await db
          .update(users)
          .set({
            displayName,
            email,
            avatarUrl: data.image_url,
            updatedAt: new Date(),
          })
          .where(eq(users.clerkUserId, data.id))
          .returning();

        if (updatedUser) {
          // Sync updated user data to Knock (fire-and-forget)
          void identifyKnockUser(updatedUser);
        }

        console.log(`User updated: ${data.id}`);
        break;
      }

      case "user.deleted": {
        const data = event.data;

        // Get user ID before soft-deleting
        const [user] = await db.select({ id: users.id }).from(users).where(eq(users.clerkUserId, data.id)).limit(1);

        // Soft-delete: set banned_at, preserve contribution history
        await db
          .update(users)
          .set({
            bannedAt: new Date(),
            banReason: "account_deleted",
            updatedAt: new Date(),
          })
          .where(eq(users.clerkUserId, data.id));

        if (user) {
          // Revoke all active API keys belonging to the deleted account so
          // soft-deletion (which preserves the users row and does not fire
          // ON DELETE CASCADE) cannot leave usable credentials behind.
          await db
            .update(apiKeys)
            .set({ isActive: false })
            .where(and(eq(apiKeys.userId, user.id), eq(apiKeys.isActive, true)));

          // Remove user from Knock (fire-and-forget)
          void deleteKnockUser(user.id);
        }

        console.log(`User soft-deleted: ${data.id}`);
        break;
      }

      default:
        console.log(`Unhandled webhook event: ${event.type}`);
    }

    return NextResponse.json({ received: true });
  } catch (err) {
    reportError(err, { scope: "webhook.clerk", extra: { eventType: event.type } });
    await flushTelemetry();
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
