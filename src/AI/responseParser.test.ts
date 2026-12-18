import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBatchResponse } from './responseParser';

test('parseBatchResponse parses fenced JSON arrays, wrapped objects, and transforms CSV tags', () => {
    const fenced = '```json\n[{"filename":"a.md","summary":"Short summary","tags":"one, two","quality_score":"8"}]\n```';
    const parsed = parseBatchResponse(fenced);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].filename, 'a.md');
    assert.deepEqual(parsed[0].tags, ['one', 'two']);
    assert.equal(parsed[0].quality_score, 8);

    const wrapped = JSON.stringify({ results: [{ filename: 'b.md', status: 'Черновик' }] });
    const parsedWrapped = parseBatchResponse(wrapped);
    assert.equal(parsedWrapped.length, 1);
    assert.equal(parsedWrapped[0].filename, 'b.md');
});

test('parseBatchResponse recovers nested JSON objects from noisy text', () => {
    const noisy = 'Here is output: {"filename":"nested.md","summary":"Text with {braces} inside","tags":["t1"]} trailing {"invalid": true}';
    const recovered = parseBatchResponse(noisy);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].filename, 'nested.md');
    assert.equal(recovered[0].summary, 'Text with {braces} inside');
});

test('parseBatchResponse throws on non-JSON response', () => {
    assert.throws(() => parseBatchResponse('plain markdown without json'), /non-JSON/);
});
