# ADR 0017: Email through a test inbox, SMS behind a mock provider

**Status:** Accepted (M4)

## Context

Reminders and waitlist offers need email and SMS. The brief: email through a
free tier or a test inbox, SMS behind an interface, mock SMS unless a paid
provider is approved. The demo must never message real people.

## Decision

- `EmailSender` and `SmsSender` are small interfaces; the notifier only knows those.
- Development and CI send email to **Mailpit**, a free open-source test inbox
  in docker-compose (`http://localhost:8025`), through its HTTP send API: no
  SMTP library needed. With no `MAILPIT_URL`, emails are printed instead.
- SMS uses `MockSmsSender`: records and logs (number masked), sends nothing.
  Seeded patients have obviously fake numbers.
- The production email provider is chosen in M8, on a free tier, after
  checking current pricing and asking the owner.

## Alternatives considered

- **Nodemailer + SMTP:** works with any provider, but adds a dependency;
  hosted providers' HTTP APIs are just as standard. Can be added behind the same interface.
- **Real SMS (Twilio, MSG91):** costs money per message and needs sender
  registration in India. Not approved; the interface makes it a one-file change later.
- **Ethereal (hosted fake SMTP):** needs network access and accounts; Mailpit
  runs locally and in CI.

## Consequences

- No notification can reach a real inbox or phone from development or tests.
- Tests use in-memory senders that can be told to fail, to test retries.

## Interview explanation

"Notifications go through two tiny interfaces. Locally they land in Mailpit,
a fake inbox, and SMS is a mock, so nothing can reach a real person and
nothing costs money. Swapping in a real provider is one class."
