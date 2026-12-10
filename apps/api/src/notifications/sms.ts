// SMS behind the same kind of interface as email. Real SMS costs money per
// message, so MediSlot ships only a mock provider: it records the message
// and prints it, and sends nothing. A real provider (e.g. Twilio, MSG91)
// would be one more class implementing SmsSender, added only after the
// owner approves the cost.

export type SmsMessage = { to: string; text: string };

export interface SmsSender {
  readonly name: string;
  send(message: SmsMessage): Promise<void>;
}

export function createMockSmsSender(log: ((line: string) => void) | null = console.log) {
  const sent: SmsMessage[] = [];
  const sender: SmsSender & { sent: SmsMessage[] } = {
    name: 'mock-sms',
    sent,
    async send(message) {
      sent.push(message);
      // Mask the number in logs: logs are often shipped to third parties.
      log?.(`[sms:mock] to=${message.to.slice(0, 4)}****${message.to.slice(-2)} "${message.text}"`);
    },
  };
  return sender;
}
