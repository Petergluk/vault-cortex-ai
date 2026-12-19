(global as any).self = global;
(global as any).Worker = class MockWorker {
    postMessage() { }
    addEventListener() { }
    terminate() { }
};
console.log('[Setup] Injected Browser globals for Mock Node environment (self, Worker)');
