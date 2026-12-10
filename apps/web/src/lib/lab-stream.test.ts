import { describe, expect, it } from 'vitest';
import { readNdjson } from './lab-stream.ts';

// A stream that delivers the given text in the given chunks, like a network would.
function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
}

async function collect(chunks: string[]) {
  const events = [];
  for await (const e of readNdjson(streamOf(chunks))) events.push(e);
  return events;
}

describe('readNdjson', () => {
  it('yields one event per line', async () => {
    expect(await collect(['{"type":"done"}\n{"type":"error","message":"x"}\n'])).toEqual([
      { type: 'done' },
      { type: 'error', message: 'x' },
    ]);
  });

  it('joins a line split across chunks (even mid-character)', async () => {
    const line = '{"type":"error","message":"₹ split"}\n';
    const bytes = new TextEncoder().encode(line);
    // Cut inside the 3-byte "₹" so the decoder must wait for the rest.
    const cut = line.indexOf('₹') + 1;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, cut));
        c.enqueue(bytes.slice(cut));
        c.close();
      },
    });
    const events = [];
    for await (const e of readNdjson(stream)) events.push(e);
    expect(events).toEqual([{ type: 'error', message: '₹ split' }]);
  });

  it('handles a last line without a newline, and skips blank lines', async () => {
    expect(await collect(['\n{"type":"do', 'ne"}'])).toEqual([{ type: 'done' }]);
  });
});
