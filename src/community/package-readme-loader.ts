import { promises as fs } from 'fs';
import path from 'path';

const README_CANDIDATES = ['README.md', 'readme.md', 'README', 'readme'];

export async function readPackageReadme(
  packageDir: string,
  readmeFileName?: string
): Promise<string | null> {
  const candidates = [readmeFileName, ...README_CANDIDATES].filter(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0
  );
  const attempted = new Set<string>();

  for (const candidate of candidates) {
    if (attempted.has(candidate)) {
      continue;
    }

    attempted.add(candidate);

    try {
      return await fs.readFile(path.join(packageDir, candidate), 'utf8');
    } catch {
      continue;
    }
  }

  return null;
}
