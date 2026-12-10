// Email behind a tiny interface, so the rest of the code never knows which
// provider sends it. Locally and in CI that's Mailpit, a free "test inbox"
// that catches every email (http://localhost:8025) and delivers none. A real
// provider for the live demo is chosen in M8 (free tier, after asking).

export type EmailMessage = { to: string; subject: string; text: string };

export interface EmailSender {
  readonly name: string;
  send(message: EmailMessage): Promise<void>;
}

// Mailpit's HTTP send API: POST /api/v1/send. Using HTTP (not SMTP) means no
// extra library, and most hosted providers also take email over HTTP.
export function createMailpitSender(baseUrl: string, from: string): EmailSender {
  return {
    name: 'mailpit',
    async send({ to, subject, text }) {
      const res = await fetch(new URL('/api/v1/send', baseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          From: { Email: from },
          To: [{ Email: to }],
          Subject: subject,
          Text: text,
        }),
        // A hung provider must not hold the job forever; the job fails and
        // is retried with backoff instead.
        signal: AbortSignal.timeout(10_000),
      });
      // Throwing makes the job fail, so BullMQ retries it later.
      if (!res.ok) throw new Error(`Mailpit responded ${res.status}`);
    },
  };
}

// No email service configured: print instead of sending.
export function createConsoleEmailSender(log = console.log): EmailSender {
  return {
    name: 'console',
    async send({ to, subject }) {
      log(`[email] to=${to} subject="${subject}"`);
    },
  };
}

// For tests: keeps messages in memory, and can be told to fail the first N
// sends to prove retries work.
export function createMemoryEmailSender(opts: { failFirst?: number } = {}) {
  let failuresLeft = opts.failFirst ?? 0;
  const sent: EmailMessage[] = [];
  const sender: EmailSender & { sent: EmailMessage[]; attempts: number } = {
    name: 'memory',
    sent,
    attempts: 0,
    async send(message) {
      sender.attempts++;
      if (failuresLeft > 0) {
        failuresLeft--;
        throw new Error('Simulated email provider outage');
      }
      sent.push(message);
    },
  };
  return sender;
}
