import * as fs from 'fs';
import * as path from 'path';

export interface CommunityPackageIndexEntry {
  name: string;
  enabled?: boolean;
  verified?: boolean;
}

interface CommunityPackageIndexFile {
  packages: CommunityPackageIndexEntry[];
}

export const DEFAULT_INDEX_PATH = path.resolve(__dirname, '../../data/community-packages.json');

export function loadCommunityPackageIndex(
  indexPath: string = DEFAULT_INDEX_PATH
): CommunityPackageIndexEntry[] {
  if (!fs.existsSync(indexPath)) {
    return [];
  }

  const raw = fs.readFileSync(indexPath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<CommunityPackageIndexFile>;

  if (!parsed || !Array.isArray(parsed.packages)) {
    throw new Error(
      `Invalid community package index at ${indexPath}: expected {"packages": [...]}`
    );
  }

  const packages: CommunityPackageIndexEntry[] = [];
  const seenPackages = new Set<string>();

  for (const [index, entry] of parsed.packages.entries()) {
    if (!entry || typeof entry !== 'object') {
      throw new Error(`Invalid community package entry at index ${index}: expected object`);
    }

    if (typeof entry.name !== 'string' || !entry.name.trim()) {
      throw new Error(`Invalid community package entry at index ${index}: missing package name`);
    }

    if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
      throw new Error(
        `Invalid community package entry "${entry.name}": enabled must be boolean`
      );
    }

    if (entry.verified !== undefined && typeof entry.verified !== 'boolean') {
      throw new Error(
        `Invalid community package entry "${entry.name}": verified must be boolean`
      );
    }

    const name = entry.name.trim();

    if (entry.enabled === false || seenPackages.has(name)) {
      continue;
    }

    seenPackages.add(name);
    packages.push({
      name,
      enabled: true,
      verified: entry.verified ?? false,
    });
  }

  return packages;
}
