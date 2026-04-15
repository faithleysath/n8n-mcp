import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_INDEX_PATH,
  loadCommunityPackageIndex,
} from '@/community/community-package-index';

describe('community-package-index', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function createIndexFile(content: unknown): string {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'n8n-mcp-community-index-'));
    tempDirs.push(tempDir);

    const indexPath = path.join(tempDir, 'community-packages.json');
    fs.writeFileSync(indexPath, JSON.stringify(content, null, 2));

    return indexPath;
  }

  it('returns enabled community packages from the tracked index', () => {
    const indexPath = createIndexFile({
      packages: [
        { name: '@faithleysath/n8n-nodes-docker', verified: false },
        { name: '@scope/n8n-nodes-test', verified: true, enabled: true },
      ],
    });

    expect(loadCommunityPackageIndex(indexPath)).toEqual([
      { name: '@faithleysath/n8n-nodes-docker', enabled: true, verified: false },
      { name: '@scope/n8n-nodes-test', enabled: true, verified: true },
    ]);
  });

  it('skips disabled and duplicate package entries', () => {
    const indexPath = createIndexFile({
      packages: [
        { name: '@faithleysath/n8n-nodes-docker', enabled: false },
        { name: '@scope/n8n-nodes-test', verified: true },
        { name: '@scope/n8n-nodes-test', verified: false },
      ],
    });

    expect(loadCommunityPackageIndex(indexPath)).toEqual([
      { name: '@scope/n8n-nodes-test', enabled: true, verified: true },
    ]);
  });

  it('returns an empty list when the index file is missing', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'n8n-mcp-community-index-missing-'));
    tempDirs.push(tempDir);
    const missingPath = path.join(tempDir, 'community-packages.json');

    expect(loadCommunityPackageIndex(missingPath)).toEqual([]);
  });

  it('resolves the default index path relative to the package root', () => {
    expect(DEFAULT_INDEX_PATH).toBe(
      path.resolve(__dirname, '../../../data/community-packages.json')
    );
    expect(loadCommunityPackageIndex()).toEqual(loadCommunityPackageIndex(DEFAULT_INDEX_PATH));
  });

  it('throws when the index shape is invalid', () => {
    const indexPath = createIndexFile({
      packages: [{ name: 123 }],
    });

    expect(() => loadCommunityPackageIndex(indexPath)).toThrow('missing package name');
  });
});
