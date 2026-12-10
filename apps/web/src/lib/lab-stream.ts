import type { LabEvent } from '@medislot/shared';
import { toApiError } from './api.ts';

// Reads the Concurrency Lab's streamed answer: newline-delimited JSON, one
// event per line, arriving while the storm runs. fetch() gives the body as a
// stream of byte chunks; a chunk can end in the middle of a line, so we keep
// the unfinished tail in `buffer` until the rest arrives.
export async function* readNdjson(body: ReadableStream<Uint8Array>): AsyncGenerator<LabEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) yield JSON.parse(line) as LabEvent;
    }
    if (done) break;
  }
  if (buffer.trim()) yield JSON.parse(buffer) as LabEvent;
}

export async function startLabRun(
  body: { slotId: string; strategy: string; requests: number },
  onEvent: (event: LabEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/lab/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'same-origin',
    signal,
  });
  if (!res.ok || !res.body) {
    throw toApiError(
      res.status,
      await res.json().catch(() => null),
      res.headers.get('Retry-After'),
    );
  }
  for await (const event of readNdjson(res.body)) onEvent(event);
}
