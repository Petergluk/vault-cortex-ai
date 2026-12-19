/**
 * @file tests/unit.test.ts
 * @description Unit tests for pure functions and core logic.
 * Run with: npx tsx tests/unit.test.ts
 */

import { calculateHash, sleep } from '../src/utils/helpers';
import { VaultCortexEventEmitter } from '../src/utils/EventEmitter';

// ─── Minimal Test Framework ───────────────────────────
let passed = 0;
let failed = 0;
const failures: string[] = [];

function assert(condition: boolean, message: string) {
    if (condition) {
        passed++;
        console.log(`  ✅ ${message}`);
    } else {
        failed++;
        failures.push(message);
        console.log(`  ❌ ${message}`);
    }
}

function assertEqual<T>(actual: T, expected: T, message: string) {
    assert(actual === expected, `${message} (expected: ${JSON.stringify(expected)}, got: ${JSON.stringify(actual)})`);
}

function describe(name: string, fn: () => void | Promise<void>) {
    console.log(`\n📦 ${name}`);
    const result = fn();
    if (result instanceof Promise) return result;
}

// ─── Tests ────────────────────────────────────────────

async function runTests() {
    console.log('═══ Vault Cortex AI — Unit Tests ═══\n');

    // ─── calculateHash ───
    describe('calculateHash', () => {
        assert(typeof calculateHash('hello') === 'string', 'returns a string');
        assertEqual(calculateHash('hello'), calculateHash('hello'), 'deterministic: same input → same output');
        assert(calculateHash('hello') !== calculateHash('world'), 'different inputs → different outputs');
        assertEqual(calculateHash(''), '0', 'empty string hashes to 0');
        assert(calculateHash('a').length > 0, 'single char produces non-empty hash');

        // Unicode
        const cyrillicHash = calculateHash('Привет мир');
        assert(typeof cyrillicHash === 'string' && cyrillicHash.length > 0, 'handles Cyrillic text');
        assertEqual(calculateHash('Привет мир'), cyrillicHash, 'Cyrillic hash is deterministic');

        // Long strings
        const longStr = 'x'.repeat(100_000);
        assert(typeof calculateHash(longStr) === 'string', 'handles very long strings (100k chars)');
    });

    // ─── sleep ───
    await describe('sleep', async () => {
        const start = Date.now();
        await sleep(50);
        const elapsed = Date.now() - start;
        assert(elapsed >= 40, `sleeps for at least 40ms (got ${elapsed}ms)`);
        assert(elapsed < 200, `does not oversleep (got ${elapsed}ms)`);

        // Zero sleep
        const start2 = Date.now();
        await sleep(0);
        const elapsed2 = Date.now() - start2;
        assert(elapsed2 < 50, `sleep(0) resolves quickly (got ${elapsed2}ms)`);
    });

    // ─── VaultCortexEventEmitter ───
    describe('EventEmitter: on/emit', () => {
        const emitter = new VaultCortexEventEmitter();
        let called = false;
        emitter.on('test', () => { called = true; });
        emitter.emit('test');
        assert(called, 'listener is called on emit');
    });

    describe('EventEmitter: arguments', () => {
        const emitter = new VaultCortexEventEmitter();
        let receivedArgs: any[] = [];
        emitter.on('data', (...args: any[]) => { receivedArgs = args; });
        emitter.emit('data', 'hello', 42, true);
        assertEqual(receivedArgs[0], 'hello', 'first arg passed correctly');
        assertEqual(receivedArgs[1], 42, 'second arg passed correctly');
        assertEqual(receivedArgs[2], true, 'third arg passed correctly');
    });

    describe('EventEmitter: off', () => {
        const emitter = new VaultCortexEventEmitter();
        let count = 0;
        const listener = () => { count++; };
        emitter.on('tick', listener);
        emitter.emit('tick');
        emitter.off('tick', listener);
        emitter.emit('tick');
        assertEqual(count, 1, 'listener not called after off()');
    });

    describe('EventEmitter: multiple listeners', () => {
        const emitter = new VaultCortexEventEmitter();
        let count = 0;
        emitter.on('multi', () => { count++; });
        emitter.on('multi', () => { count++; });
        emitter.on('multi', () => { count++; });
        emitter.emit('multi');
        assertEqual(count, 3, 'all 3 listeners called');
    });

    describe('EventEmitter: removeAllListeners', () => {
        const emitter = new VaultCortexEventEmitter();
        let count = 0;
        emitter.on('a', () => { count++; });
        emitter.on('b', () => { count++; });
        emitter.removeAllListeners();
        emitter.emit('a');
        emitter.emit('b');
        assertEqual(count, 0, 'no listeners called after removeAllListeners()');
    });

    describe('EventEmitter: removeAllListeners(eventName)', () => {
        const emitter = new VaultCortexEventEmitter();
        let countA = 0, countB = 0;
        emitter.on('a', () => { countA++; });
        emitter.on('b', () => { countB++; });
        emitter.removeAllListeners('a');
        emitter.emit('a');
        emitter.emit('b');
        assertEqual(countA, 0, 'event "a" listeners removed');
        assertEqual(countB, 1, 'event "b" listener still active');
    });

    describe('EventEmitter: emit returns boolean', () => {
        const emitter = new VaultCortexEventEmitter();
        emitter.on('exists', () => { });
        assertEqual(emitter.emit('exists'), true, 'emit returns true when listeners exist');
        assertEqual(emitter.emit('nope'), false, 'emit returns false when no listeners');
    });

    describe('EventEmitter: error in listener does not break others', () => {
        const emitter = new VaultCortexEventEmitter();
        let secondCalled = false;
        emitter.on('err', () => { throw new Error('boom'); });
        emitter.on('err', () => { secondCalled = true; });
        // Suppress expected error log
        const origError = console.error;
        console.error = () => { };
        emitter.emit('err');
        console.error = origError;
        assert(secondCalled, 'second listener called despite first throwing');
    });

    // ─── Summary ───
    console.log('\n═══════════════════════════════════');
    console.log(`Total: ${passed + failed} | ✅ Passed: ${passed} | ❌ Failed: ${failed}`);
    if (failures.length > 0) {
        console.log('\nFailed tests:');
        failures.forEach(f => console.log(`  • ${f}`));
        process.exit(1);
    }
    console.log('All tests passed! 🎉\n');
}

runTests().catch(e => {
    console.error('Test runner failed:', e);
    process.exit(1);
});
