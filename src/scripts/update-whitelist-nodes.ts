#!/usr/bin/env node
/**
 * Update or create indexed community node entries from data/community-packages.json.
 *
 * This command does not rebuild the main database. It only upserts the
 * whitelisted community packages and removes stale entries for those packages.
 */
import { createDatabaseAdapter } from '../database/database-adapter';
import { loadCommunityPackageIndex } from '../community/community-package-index';
import { readPackageReadme } from '../community/package-readme-loader';
import { CommunityNodeFields, NodeRepository } from '../database/node-repository';
import { NodeParser, ParsedNode } from '../parsers/node-parser';
import { ToolVariantGenerator } from '../services/tool-variant-generator';
import * as fs from 'fs';
import * as path from 'path';

interface IndexedCommunityPackageSpec {
  name: string;
  path: string;
  isVerified: boolean;
}

interface IndexedCommunityLoadedNode {
  packageName: string;
  nodeName: string;
  NodeClass: any;
  packageDir: string;
  packageVersion?: string;
  readmeFileName?: string;
  authorName?: string;
  authorGithubUrl?: string;
  npmPackageName: string;
  isVerified: boolean;
}

type IndexedCommunityNode = ParsedNode & Partial<CommunityNodeFields> & { npmReadme?: string };

interface ProcessedNodeRecord {
  parsed: IndexedCommunityNode;
  nodeName: string;
  npmPackageName: string;
}

interface IndexedCommunityLoadResult {
  pkg: IndexedCommunityPackageSpec;
  nodes: IndexedCommunityLoadedNode[];
  failures: number;
}

interface IndexedCommunityProcessingResult {
  records: ProcessedNodeRecord[];
  failures: number;
  toolVariants: number;
}

const DEFAULT_NODE_DB_PATH = path.resolve(__dirname, '../../data/nodes.db');

function verifyIndexedCommunityPackagesInstalled(packages: IndexedCommunityPackageSpec[]): void {
  const missingPackages: string[] = [];

  for (const pkg of packages) {
    try {
      require.resolve(`${pkg.path}/package.json`);
    } catch {
      missingPackages.push(pkg.name);
    }
  }

  if (missingPackages.length > 0) {
    throw new Error(
      `Indexed community package(s) are missing from node_modules: ${missingPackages.join(', ')}`
    );
  }
}

function resolvePackageDir(packagePath: string): string {
  const pkgJsonPath = require.resolve(`${packagePath}/package.json`);
  return path.dirname(pkgJsonPath);
}

function normalizeGithubUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) {
    return undefined;
  }

  let normalized = value.trim();

  if (normalized.startsWith('git+')) {
    normalized = normalized.slice(4);
  }

  if (normalized.startsWith('git@github.com:')) {
    normalized = normalized.replace(/^git@github\.com:/, 'https://github.com/');
  }

  if (/^[^/\s]+\/[^/\s]+$/.test(normalized) && !normalized.startsWith('http')) {
    normalized = `https://github.com/${normalized}`;
  }

  normalized = normalized.replace(/\.git$/, '');

  if (!normalized.includes('github.com')) {
    return undefined;
  }

  return normalized;
}

function extractAuthorName(packageJson: any): string | undefined {
  if (typeof packageJson.author === 'string' && packageJson.author.trim()) {
    return packageJson.author.trim();
  }

  if (packageJson.author && typeof packageJson.author.name === 'string' && packageJson.author.name.trim()) {
    return packageJson.author.name.trim();
  }

  return undefined;
}

function extractAuthorGithubUrl(packageJson: any): string | undefined {
  const candidates = [
    typeof packageJson.author === 'object' ? packageJson.author?.url : undefined,
    typeof packageJson.repository === 'string' ? packageJson.repository : packageJson.repository?.url,
    packageJson.homepage,
  ];

  for (const candidate of candidates) {
    const normalized = normalizeGithubUrl(candidate);
    if (normalized) {
      return normalized;
    }
  }

  return undefined;
}

function buildIndexedNodeType(currentNodeType: string, npmPackageName: string): string {
  if (!currentNodeType) {
    throw new Error('Node is missing nodeType');
  }

  if (currentNodeType.startsWith(`${npmPackageName}.`)) {
    return currentNodeType;
  }

  const separatorIndex = currentNodeType.lastIndexOf('.');
  if (separatorIndex === -1 || separatorIndex === currentNodeType.length - 1) {
    return `${npmPackageName}.${currentNodeType}`;
  }

  return `${npmPackageName}.${currentNodeType.slice(separatorIndex + 1)}`;
}

async function loadPackageNodes(
  pkg: IndexedCommunityPackageSpec,
  packageJson: any
): Promise<{ nodes: IndexedCommunityLoadedNode[]; failures: number }> {
  const packageDir = resolvePackageDir(pkg.path);
  const packageVersion = typeof packageJson.version === 'string' ? packageJson.version : undefined;
  const readmeFileName = typeof packageJson.readmeFilename === 'string' ? packageJson.readmeFilename : undefined;
  const authorName = extractAuthorName(packageJson);
  const authorGithubUrl = extractAuthorGithubUrl(packageJson);
  const nodesList = packageJson.n8n?.nodes || [];
  const nodes: IndexedCommunityLoadedNode[] = [];
  let failures = 0;

  if (Array.isArray(nodesList)) {
    for (const nodePath of nodesList) {
      try {
        const fullPath = path.join(packageDir, nodePath);
        const nodeModule = require(fullPath);
        const nodeNameMatch = nodePath.match(/\/([^\/]+)\.node\.(js|ts)$/);
        const nodeName = nodeNameMatch ? nodeNameMatch[1] : path.basename(nodePath, '.node.js');
        const NodeClass = nodeModule.default || nodeModule[nodeName] || Object.values(nodeModule)[0];

        if (!NodeClass) {
          console.warn(`  ⚠ No valid export found for ${nodeName} in ${pkg.name}`);
          failures++;
          continue;
        }

        nodes.push({
          packageName: pkg.name,
          nodeName,
          NodeClass,
          packageDir,
          packageVersion,
          readmeFileName,
          authorName,
          authorGithubUrl,
          npmPackageName: pkg.name,
          isVerified: pkg.isVerified,
        });
        console.log(`  ✓ Loaded ${nodeName} from ${pkg.name}`);
      } catch (error) {
        failures++;
        console.error(`  ✗ Failed to load node from ${pkg.name}/${nodePath}:`, (error as Error).message);
      }
    }

    return { nodes, failures };
  }

  for (const [nodeName, nodePath] of Object.entries(nodesList)) {
    try {
      const fullPath = path.join(packageDir, nodePath as string);
      const nodeModule = require(fullPath);
      const NodeClass = nodeModule.default || nodeModule[nodeName] || Object.values(nodeModule)[0];

      if (!NodeClass) {
        console.warn(`  ⚠ No valid export found for ${nodeName} in ${pkg.name}`);
        failures++;
        continue;
      }

      nodes.push({
        packageName: pkg.name,
        nodeName,
        NodeClass,
        packageDir,
        packageVersion,
        readmeFileName,
        authorName,
        authorGithubUrl,
        npmPackageName: pkg.name,
        isVerified: pkg.isVerified,
      });
      console.log(`  ✓ Loaded ${nodeName} from ${pkg.name}`);
    } catch (error) {
      failures++;
      console.error(`  ✗ Failed to load node ${nodeName} from ${pkg.name}:`, (error as Error).message);
    }
  }

  return { nodes, failures };
}

async function loadIndexedCommunityPackage(
  pkg: IndexedCommunityPackageSpec
): Promise<IndexedCommunityLoadResult> {
  console.log(`\n📦 Loading package: ${pkg.name} from ${pkg.path}`);

  try {
    const packageJson = require(`${pkg.path}/package.json`);
    console.log(`  Found ${Object.keys(packageJson.n8n?.nodes || {}).length} nodes in package.json`);
    const { nodes, failures } = await loadPackageNodes(pkg, packageJson);
    return { pkg, nodes, failures };
  } catch (error) {
    console.error(`Failed to load ${pkg.name}:`, error);
    return {
      pkg,
      nodes: [],
      failures: 1,
    };
  }
}

async function processIndexedCommunityPackage(
  nodes: IndexedCommunityLoadedNode[],
  parser: NodeParser,
  toolVariantGenerator: ToolVariantGenerator
): Promise<IndexedCommunityProcessingResult> {
  const records: ProcessedNodeRecord[] = [];
  let failures = 0;
  let toolVariants = 0;

  for (const loadedNode of nodes) {
    const { packageName, nodeName, NodeClass } = loadedNode;

    try {
      const parsed = parser.parse(NodeClass, packageName) as IndexedCommunityNode;

      if (!parsed.nodeType || !parsed.displayName) {
        throw new Error(
          `Missing required fields - nodeType: ${parsed.nodeType}, displayName: ${parsed.displayName}`
        );
      }

      Object.assign(parsed, buildCommunityFields(loadedNode));
      parsed.nodeType = buildIndexedNodeType(parsed.nodeType, loadedNode.npmPackageName);

      const { documentation, npmReadme } = await loadIndexedNodeDocumentation(loadedNode);
      parsed.documentation = documentation;
      if (npmReadme) {
        parsed.npmReadme = npmReadme;
      }

      if (parsed.isAITool && !parsed.isTrigger) {
        const toolVariant = toolVariantGenerator.generateToolVariant(parsed);
        if (toolVariant) {
          parsed.hasToolVariant = true;
          records.push({
            parsed: toolVariant as IndexedCommunityNode,
            nodeName: `${nodeName}Tool`,
            npmPackageName: parsed.npmPackageName || packageName,
          });
          toolVariants++;
        }
      }

      records.push({
        parsed,
        nodeName,
        npmPackageName: parsed.npmPackageName || packageName,
      });
    } catch (error) {
      failures++;
      console.error(`❌ Failed to process ${nodeName}: ${(error as Error).message}`);
    }
  }

  return { records, failures, toolVariants };
}

function buildCommunityFields(node: IndexedCommunityLoadedNode): Partial<CommunityNodeFields> {
  return {
    isCommunity: true,
    isVerified: node.isVerified,
    authorName: node.authorName,
    authorGithubUrl: node.authorGithubUrl,
    npmPackageName: node.npmPackageName,
    npmVersion: node.packageVersion,
    communityFetchedAt: new Date().toISOString(),
  };
}

async function loadIndexedNodeDocumentation(
  node: IndexedCommunityLoadedNode
): Promise<{ documentation?: string; npmReadme?: string }> {
  const npmReadme = await readPackageReadme(node.packageDir, node.readmeFileName);
  if (!npmReadme) {
    console.log(`📄 No README found for community package ${node.packageName}`);
    return {};
  }

  return {
    documentation: npmReadme,
    npmReadme,
  };
}

function deleteStalePackageNodes(
  db: Awaited<ReturnType<typeof createDatabaseAdapter>>,
  npmPackageName: string,
  activeNodeTypes: string[]
): number {
  if (activeNodeTypes.length === 0) {
    return 0;
  }

  const placeholders = activeNodeTypes.map(() => '?').join(', ');
  const stmt = db.prepare(
    `DELETE FROM nodes
     WHERE npm_package_name = ?
       AND node_type NOT IN (${placeholders})`
  );

  return stmt.run(npmPackageName, ...activeNodeTypes).changes;
}

function updateIndexedNodeReadme(
  db: Awaited<ReturnType<typeof createDatabaseAdapter>>,
  nodeType: string,
  npmReadme?: string
): void {
  if (!npmReadme) {
    return;
  }

  db.prepare(
    `UPDATE nodes
     SET npm_readme = ?
     WHERE node_type = ?`
  ).run(npmReadme, nodeType);
}

function applyPackageUpdate(
  db: Awaited<ReturnType<typeof createDatabaseAdapter>>,
  repository: NodeRepository,
  pkg: IndexedCommunityPackageSpec,
  records: ProcessedNodeRecord[]
): { saved: number; staleDeleted: number } {
  if (records.length === 0) {
    throw new Error(`No processed nodes available for ${pkg.name}`);
  }

  return db.transaction(() => {
    const activeNodeTypes = [...new Set(records.map((record) => record.parsed.nodeType))];
    const staleDeleted = deleteStalePackageNodes(db, pkg.name, activeNodeTypes);
    let saved = 0;

    for (const { parsed } of records) {
      repository.saveNode(parsed);
      updateIndexedNodeReadme(db, parsed.nodeType, parsed.npmReadme);
      saved++;
    }

    return { saved, staleDeleted };
  });
}

async function updateWhitelistNodes() {
  console.log('🔄 Updating whitelisted community node index...\n');

  const dbPath = process.env.NODE_DB_PATH || DEFAULT_NODE_DB_PATH;
  const db = await createDatabaseAdapter(dbPath);
  try {
    const parser = new NodeParser();
    const repository = new NodeRepository(db);
    const toolVariantGenerator = new ToolVariantGenerator();

    const schema = fs.readFileSync(path.join(__dirname, '../../src/database/schema.sql'), 'utf8');
    db.exec(schema);

    const indexedCommunityPackages = loadCommunityPackageIndex();
    if (indexedCommunityPackages.length === 0) {
      console.log('No whitelisted community packages configured in data/community-packages.json');
      return;
    }

    const extraPackages: IndexedCommunityPackageSpec[] = indexedCommunityPackages.map((pkg) => ({
      name: pkg.name,
      path: pkg.name,
      isVerified: pkg.verified ?? false,
    }));

    verifyIndexedCommunityPackagesInstalled(extraPackages);

    const stats = {
      failedNodes: 0,
      failedPackages: 0,
      packagesUpdated: 0,
      saved: 0,
      toolVariants: 0,
      staleDeleted: 0,
    };

    console.log(`🌐 Loading ${extraPackages.length} whitelisted community package(s)\n`);

    for (const pkg of extraPackages) {
      const loadResult = await loadIndexedCommunityPackage(pkg);
      const processingResult = await processIndexedCommunityPackage(
        loadResult.nodes,
        parser,
        toolVariantGenerator
      );
      const packageFailures = loadResult.failures + processingResult.failures;

      if (packageFailures > 0) {
        stats.failedNodes += packageFailures;
        stats.failedPackages++;
        console.error(
          `❌ Skipping update for ${pkg.name}: ${packageFailures} node(s) failed to load or process`
        );
        continue;
      }

      if (processingResult.records.length === 0) {
        stats.failedNodes++;
        stats.failedPackages++;
        console.error(`❌ Skipping update for ${pkg.name}: no nodes were processed successfully`);
        continue;
      }

      try {
        const result = applyPackageUpdate(db, repository, pkg, processingResult.records);
        stats.saved += result.saved;
        stats.toolVariants += processingResult.toolVariants;
        stats.staleDeleted += result.staleDeleted;
        stats.packagesUpdated++;
        console.log(
          `✅ Updated ${pkg.name}: saved ${result.saved} node entries, removed ${result.staleDeleted} stale entries`
        );
      } catch (error) {
        stats.failedNodes += processingResult.records.length;
        stats.failedPackages++;
        console.error(`❌ Failed to apply update for ${pkg.name}:`, (error as Error).message);
      }
    }

    if (stats.packagesUpdated > 0) {
      console.log('\n🔍 Rebuilding FTS5 search index...');
      db.prepare("INSERT INTO nodes_fts(nodes_fts) VALUES('rebuild')").run();
      console.log('✅ FTS5 index rebuilt successfully');
    }

    console.log('\n📊 Summary:');
    console.log(`   Packages: ${extraPackages.length}`);
    console.log(`   Packages updated: ${stats.packagesUpdated}`);
    console.log(`   Saved nodes: ${stats.saved}`);
    console.log(`   Tool variants: ${stats.toolVariants}`);
    console.log(`   Stale nodes removed: ${stats.staleDeleted}`);
    console.log(`   Failed packages: ${stats.failedPackages}`);
    console.log(`   Failed nodes: ${stats.failedNodes}`);

    if (stats.failedPackages > 0) {
      throw new Error(
        `Whitelist update aborted for ${stats.failedPackages} package(s); no stale data was removed for failed packages`
      );
    }

    console.log('\n✨ Whitelisted community node index update complete!');
  } finally {
    db.close();
  }
}

if (require.main === module) {
  updateWhitelistNodes().catch((error) => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
}
