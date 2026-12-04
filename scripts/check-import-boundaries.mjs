import { parse, parseExpression } from '@babel/parser';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const publicEntry = /\/src\/modules\/[^/]+\/(index|public)\.ts$/;
const runtimeChunkLoader = 'apps/web/src/kernel/ui/retryChunk.ts';
const projectRepositories = new Set([
  'apps/server/src/kernel/document/projectRows.ts',
  'apps/server/src/kernel/document/repository.ts',
]);
const projectWrite = /\b(?:update(?:\s+or\s+\w+)?|insert(?:\s+or\s+\w+)?\s+into|replace\s+into|delete\s+from)\s+["`[]?projects\b/i;
const workspaces = ['packages/shared', 'apps/server', 'apps/web'];
const sourceFile = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const production = file => sourceFile.test(file) && !/\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/.test(file);
const local = (dir, file) => path.posix.normalize(path.posix.join(dir, file));
const read = (dir, file) => readFileSync(path.join(dir, file), 'utf8');

const dependencies = new Map(Object.entries({
  pagination: ['formatting'],
  writing: ['formatting'],
  locking: ['pagination', 'revisions'],
  reports: ['pagination', 'formatting'],
  pdf: ['pagination', 'formatting'],
  transfer: ['formatting', 'pagination', 'pdf'],
  outlining: ['pagination'],
  graph: ['notes'],
  'collaboration-messages': ['notifications'],
  history: ['pdf'],
  'read-aloud': ['entities'],
  translation: ['formatting'],
  projects: ['formatting'],
  access: ['notifications'],
  backups: ['transfer'],
  breakdown: ['pagination', 'tagging-filters'],
  'shot-list': ['breakdown', 'pagination'],
  storyboard: ['shot-list', 'breakdown', 'production-media'],
  'shooting-schedule': ['breakdown', 'pagination'],
  'call-sheets': ['breakdown', 'shooting-schedule'],
  contacts: ['breakdown', 'call-sheets'],
  moodboards: ['breakdown', 'shooting-schedule', 'production-media', 'call-sheets', 'storyboard'],
}));

const composition = new Set([
  'apps/server/src/index.ts',
  'apps/server/src/bootstrap/modules.ts',
  'apps/server/src/bootstrap/modules.generated.ts',
  'apps/server/src/bootstrap/integrations.ts',
  'apps/server/src/routes/auth.ts',
  'apps/server/src/routes/projects.ts',
  'apps/web/src/main.tsx',
  'apps/web/src/App.tsx',
  'apps/web/src/MainApp.tsx',
  'apps/web/src/bootstrap/modules.ts',
  'apps/web/src/bootstrap/modules.generated.ts',
  'apps/web/src/bootstrap/settingsModule.ts',
  'apps/web/src/bootstrap/Settings.tsx',
  'apps/web/src/bootstrap/ServerSettings.tsx',
  'apps/web/src/bootstrap/ScriptEditor.tsx',
  'apps/web/src/bootstrap/sceneMutations.ts',
  'apps/web/src/editor/ScriptEditor.tsx',
  'packages/shared/src/bootstrap/modules.ts',
  'packages/shared/src/bootstrap/modules.generated.ts',
]);

function sourceFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
}

function matchEntry(entries = {}, key) {
  if (Object.hasOwn(entries, key)) return { target: entries[key], wildcard: '' };
  const patterns = Object.keys(entries).filter(pattern => pattern.includes('*'))
    .sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length);
  for (const pattern of patterns) {
    const [prefix, suffix] = pattern.split('*');
    if (key.startsWith(prefix) && key.endsWith(suffix)) {
      return { target: entries[pattern], wildcard: key.slice(prefix.length, key.length - suffix.length) };
    }
  }
}

function entryTargets(entry) {
  if (!entry) return [];
  const expand = target => {
    if (typeof target === 'string') return [target.replace('*', entry.wildcard)];
    if (target && typeof target === 'object') return Object.values(target).flatMap(expand);
    return [];
  };
  return expand(entry.target);
}

function configValue(node) {
  if (node.type === 'ObjectExpression') {
    return Object.fromEntries(node.properties.map(prop => [prop.key.value, configValue(prop.value)]));
  }
  if (node.type === 'ArrayExpression') return node.elements.map(configValue);
  return node.value;
}

function compilerAliases(directory, config, seen = new Set()) {
  if (seen.has(config)) throw new Error(`Circular tsconfig extends: ${config}`);
  if (!existsSync(path.join(directory, config))) return {};
  const { extends: parents, compilerOptions = {} } = configValue(parseExpression(read(directory, config)));
  const dir = path.posix.dirname(config);
  const ancestry = typeof parents === 'string' ? [parents] : parents ?? [];
  const inherited = Object.assign({}, ...ancestry.filter(parent => parent.startsWith('.')).map(parent =>
    compilerAliases(directory, local(dir, parent.endsWith('.json') ? parent : parent + '.json'), new Set([...seen, config]))));
  const baseUrl = compilerOptions.baseUrl === undefined ? inherited.baseUrl : local(dir, compilerOptions.baseUrl);
  return {
    baseUrl,
    paths: compilerOptions.paths === undefined ? inherited.paths : Object.fromEntries(Object.entries(compilerOptions.paths)
      .map(([alias, targets]) => [alias, targets.map(target => local(baseUrl ?? dir, target))])),
  };
}

function layer(file) {
  const [, workspace, rest] = /^(packages\/shared|apps\/web|apps\/server)\/src\/(.+)$/.exec(file) ?? [];
  return {
    workspace,
    module: /^modules\/([^/]+)\//.exec(rest)?.[1],
    composition: composition.has(file),
  };
}

function visit(node, enter) {
  if (!node?.type) return;
  enter(node);
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) child.forEach(item => visit(item, enter));
    else if (child && typeof child === 'object') visit(child, enter);
  }
}

function inspectSource(file, source, errors) {
  const ast = parse(source, {
    sourceType: 'module',
    createImportExpressions: true,
    plugins: ['typescript', ...(/\.[jt]sx$/.test(file) ? ['jsx'] : [])],
  });
  const edges = [];
  const add = (node, value, typeOnly = false, glob = false) => {
    const specifier = value?.type === 'StringLiteral' ? value.value
      : value?.type === 'TemplateLiteral' && !value.expressions.length ? value.quasis[0].value.cooked
      : undefined;
    const star = node.type === 'ExportAllDeclaration' || node.specifiers?.some(s => s.type === 'ExportNamespaceSpecifier');
    edges.push({ specifier, line: node.loc.start.line, typeOnly, glob, star });
  };
  visit(ast, node => {
    if (file.startsWith('apps/server/') && !projectRepositories.has(file)) {
      const value = node.type === 'StringLiteral' ? node.value : node.type === 'TemplateElement' ? node.value.cooked : '';
      if (projectWrite.test(value)) errors.push(`${file}:${node.loc.start.line} Project row writes belong in the kernel repository`);
    }
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) && node.source) {
      const typeOnly = node.importKind === 'type' || node.exportKind === 'type' ||
        (!!node.specifiers?.length && node.specifiers.every(s => s.importKind === 'type' || s.exportKind === 'type'));
      add(node, node.source, typeOnly);
    }
    if (node.type === 'ImportExpression') {
      // This one helper retries a previously resolved, same-origin Vite chunk URL.
      const retry = file === runtimeChunkLoader && node.source.type === 'MemberExpression' &&
        node.source.object.name === 'url' && node.source.property.name === 'href';
      if (!retry) add(node, node.source);
    }
    if (node.type === 'TSImportType') add(node, node.argument?.literal ?? node.argument ?? node.source, true);
    if (node.type === 'TSImportEqualsDeclaration' && node.moduleReference.type === 'TSExternalModuleReference') {
      add(node, node.moduleReference.expression, node.importKind === 'type');
    }
    if (node.type === 'CallExpression' && node.callee.object?.type === 'MetaProperty' && node.callee.property?.name === 'glob') {
      add(node, node.arguments[0], false, true);
    }
  });
  return edges;
}

function components(graph, include) {
  const number = new Map();
  const low = new Map();
  const stack = [];
  const stacked = new Set();
  const cycles = [];
  function explore(file) {
    const start = number.size;
    number.set(file, start);
    low.set(file, start);
    stack.push(file);
    stacked.add(file);
    for (const { to, typeOnly } of graph.get(file)) {
      if (!include(typeOnly)) continue;
      if (!number.has(to)) {
        explore(to);
        low.set(file, Math.min(low.get(file), low.get(to)));
      } else if (stacked.has(to)) low.set(file, Math.min(low.get(file), number.get(to)));
    }
    if (low.get(file) !== start) return;
    const group = [];
    let member;
    do {
      member = stack.pop();
      stacked.delete(member);
      group.push(member);
    } while (member !== file);
    if (group.length > 1 || graph.get(file).some(e => e.to === file && include(e.typeOnly))) cycles.push(group.sort());
  }
  for (const file of graph.keys()) if (!number.has(file)) explore(file);
  return cycles;
}

export function checkBoundaries(directory = root) {
  const manifests = new Map(workspaces.map(dir => [dir, JSON.parse(read(directory, dir + '/package.json'))]));
  const aliases = new Map(workspaces.map(dir => [dir, compilerAliases(directory, dir + '/tsconfig.json')]));
  const files = workspaces.flatMap(dir => sourceFiles(path.join(directory, dir, 'src')).map(file => dir + '/src/' + file));
  const sources = new Set(files.filter(production));
  const graph = new Map([...sources].sort().map(file => [file, []]));
  const moduleGraph = new Map();
  const errors = [];
  function findSource(base) {
    if (!base) return undefined;
    const extension = path.posix.extname(base);
    const suffixes = {
      '.js': ['.ts', '.tsx'],
      '.jsx': ['.tsx'],
      '.mjs': ['.mts'],
      '.cjs': ['.cts'],
    };
    const replacements = suffixes[extension]?.map(ext => base.slice(0, -extension.length) + ext) ?? [];
    const index = ['.ts', '.tsx', '.js', '.jsx'].map(ext => base + '/index' + ext);
    return [...replacements, base, base + '.ts', base + '.tsx', base + '.js', base + '.jsx', ...index]
      .find(file => sources.has(file));
  }
  function resolve(from, specifier) {
    const owner = layer(from).workspace;
    if (specifier.startsWith('.')) return { bases: [local(path.posix.dirname(from), specifier.split(/[?#]/, 1)[0])] };
    const { paths, baseUrl } = aliases.get(owner);
    const alias = matchEntry(paths, specifier);
    if (alias) {
      const bases = entryTargets(alias);
      return { bases: bases.filter(base => findSource(base)).slice(0, 1) };
    }
    if (baseUrl) {
      const base = local(baseUrl, specifier);
      if (findSource(base)) return { bases: [base] };
    }
    if (specifier.startsWith('#')) {
      const targets = entryTargets(matchEntry(manifests.get(owner).imports, specifier));
      return { bases: targets.map(target => local(owner, target)), publicAlias: true };
    }
    for (const [dir, pkg] of manifests) {
      if (specifier !== pkg.name && !specifier.startsWith(pkg.name + '/')) continue;
      const key = '.' + specifier.slice(pkg.name.length);
      const targets = entryTargets(matchEntry(pkg.exports, key));
      return { bases: targets.map(target => local(dir, target)), publicAlias: true };
    }
    return null;
  }

  for (const [from, edges] of graph) {
    const a = layer(from);
    for (const { specifier, typeOnly, line, glob, star } of inspectSource(from, read(directory, from), errors)) {
      const issue = message => errors.push(`${from}:${line} ${message} (${specifier})`);
      if (specifier === undefined) {
        issue('Workspace imports must use literal specifiers');
        continue;
      }
      if (specifier === '@inkwell/shared') {
        issue('Broad shared root import');
        continue;
      }
      if (star && publicEntry.test(from)) issue('Public module entry must name its exports');
      const resolved = resolve(from, specifier);
      if (!resolved) continue;
      const { bases, publicAlias } = resolved;
      const targets = new Set(glob
        ? [...sources].filter(file => bases.some(base => path.matchesGlob(file, base)))
        : bases.map(findSource).filter(Boolean));
      if (!targets.size && (glob || !bases.length || bases.some(base => sourceFile.test(base) || !path.extname(base)))) {
        issue('Unresolved workspace dependency');
      }
      if (glob && !a.composition) issue('Module discovery outside composition');
      for (const to of targets) {
        const b = layer(to);
        edges.push({ to, typeOnly });
        const sameModule = !!a.module && a.module === b.module;
        if (a.workspace !== b.workspace && b.workspace !== 'packages/shared') issue('Invalid workspace direction');
        if (a.workspace !== b.workspace && b.workspace === 'packages/shared' && !publicAlias) issue('Use a shared package export across workspaces');
        if (b.composition && !a.composition) issue('Composition dependency outside a composition root');
        if (!b.module) continue;
        if (!(sameModule && a.workspace === b.workspace) && !(publicEntry.test(to) && (to.endsWith('/index.ts') || publicAlias))) issue('Deep cross-module import');
        if (!a.module && !a.composition) issue('Kernel-to-module dependency');
        if (!a.module || sameModule) continue;
        if (!moduleGraph.has(a.module)) moduleGraph.set(a.module, []);
        if (!moduleGraph.has(b.module)) moduleGraph.set(b.module, []);
        moduleGraph.get(a.module).push({ to: b.module, typeOnly });
        if (!dependencies.get(a.module)?.includes(b.module)) issue(`Undeclared module dependency ${a.module} -> ${b.module}`);
      }
    }
  }

  for (const [name, edges] of [['file', graph], ['module', moduleGraph]]) {
    const runtime = components(edges, typeOnly => !typeOnly);
    const runtimeGroups = new Set(runtime.map(group => group.join('\n')));
    for (const group of runtime) errors.push(`Runtime ${name} cycle:\n  ${group.join('\n  ')}`);
    for (const group of components(edges, () => true)) {
      if (!runtimeGroups.has(group.join('\n'))) errors.push(`Type-involving ${name} cycle:\n  ${group.join('\n  ')}`);
    }
  }
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const errors = checkBoundaries();
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else console.log('Import boundaries passed.');
}
