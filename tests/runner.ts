import { App, TFile } from 'obsidian';
import * as fs from 'fs';
import * as path from 'path';

// Mock Browser globals for Node test environment
(global as any).self = global;
(global as any).Worker = class MockWorker {
    postMessage() { }
    addEventListener() { }
    terminate() { }
};
import { VaultCortexSettings } from '../src/settings';
import { DEFAULT_SETTINGS } from '../src/settings';
import { VaultIndexer } from '../src/indexer';
import { DataManager } from '../src/DataManager';
import { KeyManager } from '../src/KeyManager';
import { AIEnrichmentEngine } from '../src/engine';
import { VaultCortexEventEmitter } from '../src/utils/EventEmitter';
import { ProcessingDashboardView } from '../src/dashboard';

// This runner will test our core logic locally
async function main() {
    console.log('--- Vault Cortex Local Test Runner ---');
    const app = new App();

    // We can load some test files from FB_IMPORT or create dummy files
    const testDir = '/Users/petergluk/Yandex.Disk.localized/Obsidian/FB_IMPORT';
    console.log(`Checking files in ${testDir}...`);

    try {
        const files = fs.readdirSync(testDir).filter(f => f.endsWith('.md')).slice(0, 2);
        for (const file of files) {
            const tfile = new TFile(path.join(testDir, file));
            app.vault.files.push(tfile);
            console.log(`Found note: ${tfile.name}`);
        }
    } catch (e) {
        console.log('Test directory not found, skipping specific files');
    }

    const testFiles = app.vault.getMarkdownFiles();
    console.log(`Loaded ${testFiles.length} test files into Mock Vault`);

    // Test logic will go here
    const settings: VaultCortexSettings = { ...DEFAULT_SETTINGS, apiKeys: [] };
    // You must provide an API key via environment variable for local tests
    if (process.env.GEMINI_API_KEY) {
        settings.apiKeys.push({ id: 'test-key', name: 'Test Key', key: process.env.GEMINI_API_KEY, enabled: true, successCount: 0, failureCount: 0, lastUsed: 0 });
    } else {
        console.warn('⚠️ WARNING: GEMINI_API_KEY environment variable is not set. API calls will fail.');
        // add a dummy one to avoid instant failures before prompt generation
        settings.apiKeys.push({ id: 'dummy', name: 'Dummy', key: 'DUMMY_KEY', enabled: true, successCount: 0, failureCount: 0, lastUsed: 0 });
    }

    console.log('Initializing services...');
    const events = new VaultCortexEventEmitter();
    const dataManager = new DataManager(app, settings);
    const keyManager = new KeyManager(settings, async () => { });
    const indexer = new VaultIndexer(app, settings, events);

    const dashboardMock = {
        clear: () => { },
        setTitle: (t: string) => console.log(`[Dashboard] Title: ${t}`),
        addLogMessage: (m: string, error?: boolean) => console.log(`[Dashboard] ${error ? 'ERROR: ' : ''}${m}`),
        updateProgress: (p: number, t: number) => console.log(`[Dashboard] Progress: ${p}/${t}`),
        updateStatistics: () => { }
    };

    const engine = new AIEnrichmentEngine(app, settings, dataManager, indexer, keyManager, async () => dashboardMock as unknown as ProcessingDashboardView);

    // Mocking files with vectors
    const mockFilesWithVectors = Array.from({ length: 10 }).map((_, i) => ({
        file: {
            path: `note_${i}.md`,
            contentHash: 'hash',
            size: 100,
            modified: new Date(),
            created: new Date(),
            metadata: {
                summary: `Это тестовое саммари для файла номер ${i}, рассказывающее о чем-то важном.`,
                sense_id: `sid-${i}`
            }
        },
        // simulate 5-dimensional vectors for 2 distinct clusters
        vector: i < 5 ? [1.0, 0.9, 0.1, 0.2, 0.0] : [0.1, 0.2, 0.9, 1.0, 0.8]
    }));

    console.log('Testing Semantic Clustering (ClusteringService)...');
    try {
        const { ClusteringService } = require('../src/ClusteringService');
        const clusteringService = new ClusteringService(settings, engine);

        const clusterResult = await clusteringService.buildClusters(mockFilesWithVectors, 2);
        console.log(`Clustering complete. Found ${clusterResult.clusterCentroids.length} centroids.`);
        console.log(`Mappings:`, clusterResult.filePathToClusterId);

        // Prep payload for Namer
        const clusterIdToFiles = new Map<number, any[]>();
        clusterResult.filePathToClusterId.forEach((clusterId: number, filePath: string) => {
            const entry = mockFilesWithVectors.find(f => f.file.path === filePath);
            if (!clusterIdToFiles.has(clusterId)) clusterIdToFiles.set(clusterId, []);
            if (entry) clusterIdToFiles.get(clusterId)?.push(entry.file);
        });

        const clustersPayload = clusterResult.clusterCentroids.map((centroid: number[], index: number) => {
            const clusterFiles = clusterIdToFiles.get(index) || [];
            const summaries = clusterFiles.map(f => f.metadata?.summary).slice(0, 5);
            return {
                id: index,
                size: clusterFiles.length,
                summaries: summaries,
            };
        }).filter((c: any) => c.summaries.length > 0);

        console.log('Testing Cluster Namer (Mock AI)...');
        // We expect AI generation to fail because dummy key is used. But we can catch and verify it tried.
        await clusteringService.generateClusterNames(clustersPayload, dashboardMock);

    } catch (e) {
        console.error('Failed clustering or naming test:', e);
    }
}

main().catch(console.error);
