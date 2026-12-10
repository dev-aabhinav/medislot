import { sql } from 'kysely';
import type { DB } from '../db/database.ts';
import type { NotificationKind } from '../db/types.ts';
import type { EmailSender } from './email.ts';
import type { SmsSender } from './sms.ts';

// Sends one notification to one user over every channel they have (email
// always, SMS if they gave a phone number), at most once per channel.
//
// Why "at most once" needs care: a job can run twice (it crashed after
// sending, BullMQ retried it). Before each channel we check notification_log;
// after sending we record it. The unique index makes the record itself
// race-proof. The gap that remains: a crash AFTER sending but BEFORE
// recording sends that one message twice. No system can close that gap
// without the provider's help (an idempotency key on their side), so we
// accept "at least once, almost always exactly once". See docs/ARCHITECTURE.md.

export type Notification = {
  userId: string;
  kind: NotificationKind;
  // Exactly one of these: what the notification is about.
  appointmentId?: string;
  waitlistEntryId?: string;
  subject: string;
  text: string;
};

export interface Notifier {
  // Returns the channels actually sent this time (empty if all were sent before).
  send(n: Notification): Promise<('email' | 'sms')[]>;
}

export function createNotifier(deps: { db: DB; email: EmailSender; sms: SmsSender }): Notifier {
  return {
    async send(n) {
      const user = await deps.db
        .selectFrom('users')
        .select(['email', 'phone'])
        .where('id', '=', n.userId)
        .executeTakeFirst();
      if (!user) return [];

      const channels: { name: 'email' | 'sms'; deliver: () => Promise<void> }[] = [
        {
          name: 'email',
          deliver: () => deps.email.send({ to: user.email, subject: n.subject, text: n.text }),
        },
      ];
      if (user.phone) {
        channels.push({
          name: 'sms',
          deliver: () => deps.sms.send({ to: user.phone!, text: n.text }),
        });
      }

      const sent: ('email' | 'sms')[] = [];
      // One channel at a time: if SMS fails after email succeeded, the retry
      // skips email (already logged) and only tries SMS again.
      for (const channel of channels) {
        const already = await sql<{ one: number }>`
          SELECT 1 AS one FROM notification_log
          WHERE kind = ${n.kind} AND channel = ${channel.name}
            AND (appointment_id = ${n.appointmentId ?? null}
                 OR waitlist_entry_id = ${n.waitlistEntryId ?? null})
        `.execute(deps.db);
        if (already.rows.length) continue;

        await channel.deliver(); // throws → job fails → retried with backoff
        await sql`
          INSERT INTO notification_log (user_id, appointment_id, waitlist_entry_id, kind, channel)
          VALUES (${n.userId}, ${n.appointmentId ?? null}, ${n.waitlistEntryId ?? null},
                  ${n.kind}, ${channel.name})
          ON CONFLICT DO NOTHING
        `.execute(deps.db);
        sent.push(channel.name);
      }
      return sent;
    },
  };
}

// "Mon, 7 Jan, 9:30 am" in the user's own timezone. Times are stored in UTC;
// converting happens only at the edge, when showing them to a person.
export function formatLocal(at: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(at));
}
