import {sourceHash} from './publication.mjs';

const isFunction = node => ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node?.type);
const exportedName = specifier => specifier?.name ?? specifier?.value;
function reject(message) { throw Error(`浏览器画法 renderParts：${message}`); }

function bindings(pattern, names) {
  if (!pattern) return;
  switch (pattern.type) {
    case 'Identifier': names.add(pattern.name); break;
    case 'ObjectPattern': for (const prop of pattern.properties) bindings(prop.value ?? prop.argument, names); break;
    case 'ArrayPattern': for (const item of pattern.elements) bindings(item, names); break;
    case 'RestElement': bindings(pattern.argument, names); break;
    case 'AssignmentPattern': bindings(pattern.left, names); break;
  }
}
function declarations(node, names) {
  if (node?.type === 'VariableDeclaration') {
    for (const item of node.declarations) bindings(item.id, names);
  } else if (node?.type === 'FunctionDeclaration' || node?.type === 'ClassDeclaration') bindings(node.id, names);
}
function exportsParts(stmt) {
  if (exportedName(stmt.exported) === 'renderParts') return true;
  if (stmt.type !== 'ExportNamedDeclaration') return false;
  const names = new Set();
  declarations(stmt.declaration, names);
  return names.has('renderParts') || stmt.specifiers.some(s => exportedName(s.exported) === 'renderParts');
}

// Module evaluation may only compute values from previously initialized scalars.
// Flat literal collections are checked separately and can only expose their scalar members.
function scalar(node, scalars) {
  switch (node?.type) {
    case 'Literal': return !node.regex;
    case 'Identifier': return scalars.has(node.name);
    case 'UnaryExpression': return node.operator !== 'delete' && scalar(node.argument, scalars);
    case 'BinaryExpression': return !['in', 'instanceof'].includes(node.operator) && scalar(node.left, scalars) && scalar(node.right, scalars);
    case 'LogicalExpression': return scalar(node.left, scalars) && scalar(node.right, scalars);
    case 'ConditionalExpression': return [node.test, node.consequent, node.alternate].every(n => scalar(n, scalars));
    case 'TemplateLiteral': return node.expressions.every(n => scalar(n, scalars));
    default: return false;
  }
}
function collection(node, scalars) {
  if (node?.type === 'ArrayExpression') return node.elements.every(n => n && scalar(n, scalars));
  if (node?.type !== 'ObjectExpression') return false;
  return node.properties.every(p => p.type === 'Property' && !p.computed && p.kind === 'init' &&
    !p.method && exportedName(p.key) !== '__proto__' && scalar(p.value, scalars));
}
const arrayCallbacks = new Set(['map', 'flatMap', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex',
  'some', 'every', 'forEach', 'reduce', 'reduceRight', 'sort']);
function freshArrayCallback(call, node) {
  const method = call?.callee;
  return call?.type === 'CallExpression' && call.arguments[0] === node && method.type === 'MemberExpression' &&
    method.object.type === 'ArrayExpression' && !method.computed && arrayCallbacks.has(method.property.name);
}
function children(node, visit) {
  for (const [key, value] of Object.entries(node)) {
    if (Array.isArray(value)) { for (const child of value) if (child?.type) visit(child, key); }
    else if (value?.type) visit(value, key);
  }
}
function functionVars(node, names) {
  if (isFunction(node) || ['ClassDeclaration', 'ClassExpression'].includes(node.type)) return;
  if (node.type === 'VariableDeclaration' && node.kind === 'var') declarations(node, names);
  children(node, child => functionVars(child, names));
}
function references(tree, definitions) {
  const used = new Set();
  function walk(node, locals, parent, key, writing = false) {
    if (node.type === 'Identifier') {
      // Non-computed keys are names, including the key half of shorthand {value}.
      if ((key === 'property' || key === 'key') && !parent.computed || key === 'label') return;
      if (locals.has(node.name)) return;
      if (node.name === 'eval') reject('不支持动态 eval');
      const def = definitions.get(node.name);
      if (def) {
        used.add(node.name);
        if (writing) reject(`不能写入顶层依赖 ${node.name}`);
        if (def.data && !(parent?.type === 'MemberExpression' && key === 'object'))
          reject(`顶层集合 ${node.name} 仅支持读取标量成员`);
        const directCall = parent?.type === 'CallExpression' && key === 'callee';
        if (isFunction(def.value) && !directCall && !freshArrayCallback(parent, node))
          reject(`顶层函数 ${node.name} 需要直接调用或用作数组字面量的标准回调`);
      }
      return;
    }
    if (node.type === 'ImportExpression' || node.type === 'MetaProperty' && node.meta.name === 'import')
      reject('不支持动态模块依赖');
    if (isFunction(node)) {
      const params = new Set(locals);
      if (node.type !== 'ArrowFunctionExpression') params.add('arguments');
      // Function declarations close over their outer binding. Named function expressions own theirs.
      if (node.type === 'FunctionExpression') {
        if (node.id && tree === node) reject('顶层 const 函数请使用箭头、匿名表达式或命名函数声明');
        bindings(node.id, params);
      }
      for (const p of node.params) bindings(p, params);
      for (const p of node.params) walk(p, params, node, 'params');
      const body = new Set(params);
      functionVars(node.body, body);
      walk(node.body, body, node, 'body');
      return;
    }
    if (node.type === 'BlockStatement' || node.type === 'StaticBlock') {
      locals = new Set(locals);
      for (const statement of node.body) declarations(statement, locals);
    } else if (node.type === 'CatchClause' || ['ForStatement', 'ForOfStatement', 'ForInStatement'].includes(node.type)) {
      locals = new Set(locals);
      if (node.param) bindings(node.param, locals);
      declarations(node.init ?? node.left, locals);
    } else if (node.type === 'ClassExpression' && node.id) {
      locals = new Set(locals); bindings(node.id, locals);
    } else if (node.type === 'SwitchStatement') {
      walk(node.discriminant, locals, node, 'discriminant');
      locals = new Set(locals);
      for (const branch of node.cases) for (const statement of branch.consequent) declarations(statement, locals);
      for (const branch of node.cases) walk(branch, locals, node, 'cases');
      return;
    }
    if (node.type === 'MemberExpression' && node.object.type === 'Identifier' && !locals.has(node.object.name)) {
      const data = definitions.get(node.object.name)?.data;
      if (data) {
        const name = node.computed ? node.property.value : node.property.name;
        const hasMember = data.type === 'ArrayExpression' ? name === 'length' || /^(0|[1-9]\d*)$/.test(name) :
          data.properties.some(p => String(exportedName(p.key)) === String(name));
        if (writing || node.computed && node.property.type !== 'Literal' || !hasMember)
          reject(`顶层集合 ${node.object.name} 只支持静态读取标量成员`);
      }
    }
    children(node, (child, field) => {
      const target = node.type === 'AssignmentExpression' && field === 'left' ||
        ['ForInStatement', 'ForOfStatement'].includes(node.type) && field === 'left' ||
        node.type === 'UpdateExpression' || node.type === 'UnaryExpression' && node.operator === 'delete';
      const nestedTarget = writing && (['ObjectPattern','ArrayPattern','RestElement'].includes(node.type) ||
        node.type === 'Property' && field === 'value' || node.type === 'AssignmentPattern' && field === 'left' ||
        node.type === 'MemberExpression' && field === 'object');
      walk(child, locals, node, field, target || nestedTarget);
    });
  }
  walk(tree, new Set());
  return used;
}

// Called only on immutable, parsed source. Legacy modules keep their original whole-module offer.
export function renderPartFingerprints(source, program) {
  if (!program.body.some(exportsParts)) return;
  const definitions = new Map(), scalars = new Set(), exports = new Set();
  let table;
  function define(name, value, declaration) {
    definitions.set(name, {value, hash:sourceHash(source.slice(declaration.start, declaration.end))});
  }
  for (const stmt of program.body) {
    const exported = stmt.type === 'ExportNamedDeclaration';
    const node = exported ? stmt.declaration : stmt;
    if (node?.type === 'EmptyStatement') continue;
    if (node?.type === 'ImportDeclaration') {
      if (!node.specifiers.length) reject('不支持仅产生副作用的导入');
      for (const spec of node.specifiers) {
        const name = spec.local.name;
        // Static URLs resolve to one browser ESM instance across all render snapshots.
        const identity = [node.source.value, spec.type, exportedName(spec.imported), name];
        definitions.set(name, {hash:sourceHash(JSON.stringify(identity)), refs:[]});
      }
    } else if (node?.type === 'FunctionDeclaration') {
      define(node.id.name, node, node);
      if (exported) exports.add(node.id.name);
    } else if (node?.type === 'VariableDeclaration' && node.kind === 'const') {
      for (const item of node.declarations) {
        if (item.id.type !== 'Identifier') reject('顶层常量需要静态名称');
        const name = item.id.name;
        if (name === 'renderParts') {
          if (!exported || item.init?.type !== 'ObjectExpression') reject('需要 export const renderParts = {稳定 ID: 顶层工厂}');
          table = item.init;
        } else if (scalar(item.init, scalars)) {
          scalars.add(name);
        } else if (!isFunction(item.init) && !collection(item.init, scalars)) {
          reject(`顶层常量 ${name} 需要无副作用的标量表达式或只读标量集合`);
        }
        define(name, item.init, item);
        if (name !== 'renderParts' && ['ArrayExpression','ObjectExpression'].includes(item.init.type)) {
          if (exported) reject(`顶层集合 ${name} 不能导出可变引用`);
          definitions.get(name).data = item.init;
        }
        if (exported) exports.add(name);
      }
    } else reject('模块顶层仅支持静态导入、命名函数、只读常量和静态部件表');
  }
  if (!table) reject('需要 export const renderParts = {稳定 ID: 顶层工厂}');
  function rootFunction(name) {
    const root = definitions.get(name)?.value;
    if (!exports.has(name) || root?.type !== 'FunctionDeclaration' || root.generator) reject(`需要 export function ${name}(ctx)`);
    return name;
  }
  const legacyRoot = rootFunction('createScene');
  const root = exports.has('createRenderRoot') ? rootFunction('createRenderRoot') : legacyRoot;
  const factories = new Map();
  for (const prop of table.properties) {
    const id = exportedName(prop.key), factory = definitions.get(prop.value?.name)?.value;
    if (prop.type !== 'Property' || prop.kind !== 'init' || prop.method || prop.computed || typeof id !== 'string' || !id ||
        id === '__proto__' || factories.has(id) || prop.value.type !== 'Identifier' || !isFunction(factory) || factory.async || factory.generator)
      reject('部件表需要唯一的静态 ID 和顶层工厂函数');
    if (factory.type !== 'FunctionDeclaration' && factory.start > prop.start) reject(`部件 ${id} 的工厂尚未初始化`);
    factories.set(id, prop.value.name);
  }
  function fingerprint(name) {
    const visited = new Set(), pending = [name];
    while (pending.length) {
      const current = pending.pop();
      if (visited.has(current)) continue;
      if (current === 'renderParts') reject('骨架或部件不能引用整个 renderParts 表');
      visited.add(current);
      const definition = definitions.get(current);
      definition.refs ??= references(definition.value, definitions);
      for (const dependency of definition.refs) pending.push(dependency);
    }
    const closure = [...visited].sort().map(key => [key, definitions.get(key).hash]);
    return sourceHash(JSON.stringify([name, closure]));
  }
  return {root:fingerprint(root), entries:Object.fromEntries([...factories].map(([id, name]) => [id, fingerprint(name)]))};
}
