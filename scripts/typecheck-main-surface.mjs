import { createRequire } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const ts = require('typescript');
if (ts.version !== '5.9.3') throw new Error(`TypeScript ${ts.version}; expected pinned 5.9.3`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const configPath = resolve(root, 'tsconfig.typecheck-main-surface.json');
const rel = (path) => relative(root, path).split(sep).join('/');
const strictSuboptions = [
  'noImplicitAny', 'noImplicitThis', 'strictNullChecks', 'strictFunctionTypes',
  'strictBindCallApply', 'strictPropertyInitialization', 'strictBuiltinIteratorReturn',
  'alwaysStrict', 'useUnknownInCatchVariables',
];

function inventory(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return path === resolve(root, 'src/main/assets') ? [] : inventory(path);
    return entry.isFile() && entry.name.endsWith('.js') ? [path] : [];
  }).sort();
}

function assertOptions(options) {
  const errors = [];
  for (const [name, expected] of [
    ['strict', true], ['allowJs', true], ['checkJs', true], ['noEmit', true],
    ['skipLibCheck', false], ['forceConsistentCasingInFileNames', true],
    ['target', ts.ScriptTarget.ES2022], ['module', ts.ModuleKind.NodeNext],
    ['moduleResolution', ts.ModuleResolutionKind.NodeNext], ['esModuleInterop', true],
    ['rewriteRelativeImportExtensions', true],
  ]) if (options[name] !== expected) errors.push(`${name}=${options[name]} (expected ${expected})`);
  const libs = (options.lib ?? []).map((lib) => String(lib).split(/[\\/]/).pop().toLowerCase());
  if (JSON.stringify(libs) !== JSON.stringify(['lib.es2022.d.ts', 'lib.dom.d.ts'])) errors.push(`lib=${JSON.stringify(libs)}`);
  if (JSON.stringify(options.types) !== JSON.stringify(['node'])) errors.push(`types=${JSON.stringify(options.types)}`);
  // TypeScript leaves strict:true sub-options undefined when they inherit the
  // strict defaults. Explicit false still weakens that effective strict mode.
  for (const name of strictSuboptions) if (options[name] === false) errors.push(`${name}=false`);
  if (options.exactOptionalPropertyTypes !== true) errors.push(`exactOptionalPropertyTypes=${options.exactOptionalPropertyTypes}`);
  if (errors.length) throw new Error(`invalid desktop main options: ${errors.join('; ')}`);
}

function assertInventory(paths, roots, sourceFiles) {
  const missingRoots = paths.filter((path) => !roots.has(path));
  const missingSources = paths.filter((path) => !sourceFiles.has(path));
  if (missingRoots.length || missingSources.length) {
    throw new Error(`production inventory mismatch: missing configured roots=[${missingRoots.map(rel).join(', ')}]; missing actual program sources=[${missingSources.map(rel).join(', ')}]`);
  }
}

function assertExplicitTypeSupport(paths, roots, sourceFiles) {
  const missingRoots = paths.filter((path) => !roots.has(path));
  const missingSources = paths.filter((path) => !sourceFiles.has(path));
  if (missingRoots.length || missingSources.length) {
    throw new Error(`explicit type support mismatch: missing configured roots=[${missingRoots.map(rel).join(', ')}]; missing actual program sources=[${missingSources.map(rel).join(', ')}]`);
  }
}

function assertJsChecked(sourceFile, options, label) {
  let checked = false;
  try {
    checked = ts.isCheckJsEnabledForFile(sourceFile, options) === true;
  } catch {
    checked = false;
  }
  if (!checked) throw new Error(`${label}: production JavaScript is not checked by the TypeScript program`);
}

function domOnlyDeclarations(symbol, checker) {
  let resolved = symbol;
  if (resolved && (resolved.flags & ts.SymbolFlags.Alias) !== 0) {
    try {
      resolved = checker.getAliasedSymbol(resolved);
    } catch {
      return false;
    }
  }
  const declarations = resolved?.declarations ?? [];
  const hasDomDeclaration = declarations.some((declaration) => (
    resolve(declaration.getSourceFile().fileName).split(sep).at(-1)?.toLowerCase() === 'lib.dom.d.ts'
  ));
  const hasNodeDeclaration = declarations.some((declaration) => (
    resolve(declaration.getSourceFile().fileName).toLowerCase().includes(`${sep}node_modules${sep}@types${sep}node${sep}`)
  ));
  return hasDomDeclaration && !hasNodeDeclaration;
}

function stringLiteralPropertyNames(type) {
  const members = type.isUnion() ? type.types : [type];
  if (members.length === 0 || members.some((member) => (member.flags & ts.TypeFlags.StringLiteral) === 0)) {
    return [];
  }
  return members.map((member) => member.value);
}

function hasUnboundedStringAlternative(type) {
  if ((type.flags & (ts.TypeFlags.String | ts.TypeFlags.TemplateLiteral | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
  if (type.isUnion() || type.isIntersection()) return type.types.some(hasUnboundedStringAlternative);
  return false;
}

function unwrapExpression(expression) {
  let current = expression;
  while (ts.isParenthesizedExpression(current)
    || ts.isAsExpression(current)
    || ts.isTypeAssertionExpression(current)
    || ts.isNonNullExpression(current)
    || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  return current;
}

function isAmbientGlobalThis(expression, checker) {
  if (!ts.isIdentifier(expression) || expression.text !== 'globalThis') return false;
  const symbol = checker.resolveName('globalThis', expression, ts.SymbolFlags.Value, false);
  if (!symbol) return false;
  const declarations = symbol.declarations ?? [];
  return declarations.length === 0 || declarations.every((declaration) => declaration.getSourceFile().isDeclarationFile);
}

function isGlobalThisAlias(expression, checker, seen = new Set()) {
  const current = unwrapExpression(expression);
  if (!ts.isIdentifier(current)) return false;
  if (isAmbientGlobalThis(current, checker)) return true;
  const symbol = checker.getSymbolAtLocation(current);
  if (!symbol || seen.has(symbol)) return false;
  seen.add(symbol);
  const declaration = symbol.valueDeclaration;
  if (!declaration || !ts.isVariableDeclaration(declaration)
    || !ts.isIdentifier(declaration.name)
    || declaration.name.text !== current.text
    || !ts.isVariableDeclarationList(declaration.parent)
    || (declaration.parent.flags & ts.NodeFlags.Const) === 0
    || !declaration.initializer) return false;
  return isGlobalThisAlias(declaration.initializer, checker, seen);
}

function isGlobalThisWindowAccess(expression, checker) {
  const current = unwrapExpression(expression);
  return ts.isPropertyAccessExpression(current)
    && current.name.text === 'window'
    && isGlobalThisAlias(current.expression, checker);
}

function flattenLogicalOr(expression) {
  const current = unwrapExpression(expression);
  if (!ts.isBinaryExpression(current) || current.operatorToken.kind !== ts.SyntaxKind.BarBarToken) return [current];
  return [...flattenLogicalOr(current.left), ...flattenLogicalOr(current.right)];
}

function isUndefinedWindowCheck(expression, checker) {
  const current = unwrapExpression(expression);
  if (!ts.isBinaryExpression(current)
    || ![ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken].includes(current.operatorToken.kind)) return false;
  const left = unwrapExpression(current.left);
  const right = unwrapExpression(current.right);
  const typeofWindow = ts.isTypeOfExpression(left) && isGlobalThisWindowAccess(left.expression, checker) && ts.isStringLiteral(right) && right.text === 'undefined';
  const reversed = ts.isTypeOfExpression(right) && isGlobalThisWindowAccess(right.expression, checker) && ts.isStringLiteral(left) && left.text === 'undefined';
  return typeofWindow || reversed;
}

function isMissingLocalStorageCheck(expression, checker) {
  const current = unwrapExpression(expression);
  if (!ts.isPrefixUnaryExpression(current) || current.operator !== ts.SyntaxKind.ExclamationToken) return false;
  const storage = unwrapExpression(current.operand);
  return ts.isPropertyAccessExpression(storage)
    && storage.name.text === 'localStorage'
    && isGlobalThisWindowAccess(storage.expression, checker);
}

function isWindowCapabilityGuard(statement, checker) {
  if (!ts.isIfStatement(statement)) return false;
  const terms = flattenLogicalOr(statement.expression);
  // Only the existing two-term short-circuit pattern proves the window check
  // runs before localStorage access. An unordered match would accept an early
  // dereference or the unsafe reversed order.
  return terms.length === 2
    && isUndefinedWindowCheck(terms[0], checker)
    && isMissingLocalStorageCheck(terms[1], checker);
}

function exitsImmediately(statement) {
  if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return true;
  return ts.isBlock(statement)
    && statement.statements.length > 0
    && (ts.isReturnStatement(statement.statements.at(-1)) || ts.isThrowStatement(statement.statements.at(-1)));
}

function isInsideWindowGuardCondition(node, checker) {
  let child = node;
  for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isIfStatement(parent) && parent.expression === child) return isWindowCapabilityGuard(parent, checker);
  }
  return false;
}

function isAfterWindowCapabilityGuard(node, checker) {
  let functionLike = node.parent;
  while (functionLike && !(ts.isFunctionLike(functionLike) && functionLike.body)) functionLike = functionLike.parent;
  if (!functionLike || !ts.isBlock(functionLike.body)) return false;
  const body = functionLike.body;
  let containingStatement = node;
  while (containingStatement.parent && containingStatement.parent !== body) containingStatement = containingStatement.parent;
  if (containingStatement.parent !== body) return false;
  const index = body.statements.indexOf(containingStatement);
  return body.statements.slice(0, index).some((statement) => (
    isWindowCapabilityGuard(statement, checker) && exitsImmediately(statement.thenStatement)
  ));
}

function isGuardedWindowCapabilityAccess(node, checker) {
  return isInsideWindowGuardCondition(node, checker) || isAfterWindowCapabilityGuard(node, checker);
}

function assertNoMainBrowserGlobals(program, runtimeSourcePaths, label) {
  const checker = program.getTypeChecker();
  const violations = [];
  for (const sourcePath of runtimeSourcePaths) {
    const sourceFile = program.getSourceFile(sourcePath);
    if (!sourceFile) throw new Error(`${label}: runtime source missing from actual program: ${rel(sourcePath)}`);
    const addViolation = (node, message) => {
      const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      violations.push(`${rel(sourcePath)}(${position.line + 1},${position.character + 1}): ${message}`);
    };
    const visit = (node) => {
      const isPropertyName = node.parent && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
      const isBindingPropertyName = node.parent && ts.isBindingElement(node.parent) && node.parent.propertyName === node;
      if (ts.isIdentifier(node) && !isPropertyName && !isBindingPropertyName
        && domOnlyDeclarations(checker.getSymbolAtLocation(node), checker)) {
        addViolation(node, `ambient ${node.text}`);
      }
      if (ts.isPropertyAccessExpression(node) && isGlobalThisAlias(node.expression, checker)) {
        const property = checker.getPropertyOfType(checker.getTypeAtLocation(node.expression), node.name.text);
        if (domOnlyDeclarations(property, checker)
          && !(node.name.text === 'window' && isGuardedWindowCapabilityAccess(node, checker))) {
          addViolation(node.name, `globalThis property ${JSON.stringify(node.name.text)}`);
        }
      }
      if (ts.isElementAccessExpression(node) && node.argumentExpression && isGlobalThisAlias(node.expression, checker)) {
        const keyType = checker.getTypeAtLocation(node.argumentExpression);
        const propertyNames = stringLiteralPropertyNames(keyType);
        const receiverType = checker.getTypeAtLocation(node.expression);
        for (const propertyName of propertyNames) {
          const property = checker.getPropertyOfType(receiverType, propertyName);
          if (domOnlyDeclarations(property, checker)) {
            addViolation(node.argumentExpression, `computed globalThis property ${JSON.stringify(propertyName)}`);
          }
        }
        if (propertyNames.length === 0 && hasUnboundedStringAlternative(keyType)) {
          addViolation(node.argumentExpression, 'computed globalThis property with an unbounded string key');
        }
      }
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)
        && ts.isVariableDeclaration(node.parent.parent) && node.parent.parent.initializer
        && isGlobalThisAlias(node.parent.parent.initializer, checker)) {
        if (node.dotDotDotToken) {
          addViolation(node, 'globalThis object rest binding');
        } else {
          const propertyName = node.propertyName ?? node.name;
          if (ts.isIdentifier(propertyName) || ts.isStringLiteralLike(propertyName)) {
            const name = propertyName.text;
            const property = checker.getPropertyOfType(checker.getTypeAtLocation(node.parent.parent.initializer), name);
            if (domOnlyDeclarations(property, checker)) {
              addViolation(propertyName, `globalThis binding property ${JSON.stringify(name)}`);
            }
          } else if (ts.isComputedPropertyName(propertyName)) {
            const keyType = checker.getTypeAtLocation(propertyName.expression);
            const propertyNames = stringLiteralPropertyNames(keyType);
            for (const name of propertyNames) {
              const property = checker.getPropertyOfType(checker.getTypeAtLocation(node.parent.parent.initializer), name);
              if (domOnlyDeclarations(property, checker)) {
                addViolation(propertyName.expression, `computed globalThis binding property ${JSON.stringify(name)}`);
              }
            }
            if (propertyNames.length === 0 && hasUnboundedStringAlternative(keyType)) {
              addViolation(propertyName.expression, 'computed globalThis binding with an unbounded string key');
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  if (violations.length) {
    throw new Error(`${label}: browser-global isolation violations: ${violations.join('; ')}`);
  }
}

function assertMainBrowserGlobalSensitivity(options) {
  const probePath = resolve(root, 'src/main/__main-browser-global-isolation-probe__.js');
  const probeText = [
    'const view = { document: 1 };',
    'void view.document;',
    "void view['document'];",
    'void globalThis.document;',
    "void globalThis['document'];",
    'const root = globalThis;',
    'void root.document;',
    "void root['document'];",
    'void document;',
    "const response = new Response('ok'); void response.status;",
    "const url = new URL('https://example.invalid/'); void url.protocol;",
    'const controller = new AbortController(); controller.abort(); void controller.signal;',
    'const runtime = /** @type {typeof globalThis & Record<string, unknown> & {window: {document: {title: string}, localStorage: {getItem(key: string): string | null}}}} */ (globalThis);',
    'function guarded() {',
    "  if (typeof runtime.window === 'undefined' || !runtime.window.localStorage) return;",
    "  return runtime.window.localStorage.getItem('key');",
    '}',
    'function unguarded() {',
    "  return runtime.window.localStorage.getItem('key');",
    '}',
    'function reversedGuardOrder() {',
    "  if (!runtime.window.localStorage || typeof runtime.window === 'undefined') return;",
    "  return runtime.window.localStorage.getItem('key');",
    '}',
    'function earlierDereference() {',
    "  if (runtime.window.document.title || typeof runtime.window === 'undefined' || !runtime.window.localStorage) return;",
    "  return runtime.window.localStorage.getItem('key');",
    '}',
    'function destructuredWindow() {',
    '  const { window: browserWindow } = runtime;',
    "  return browserWindow.localStorage.getItem('key');",
    '}',
    'function dynamicWindowAccess() {',
    "  const computedKey = /** @type {string} */ ('window');",
    '  void runtime[computedKey];',
    '}',
    'function restGlobalAccess() {',
    '  const { ...allGlobals } = runtime;',
    '  void allGlobals;',
    '}',
  ].join('\n') + '\n';
  const probeKey = probePath.toLowerCase();
  const host = ts.createCompilerHost(options);
  const originalFileExists = host.fileExists.bind(host);
  const originalReadFile = host.readFile.bind(host);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  host.fileExists = (path) => resolve(path).toLowerCase() === probeKey || originalFileExists(path);
  host.readFile = (path) => resolve(path).toLowerCase() === probeKey ? probeText : originalReadFile(path);
  host.getSourceFile = (path, languageVersion, onError, shouldCreateNewSourceFile) => (
    resolve(path).toLowerCase() === probeKey
      ? ts.createSourceFile(path, probeText, languageVersion, true, ts.ScriptKind.JS)
      : originalGetSourceFile(path, languageVersion, onError, shouldCreateNewSourceFile)
  );
  const probeProgram = ts.createProgram([probePath], options, host);
  const probeSource = probeProgram.getSourceFiles().find((sourceFile) => resolve(sourceFile.fileName).toLowerCase() === probeKey);
  if (!probeSource) throw new Error('main browser-global sensitivity probe was not loaded through TypeScript resolution');
  const probeDiagnostics = ts.getPreEmitDiagnostics(probeProgram)
    .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
  if (probeDiagnostics.length) {
    const details = probeDiagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')).join('; ');
    throw new Error(`main browser-global sensitivity fixtures did not typecheck under the main options: ${details}`);
  }
  let observedViolations = [];
  try {
    assertNoMainBrowserGlobals(probeProgram, [probePath], 'sensitivity:main-browser-global');
  } catch (error) {
    if (!(error instanceof Error)) throw new Error(`main browser-global sensitivity failed unexpectedly: ${String(error)}`);
    const prefix = 'sensitivity:main-browser-global: browser-global isolation violations: ';
    if (!error.message.startsWith(prefix)) throw new Error(`main browser-global sensitivity rejected for the wrong reason: ${error.message}`);
    observedViolations = error.message.slice(prefix.length).split('; ');
  }
  const probeLines = probeText.split('\n');
  const expectedWindowViolationAt = (lineNumber, occurrence = 0) => {
    const sourceLine = probeLines[lineNumber - 1];
    let offset = -1;
    for (let index = 0; index <= occurrence; index += 1) {
      offset = sourceLine.indexOf('runtime.window', offset + 1);
      if (offset < 0) throw new Error(`window guard sensitivity fixture is missing occurrence ${occurrence + 1} on line ${lineNumber}`);
    }
    return `${rel(probePath)}(${lineNumber},${offset + 'runtime.'.length + 1}): globalThis property "window"`;
  };
  const expectedViolationAt = (lineFragment, token, message) => {
    const lineIndex = probeLines.findIndex((line) => line.includes(lineFragment));
    if (lineIndex < 0) throw new Error(`browser-global sensitivity fixture is missing line fragment ${JSON.stringify(lineFragment)}`);
    const tokenColumn = probeLines[lineIndex].indexOf(token);
    if (tokenColumn < 0) throw new Error(`browser-global sensitivity fixture is missing token ${JSON.stringify(token)}`);
    return `${rel(probePath)}(${lineIndex + 1},${tokenColumn + 1}): ${message}`;
  };
  const expectedViolations = [
    `${rel(probePath)}(4,17): globalThis property "document"`,
    `${rel(probePath)}(5,17): computed globalThis property "document"`,
    `${rel(probePath)}(7,11): globalThis property "document"`,
    `${rel(probePath)}(8,11): computed globalThis property "document"`,
    `${rel(probePath)}(9,6): ambient document`,
    expectedWindowViolationAt(19),
    expectedWindowViolationAt(22, 0),
    expectedWindowViolationAt(22, 1),
    expectedWindowViolationAt(23),
    expectedWindowViolationAt(26, 0),
    expectedWindowViolationAt(26, 1),
    expectedWindowViolationAt(26, 2),
    expectedWindowViolationAt(27),
    expectedViolationAt('const { window: browserWindow } = runtime;', 'window', 'globalThis binding property "window"'),
    expectedViolationAt('void runtime[computedKey];', 'computedKey', 'computed globalThis property with an unbounded string key'),
    expectedViolationAt('const { ...allGlobals } = runtime;', '...allGlobals', 'globalThis object rest binding'),
  ];
  if (JSON.stringify(observedViolations) !== JSON.stringify(expectedViolations)) {
    throw new Error(`main browser-global sensitivity mismatch: expected ${JSON.stringify(expectedViolations)}; observed ${JSON.stringify(observedViolations)}`);
  }
}

function assertCoverageEnforcementWired() {
  const sourceText = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const sourceFile = ts.createSourceFile('typecheck-main-surface.mjs', sourceText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const calls = new Set();
  const typeSupportCalls = new Set();
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.getText(sourceFile) === 'assertInventory') {
      calls.add(node.arguments.map((argument) => argument.getText(sourceFile)).join(','));
    }
    if (ts.isCallExpression(node) && node.expression.getText(sourceFile) === 'assertExplicitTypeSupport') {
      typeSupportCalls.add(node.arguments.map((argument) => argument.getText(sourceFile)).join(','));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (!calls.has('expected,configured,actual')) {
    throw new Error('actual-program coverage enforcement call was removed from the main checker');
  }
  if (!calls.has('[probe],rootsWithoutProbe,sourcesWithoutProbe')) {
    throw new Error('actual-program coverage sensitivity call was removed from the main checker');
  }
  if (!typeSupportCalls.has('expectedTypeSupport,configured,actual')) {
    throw new Error('explicit type support enforcement call was removed from the main checker');
  }
  if (!typeSupportCalls.has('expectedTypeSupport,configuredWithoutTypeSupport,sourcesWithoutTypeSupport')) {
    throw new Error('explicit type support omission sensitivity call was removed from the main checker');
  }
}

const read = ts.readConfigFile(configPath, (path) => readFileSync(path, 'utf8'));
if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'));
const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, root, undefined, configPath);
if (parsed.errors.length) throw new Error(parsed.errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n'));
assertOptions(parsed.options);
assertCoverageEnforcementWired();
for (const option of strictSuboptions) {
  try {
    assertOptions({ ...parsed.options, [option]: false });
  } catch (error) {
    if (error instanceof Error && error.message.includes(`${option}=false`)) continue;
    throw new Error(`strict-option sensitivity ${option}: wrong rejection: ${error instanceof Error ? error.message : String(error)}`);
  }
  throw new Error(`strict-option sensitivity failed to reject ${option}=false`);
}
for (const [option, value, expected] of [
  ['checkJs', false, 'checkJs=false'],
  ['noEmit', false, 'noEmit=false'],
  ['skipLibCheck', true, 'skipLibCheck=true'],
]) {
  try {
    assertOptions({ ...parsed.options, [option]: value });
  } catch (error) {
    if (error instanceof Error && error.message.includes(expected)) continue;
    throw new Error(`option sensitivity ${option}: wrong rejection: ${error instanceof Error ? error.message : String(error)}`);
  }
  throw new Error(`option sensitivity failed to reject ${option}=${value}`);
}
for (const [label, libs] of [
  ['missing-dom', ['lib.es2022.d.ts']],
  ['extra-dom-iterable', ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts']],
]) {
  try {
    assertOptions({ ...parsed.options, lib: libs });
  } catch (error) {
    if (error instanceof Error && error.message.includes('lib=')) continue;
    throw new Error(`library sensitivity ${label}: wrong rejection: ${error instanceof Error ? error.message : String(error)}`);
  }
  throw new Error(`library sensitivity failed to reject ${label}`);
}
const expected = inventory(resolve(root, 'src/main'));
// This declaration is a source-backed Electron Vite global type used by main
// modules. Keep it explicit as compiler support, outside the production JS
// inventory and its coverage count.
const expectedTypeSupport = [resolve(root, 'src/main/importMeta.d.ts')];
const configured = new Set(parsed.fileNames.map((path) => resolve(path)));
const mainDirectory = resolve(root, 'src/main');
const expectedTypeSupportFiles = new Set([resolve(root, 'src/main/importMeta.d.ts')]);
const configuredFiles = parsed.fileNames.map((path) => resolve(path));
const configuredTypeSupportFiles = new Set(configuredFiles.filter((path) => path.endsWith('.d.ts')));
const missingRoots = expected.filter((path) => !configured.has(path));
const missingTypeSupport = expectedTypeSupport.filter((path) => !configured.has(path));
const allowedConfiguredPaths = new Set([...expected, ...expectedTypeSupport]);
const extraRoots = parsed.fileNames.map((path) => resolve(path)).filter((path) => path.startsWith(resolve(root, 'src/main') + sep) && !allowedConfiguredPaths.has(path));
if (missingRoots.length || missingTypeSupport.length || extraRoots.length) {
  throw new Error(`configured source inventory mismatch: missing production roots=${missingRoots.map(rel).join(', ')}; missing explicit type support=${missingTypeSupport.map(rel).join(', ')}; unexpected roots=${extraRoots.map(rel).join(', ')}`);
}

const program = ts.createProgram(parsed.fileNames, parsed.options);
const actual = new Set(program.getSourceFiles().map((file) => resolve(file.fileName)));
assertInventory(expected, configured, actual);
assertExplicitTypeSupport(expectedTypeSupport, configured, actual);
for (const path of expectedTypeSupport) {
  const sourceFile = program.getSourceFile(path);
  if (!sourceFile?.isDeclarationFile) throw new Error(`explicit type support is not a declaration file: ${rel(path)}`);
}
const configuredWithoutTypeSupport = new Set(configured);
const sourcesWithoutTypeSupport = new Set(actual);
for (const path of expectedTypeSupport) {
  configuredWithoutTypeSupport.delete(path);
  sourcesWithoutTypeSupport.delete(path);
}
let typeSupportOmissionDetected = false;
try {
  assertExplicitTypeSupport(expectedTypeSupport, configuredWithoutTypeSupport, sourcesWithoutTypeSupport);
} catch (error) {
  typeSupportOmissionDetected = error instanceof Error
    && error.message.includes('missing configured roots')
    && error.message.includes('missing actual program sources');
}
if (!typeSupportOmissionDetected) throw new Error('explicit type support sensitivity failed to detect an omitted support root/source');
for (const path of expected) {
  const sourceFile = program.getSourceFile(path);
  if (!sourceFile) throw new Error(`production source missing from actual compiler program: ${rel(path)}`);
  assertJsChecked(sourceFile, parsed.options, rel(path));
}
const mainRootSet = new Set(expected);
const importedLocalJs = program.getSourceFiles()
  .map((file) => resolve(file.fileName))
  .filter((path) => path.startsWith(resolve(root, 'src') + sep) && path.endsWith('.js') && !mainRootSet.has(path));
for (const path of importedLocalJs) {
  const sourceFile = program.getSourceFile(path);
  if (!sourceFile) throw new Error(`imported local JavaScript missing from compiler program: ${rel(path)}`);
  assertJsChecked(sourceFile, parsed.options, `imported:${rel(path)}`);
}
const sharedDirectory = resolve(root, 'src/shared');
const runtimeSourcePaths = program.getSourceFiles()
  .map((file) => resolve(file.fileName))
  .filter((path) => !program.getSourceFile(path)?.isDeclarationFile
    && (path.startsWith(mainDirectory + sep) || path.startsWith(sharedDirectory + sep)));
assertNoMainBrowserGlobals(program, runtimeSourcePaths, 'main runtime isolation');
assertMainBrowserGlobalSensitivity(parsed.options);
const probe = expected[0];
const rootsWithoutProbe = new Set(configured);
const sourcesWithoutProbe = new Set(actual);
rootsWithoutProbe.delete(probe);
sourcesWithoutProbe.delete(probe);
let omissionDetected = false;
try {
  assertInventory([probe], rootsWithoutProbe, sourcesWithoutProbe);
} catch (error) {
  omissionDetected = error instanceof Error && error.message.includes('missing configured roots') && error.message.includes('missing actual program sources');
}
if (!omissionDetected) throw new Error('actual-program inventory sensitivity failed to detect an omitted source/root');
const uncheckedProbe = ts.createSourceFile(
  'main-checkjs-probe.js',
  '// @ts-nocheck\nexport const unchecked = true;\n',
  ts.ScriptTarget.ES2022,
  true,
  ts.ScriptKind.JS,
);
let checkJsSensitivityDetected = false;
try {
  assertJsChecked(uncheckedProbe, parsed.options, 'sensitivity:main-checkjs');
} catch (error) {
  checkJsSensitivityDetected = error instanceof Error && error.message.includes('not checked');
}
if (!checkJsSensitivityDetected) throw new Error('actual CheckJs enforcement sensitivity failed to reject an unchecked JavaScript source');
console.log(`[typecheck-main-surface] checked production roots: ${expected.length}; actual program source files: ${actual.size}`);
console.log(`[typecheck-main-surface] imported local JS files outside src/main inventory: ${importedLocalJs.length} (checked but not counted as src/main production coverage)`);
console.log(`[typecheck-main-surface] runtime isolation: scanned ${runtimeSourcePaths.length} actual src/main/src/shared files; no unguarded DOM-only or unbounded global acquisitions were found`);
console.log('[typecheck-main-surface] sensitivity: browser-global probes typechecked; direct/computed/alias/destructured acquisitions, unbounded keys, global rest bindings, and unsafe window access were rejected, while local properties, guarded shared storage access, and Node Response/URL/AbortController members passed');
console.log(`[typecheck-main-surface] sensitivity: detected omitted root and actual program source (${rel(probe)})`);
console.log(`[typecheck-main-surface] sensitivity: detected an omitted explicit support root and actual source (${expectedTypeSupport.map(rel).join(', ')})`);
console.log('[typecheck-main-surface] sensitivity: verified the real and omission-probe paths both call the same inventory assertion');
console.log('[typecheck-main-surface] sensitivity: detected @ts-nocheck through the same TypeScript API enforcement');
console.log(`[typecheck-main-surface] sensitivity: rejected each of ${strictSuboptions.length} weakened strict sub-options, disabled checkJs/noEmit/skipLibCheck, missing DOM, and extra libraries`);

const diagnostics = ts.getPreEmitDiagnostics(program);
const errors = diagnostics.filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
const byFile = new Map();
const byCode = new Map();
const diagnosticCountsByFile = new Map();
for (const diagnostic of errors) {
  const file = diagnostic.file ? rel(diagnostic.file.fileName) : '<no-file>';
  diagnosticCountsByFile.set(file, (diagnosticCountsByFile.get(file) ?? 0) + 1);
  const item = byFile.get(file) ?? { count: 0, samples: [] };
  item.count++;
  if (item.samples.length < 3) {
    const pos = diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start) : null;
    const location = pos ? `(${pos.line + 1},${pos.character + 1})` : '';
    item.samples.push(`${file}${location} TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
  }
  byFile.set(file, item);
  byCode.set(diagnostic.code, (byCode.get(diagnostic.code) ?? 0) + 1);
}
const evidenceDirectory = resolve(root, 'docs/engineering/typescript-migration/evidence');
mkdirSync(evidenceDirectory, { recursive: true });
const coverageStamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
const coveragePath = resolve(evidenceDirectory, `L02-main-surface-coverage-${coverageStamp}.csv`);
const diagnosticsPath = resolve(evidenceDirectory, `L02-main-surface-diagnostics-${coverageStamp}.jsonl`);
const csv = (value) => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
const coverage = [['path', 'runtime', 'explicit_root', 'actual_program_source', 'checkJs', 'error_count']];
for (const path of expected) coverage.push([rel(path), 'electron-main-node', configured.has(path), actual.has(path), parsed.options.checkJs, diagnosticCountsByFile.get(rel(path)) ?? 0]);
writeFileSync(coveragePath, `${coverage.map((row) => row.map(csv).join(',')).join('\n')}\n`);
const diagnosticRecords = errors.map((diagnostic) => {
  const start = diagnostic.start ?? null;
  const location = diagnostic.file && start !== null
    ? diagnostic.file.getLineAndCharacterOfPosition(start)
    : null;
  return {
    recordType: 'diagnostic',
    path: diagnostic.file ? rel(diagnostic.file.fileName) : null,
    line: location ? location.line + 1 : null,
    column: location ? location.character + 1 : null,
    start,
    length: diagnostic.length ?? null,
    code: diagnostic.code,
    category: ts.DiagnosticCategory[diagnostic.category]?.toLowerCase() ?? String(diagnostic.category),
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
  };
});
if (diagnosticRecords.length !== errors.length) throw new Error('main diagnostic sidecar count mismatch');
const rootsWithErrors = expected.filter((path) => (diagnosticCountsByFile.get(rel(path)) ?? 0) > 0).length;
const countsByCode = Object.fromEntries([...byCode].map(([code, count]) => [`TS${code}`, count]));
const diagnosticMetadata = {
  recordType: 'metadata',
  profile: 'L02-main-surface',
  typescriptVersion: ts.version,
  configPath: rel(configPath),
  configSha256: createHash('sha256').update(readFileSync(configPath)).digest('hex'),
  productionInventory: {
    coverageCsvPath: rel(coveragePath),
    coverageCsvSha256: createHash('sha256').update(readFileSync(coveragePath)).digest('hex'),
    rootListSha256: createHash('sha256').update(JSON.stringify(expected.map(rel))).digest('hex'),
  },
  explicitTypeSupportFiles: expectedTypeSupport.map(rel),
  inventory: {
    productionRoots: expected.length,
    actualProgramSourceFiles: actual.size,
    explicitTypeSupportFiles: [...actualTypeSupportFiles].map(rel),
    importedLocalJavaScriptOutsideRoots: importedLocalJs.length,
    productionRootsWithDiagnostics: rootsWithErrors,
    productionRootsWithoutDiagnostics: expected.length - rootsWithErrors,
  },
  diagnosticCount: errors.length,
  countsByCode,
};
const diagnosticLines = [diagnosticMetadata, ...diagnosticRecords].map((record) => JSON.stringify(record));
if (diagnosticLines.length - 1 !== errors.length) throw new Error('main diagnostic sidecar length does not match reported error count');
writeFileSync(diagnosticsPath, `${diagnosticLines.join('\n')}\n`);
console.log(`[typecheck-main-surface] production coverage inventory: ${rel(coveragePath)}`);
console.log(`[typecheck-main-surface] complete diagnostic sidecar: ${rel(diagnosticsPath)} (${diagnosticRecords.length} records)`);
console.log(`[typecheck-main-surface] errors: ${errors.length}; codes: ${[...byCode].sort((a, b) => b[1] - a[1]).map(([code, count]) => `TS${code}=${count}`).join(', ')}`);
for (const [file, item] of [...byFile].sort((a, b) => b[1].count - a[1].count)) {
  console.log(`  ${file}: ${item.count}`);
  for (const sample of item.samples) console.log(`    ${sample}`);
}
if (errors.length) process.exitCode = 1;
else console.log(`[typecheck-main-surface] PASS: all ${expected.length} maintained src/main JavaScript modules are checked under strict NodeNext.`);
