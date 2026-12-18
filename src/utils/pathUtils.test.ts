import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeVaultFolderPath, isValidSenseId, maskApiKey } from './pathUtils';

test('sanitizeVaultFolderPath accepts safe nested vault folders', () => {
    assert.equal(sanitizeVaultFolderPath('02_BIBLIOTHECA/1_SPIRITUS/THEORIA'), '02_BIBLIOTHECA/1_SPIRITUS/THEORIA');
    assert.equal(sanitizeVaultFolderPath('01_Inbox//Drafts/'), '01_Inbox/Drafts');
});

test('sanitizeVaultFolderPath blocks traversal, drive letters, and illegal characters', () => {
    assert.equal(sanitizeVaultFolderPath('../secret'), null);
    assert.equal(sanitizeVaultFolderPath('notes/../../etc'), null);
    assert.equal(sanitizeVaultFolderPath('/etc/passwd'), null);
    assert.equal(sanitizeVaultFolderPath('C:\\Users\\evil'), null);
    assert.equal(sanitizeVaultFolderPath('folder\\sub'), null);
    assert.equal(sanitizeVaultFolderPath('bad:name*'), null);
    assert.equal(sanitizeVaultFolderPath(''), null);
});

test('isValidSenseId allows only strict sid-* identifiers', () => {
    assert.equal(isValidSenseId('sid-1a2b3c_def'), true);
    assert.equal(isValidSenseId('sid-'), false);
    assert.equal(isValidSenseId('../other'), false);
    assert.equal(isValidSenseId('sid-bad?param=1'), false);
});

test('data/rubricator.yaml has no leading JS comments that break parseYaml', () => {
    const yamlContent = fs.readFileSync(path.join(process.cwd(), 'data/rubricator.yaml'), 'utf8');
    const lines = yamlContent.split('\n').map(l => l.trimStart());
    assert.equal(lines.some(l => l.startsWith('//') || l.startsWith('/*')), false);
    assert.ok(yamlContent.includes('name:'));
});

test('maskApiKey redacts secrets for debug logs', () => {
    assert.equal(maskApiKey('AIzaSyABCDEF123456'), 'AIza...3456');
    assert.equal(maskApiKey('short'), '***');
});
