// Exercise the normal chat flow using the provider SDK's published test data.
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';

const revision='863cb9ddae2e29921606748f20eb6208cdf158cc';
const files=[
  ['offer','Offers/mockOffer.ts','mockOffer','0191b61ffcb22b78a127ce5582d2f099137ae953c9a83012d874dcdf4de2a4b3'],
  ['order','Orders/mockOrders.ts','mockOnHoldOrders','846da605dc0f5ebc18edff603497e955c7c36145c57596c629931b514127d8c5'],
];

function jsonLiteral(node) {
  if(ts.isObjectLiteralExpression(node))return Object.fromEntries(node.properties.map(property=>{
    if(!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)))throw Error('Expected a static fixture property');
    return [property.name.text,jsonLiteral(property.initializer)];
  }));
  if(ts.isArrayLiteralExpression(node))return node.elements.map(jsonLiteral);
  if(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))return node.text;
  if(ts.isNumericLiteral(node))return Number(node.text);
  if(ts.isPrefixUnaryExpression(node) && node.operator===ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand))return -Number(node.operand.text);
  if(node.kind===ts.SyntaxKind.TrueKeyword)return true;
  if(node.kind===ts.SyntaxKind.FalseKeyword)return false;
  if(node.kind===ts.SyntaxKind.NullKeyword)return null;
  throw Error('Expected JSON in the published SDK fixture');
}

const fixture={};
for(const [kind,path,variable,digest] of files){
  const url='https://raw.githubusercontent.com/duffelhq/duffel-api-javascript/'+revision+'/src/booking/'+path;
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw Error('Could not read the pinned Duffel fixture');
  const source=await response.text();
  if(createHash('sha256').update(source).digest('hex')!==digest)throw Error('Published fixture content changed');
  const ast=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true);
  const declaration=ast.statements.filter(ts.isVariableStatement).flatMap(s=>Array.from(s.declarationList.declarations)).find(d=>ts.isIdentifier(d.name) && d.name.text===variable);
  if(!declaration?.initializer)throw Error('Published fixture is missing');
  const data=jsonLiteral(declaration.initializer);
  fixture[kind]=kind==='order'?data[0]:data;
}
const directory=await mkdtemp(join(tmpdir(),'oron-duffel-fixture-'));
try{
  const path=join(directory,'sdk.json');
  await writeFile(path,JSON.stringify(fixture));
  const child=spawnSync(process.execPath,['--experimental-loader','./tests/node-loader.mjs','--test','--test-name-pattern=travel chat reviews','tests/jobs.test.ts'],{
    stdio:'inherit',env:{...process.env,ORON_DUFFEL_SDK_FIXTURE:path},
  });
  if(child.error)throw child.error;
  process.exitCode=child.status??1;
}finally{await rm(directory,{recursive:true,force:true});}
