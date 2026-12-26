import fs from 'node:fs';
import ts from 'typescript';

// 仅读取声明中的数据，不 import、执行或编译小程序代码。
export function readMock(root) {
  const declarations = new Map();
  for (const file of ['species.ts', 'bouquets.ts']) {
    const source = ts.createSourceFile(file, fs.readFileSync(new URL(file, root), 'utf8'), ts.ScriptTarget.Latest);
    if (source.parseDiagnostics.length) throw new Error(file + ' 语法错误');
    for (const stmt of source.statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const d of stmt.declarationList.declarations) declarations.set(d.name.text, d.initializer);
      }
      if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === 'buildSpeciesStem') {
        const obj = stmt.body.statements.find(ts.isReturnStatement)?.expression;
        const props = new Map(obj?.properties?.map(p => [p.name?.text, p.initializer?.getText(source)]));
        for (const key of ['petSafe', 'petLabel', 'name', 'latin', 'speciesId']) {
          if (props.get(key) !== 'sp.' + (key === 'speciesId' ? 'id' : key)) throw new Error('分卡未从母库派生 ' + key);
        }
        declarations.set('stemBuilder', true);
      }
    }
  }
  function literal(expr) {
    if (!expr) throw new Error('缺少 Mock 声明');
    if (ts.isStringLiteralLike(expr)) return expr.text;
    if (expr.kind === ts.SyntaxKind.TrueKeyword || expr.kind === ts.SyntaxKind.FalseKeyword) return expr.kind === ts.SyntaxKind.TrueKeyword;
    if (ts.isArrayLiteralExpression(expr)) return expr.elements.map(literal);
    if (ts.isIdentifier(expr) && expr.text.startsWith('STEMS_')) {
      const array = declarations.get(expr.text);
      if (!array || !ts.isArrayLiteralExpression(array)) throw new Error('未知分卡数组');
      return array.elements.map(call => {
        if (!ts.isCallExpression(call) || call.expression.text !== 'buildSpeciesStem' || !declarations.has('stemBuilder')) {
          throw new Error('未知分卡构造器');
        }
        return literal(call.arguments[0]);
      });
    }
    if (ts.isObjectLiteralExpression(expr)) {
      const data = {};
      for (const p of expr.properties) {
        if (!ts.isPropertyAssignment(p)) throw new Error('Mock 对象需要静态属性');
        const k = p.name.text;
        if (!['id', 'name', 'latin', 'petSafe', 'petLabel', 'speciesIds', 'stems', 'materialType'].includes(k)) continue;
        if (Object.hasOwn(data, k)) throw new Error('重复 Mock 属性 ' + k);
        data[k] = literal(p.initializer);
      }
      return data;
    }
    throw new Error('不支持的非静态 Mock 数据');
  }
  return { species: literal(declarations.get('MOCK_SPECIES')), bouquets: literal(declarations.get('MOCK_BOUQUETS')) };
}
