import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { urlsFromBookmark } from './rss-probe.ts';

describe('urlsFromBookmark', () => {
  it('skips malformed entities and keeps valid entity and text links', () => {
    const text = 'Visit https://example.com/text';
    assert.deepEqual(urlsFromBookmark({ urls: 'https://example.com/invalid' }, text), ['https://example.com/text']);
    assert.deepEqual(urlsFromBookmark({
      urls: [null, 7, 'https://example.com/invalid', { url: 7 }, { expanded_url: 'https://example.com/entity' }],
    }, text), ['https://example.com/entity', 'https://example.com/text']);
  });
});
