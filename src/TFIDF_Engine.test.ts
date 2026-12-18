import test from 'node:test';
import assert from 'node:assert/strict';
import { TFIDFEngine } from './TFIDF_Engine';

test('TFIDFEngine calculates synchronous non-empty vectors and respects stopwords before stemming', async () => {
    const engine = new TFIDFEngine();
    await engine.processCorpus([
        { content: 'только глубокий анализ текста и мышление' },
        { content: 'работа с заметками и архитектура знаний' },
    ]);

    const vec = engine.calculateVector('глубокий анализ текста');
    assert.ok(Array.isArray(vec));
    assert.ok(!(vec instanceof Promise));
    assert.ok(vec.some((v) => v > 0));

    const state = engine.getState();
    const vocabWords = new Set(state.vocabulary.map(([w]) => w));
    assert.equal(vocabWords.has('тольк'), false);
    assert.equal(vocabWords.has('только'), false);
});

test('TFIDFEngine honors tokenizerMode settings', async () => {
    const engine = new TFIDFEngine();
    engine.setTokenizerMode('latin');
    await engine.processCorpus([
        { content: 'привет world architecture' },
        { content: 'знания system design' },
    ]);
    const vocabWords = new Set(engine.getState().vocabulary.map(([w]) => w));
    assert.ok(vocabWords.has('world'));
    assert.equal(vocabWords.has('привет'), false);
});
