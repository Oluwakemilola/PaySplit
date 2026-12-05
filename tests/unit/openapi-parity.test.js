import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import YAML from 'yaml';

function normalizeParamSyntax(routePath) {
  return routePath.replace(/:([A-Za-z0-9_]+)/g, (_match, name) => `{${name}}`);
}

function collectMountedRoutes() {
  const root = process.cwd();
  const indexSrc = fs.readFileSync(path.join(root, 'routes/index.js'), 'utf8');

  const factoryToFile = {};
  for (const [, name, relPath] of indexSrc.matchAll(
    /import\s*\{\s*(create\w+)\s*\}\s*from\s*'\.\/([^']+)';/g
  )) {
    factoryToFile[name] = path.join(root, 'routes', relPath);
  }

  const routes = [];
  const healthSrc = fs.readFileSync(path.join(root, 'routes/health.js'), 'utf8');
  for (const r of healthSrc.matchAll(/router\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) {
    routes.push(`${r[1].toUpperCase()} ${normalizeParamSyntax(r[2])}`);
  }

  const mountRe = /router\.use\(\s*(?:'([^']+)'\s*,\s*)?(create\w+)\(/g;
  for (const m of indexSrc.matchAll(mountRe)) {
    const mountPrefix = `/api/v1${m[1] || ''}`;
    const routeFile = factoryToFile[m[2]];
    assert.ok(routeFile, `Expected imported route file for ${m[2]}`);
    const src = fs.readFileSync(routeFile, 'utf8');
    for (const r of src.matchAll(/router\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) {
      const suffix = r[2] === '/' ? '' : r[2];
      routes.push(`${r[1].toUpperCase()} ${normalizeParamSyntax(`${mountPrefix}${suffix}`)}`);
    }
  }

  return Array.from(new Set(routes)).sort();
}

describe('Phase 10: OpenAPI route parity and runtime dependency audit', () => {
  it('documents every Express route in docs/openapi.yaml with zero stale operations', () => {
    const specPath = path.join(process.cwd(), 'docs/openapi.yaml');
    const spec = YAML.parse(fs.readFileSync(specPath, 'utf8'));

    assert.ok(spec && spec.openapi && spec.paths, 'OpenAPI spec must be valid YAML with paths');

    const mounted = collectMountedRoutes();
    const openApiOps = [];
    for (const [specPathKey, operations] of Object.entries(spec.paths)) {
      for (const method of Object.keys(operations)) {
        if (['get', 'post', 'put', 'patch', 'delete'].includes(method)) {
          openApiOps.push(`${method.toUpperCase()} ${specPathKey}`);
        }
      }
    }

    const undocumented = mounted.filter((op) => !openApiOps.includes(op));
    const stale = openApiOps.filter((op) => !mounted.includes(op));

    assert.deepEqual(undocumented, [], `Undocumented Express routes: ${undocumented.join(', ')}`);
    assert.deepEqual(stale, [], `Stale OpenAPI operations: ${stale.join(', ')}`);
  });

  it('ensures every runtime dependency in package.json is imported in source code', () => {
    const root = process.cwd();
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const deps = Object.keys(pkg.dependencies || {});
    assert.equal(Object.keys(pkg.devDependencies || {}).length, 0);

    const dirs = [
      'app.js',
      'index.js',
      'config',
      'controllers',
      'database',
      'jobs',
      'middlewares',
      'models',
      'providers',
      'routes',
      'scripts',
      'services',
      'utils',
      'validators'
    ];
    const jsFiles = [];
    function walk(entry) {
      const abs = path.join(root, entry);
      if (fs.statSync(abs).isDirectory()) {
        for (const child of fs.readdirSync(abs)) {
          walk(path.join(entry, child));
        }
      } else if (entry.endsWith('.js')) {
        jsFiles.push(abs);
      }
    }
    dirs.forEach(walk);

    const combinedSource = jsFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
    for (const dep of deps) {
      const importRegex = new RegExp(`from\\s+['"]${dep}(?:/|['"])|import\\(['"]${dep}`);
      assert.equal(importRegex.test(combinedSource), true, `Dependency ${dep} appears unused`);
    }
  });
});
