import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readTextWithinLimit } from './read-limited-body.ts';

function streamed(parts: Uint8Array[], headers: Record<string, string> = {}) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
  return new Request('http://localhost/import', { method: 'POST', body, headers, duplex: 'half' } as RequestInit);
}

describe('readTextWithinLimit', () => {
  it('counts bytes, not characters, on a chunked multibyte upload', async () => {
    const euro = new TextEncoder().encode('€'.repeat(600));
    const request = streamed([euro.slice(0, 700), euro.slice(700)]);
    assert.equal(euro.byteLength, 1800);
    assert.equal(await readTextWithinLimit(request, 1000), null);
  });

  it('rejects a declared length over the limit without reading the body', async () => {
    const request = streamed([new TextEncoder().encode('{}')], { 'content-length': '5000' });
    assert.equal(await readTextWithinLimit(request, 1000), null);
  });

  it('decodes a multibyte character split across chunks', async () => {
    const bytes = new TextEncoder().encode('a€b');
    const request = streamed([bytes.slice(0, 2), bytes.slice(2)]);
    assert.equal(await readTextWithinLimit(request, 1000), 'a€b');
  });

  it('returns an empty string for a request without a body', async () => {
    assert.equal(await readTextWithinLimit(new Request('http://localhost/import', { method: 'POST' }), 10), '');
  });
});
