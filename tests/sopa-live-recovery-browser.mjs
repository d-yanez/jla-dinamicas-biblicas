import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {extname, resolve} from 'node:path';
import {chromium} from 'playwright';
import * as M from '../src/core/sopa-live-setup.js';
const root=resolve(new URL('..',import.meta.url).pathname), key='jla.v2.sopa.liveSetup';
const hash=x=>createHash('sha256').update(x).digest('hex');
const server=createServer(async(req,res)=>{try{const path=resolve(root,'.'+new URL(req.url,'http://127.0.0.1').pathname.replace(/\/$/,'/index.html')); if(!path.startsWith(root+'/'))throw Error('outside'); const bytes=await readFile(path);res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'})[extname(path)]??'application/octet-stream'}).end(bytes);}catch{res.writeHead(404).end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base=`http://127.0.0.1:${server.address().port}`, route=base+'/#/juego/sopa/multijugador';
const browser=await chromium.launch({channel:'chrome'});let passed=0,failed=0;
async function check(name,fn){if(process.env.JLA_PROBE_FILTER&&!name.includes(process.env.JLA_PROBE_FILTER))return;try{await fn();console.log('ok - '+name);passed++;}catch(e){console.error('not ok - '+name+'\n'+e.stack);failed++;}}
async function newPage(init,arg){const context=await browser.newContext();context.setDefaultTimeout(5000); if(init)await context.addInitScript(init,arg); const page=await context.newPage();await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort()); await page.goto(route);await page.getByRole('heading',{name:'Configurar tablero de sopa de letras'}).waitFor();return {context,page};}
const raw=p=>p.evaluate(k=>localStorage.getItem(k),key);
try{
 await check('S2 recovery after rejected save persists exact in-memory approval',async()=>{
  const {context,page}=await newPage(k=>{const original=Storage.prototype.setItem;let writes=0;Storage.prototype.setItem=function(name,value){if(name===k&&++writes<=3)throw new DOMException('denied','QuotaExceededError');return original.call(this,name,value);};},key);
  try{
   const before=hash((await raw(page))??'null');
   await page.getByLabel('Palabra 1',{exact:true}).fill('AMOR');
   await page.getByRole('button',{name:'Generar 3 variantes',exact:true}).click();
   await page.getByRole('button',{name:'Aprobar esta variante',exact:true}).click();
   assert.equal(await page.getByLabel('Palabra 1',{exact:true}).inputValue(),'AMOR');
   assert.equal(hash((await raw(page))??'null'),before);
   assert.match(await page.locator('.live-setup__status').textContent(),/^No se guardó: El navegador rechazó el guardado\./);
   const frozen=await page.locator('.live-setup__frozen').textContent(); console.log('observed frozen='+frozen);
   assert.doesNotMatch(frozen,/aprobado y guardado/u,'failed persistence must not claim saved');
   assert.match(frozen,/aprobado solo en esta pantalla/u); assert.match(frozen,/se pierde al recargar/u);
   const grid=await page.locator('.live-setup__grid .sopa-grid__cell').allTextContents();
   assert.equal(grid.length,144);
   await page.getByRole('button',{name:/Variante 1/u}).click();
   assert.match(await page.locator('.live-setup__frozen').textContent(),/aprobado y guardado/u);
   assert.equal(await page.locator('.live-setup__status').textContent(),'Guardado en este navegador.');
   const stored=await raw(page), record=JSON.parse(stored);
   assert.equal(record.approvedVariantId,record.previews[0].id); assert.equal(record.selectedVariantId,record.approvedVariantId);
   assert.equal(record.words[0].text,'AMOR');assert.equal(record.previews[0].grid,grid.join(''));
   await page.reload();await page.getByRole('heading',{name:'Configurar tablero de sopa de letras'}).waitFor();
   assert.equal(await raw(page),stored);assert.equal(await page.getByLabel('Palabra 1',{exact:true}).inputValue(),'AMOR');
   assert.deepEqual(await page.locator('.live-setup__grid .sopa-grid__cell').allTextContents(),grid);
   assert.match(await page.locator('.live-setup__frozen').textContent(),/aprobado y guardado/u);
   console.log('observed recovery: successful selection write; exact stored bytes and 144-cell board survive reload');

  }finally{await context.close();}
 });
 await check('S2 browser blocked read is visible and edits survive on screen',async()=>{
  const {context,page}=await newPage(k=>{const get=Storage.prototype.getItem; Storage.prototype.getItem=function(name){if(name===k)throw new DOMException('denied','SecurityError');return get.call(this,name);}; const set=Storage.prototype.setItem;Storage.prototype.setItem=function(name,value){if(name===k)throw new DOMException('denied','SecurityError');return set.call(this,name,value);};},key);
  try{assert.match(await page.locator('.live-setup__status').textContent(),/no permitió leer la configuración guardada/u);await page.getByLabel('Palabra 8',{exact:true}).fill('ESPERANZA');assert.equal(await page.getByLabel('Palabra 8',{exact:true}).inputValue(),'ESPERANZA');assert.match(await page.locator('.live-setup__status').textContent(),/No se guardó/u);}finally{await context.close();}
 });
 await check('S1/S2 browser blank/duplicate validation, difficulty invalidation and classic-key isolation',async()=>{
  const {context,page}=await newPage(()=>localStorage.setItem('unrelated','unchanged'));
  try{
   await page.getByRole('button',{name:'Generar 3 variantes',exact:true}).click();await page.getByRole('button',{name:'Aprobar esta variante',exact:true}).click();
   await page.getByRole('radio',{name:/Difícil/u}).check();
   let r=JSON.parse(await raw(page));assert.equal(r.difficulty,'dificil');assert.deepEqual(r.previews,[]);assert.equal(r.approvedVariantId,'');
   await page.getByLabel('Palabra 2',{exact:true}).fill('fé');
   assert.equal(await page.getByRole('button',{name:'Generar 3 variantes',exact:true}).isDisabled(),true);
   assert.match(await page.locator('.live-setup__errors').textContent(),/La palabra 2 repite «FE» \(ya está en la 1\)\./u);
   const before=hash(await raw(page));await page.reload();await page.locator('.live-setup__errors').waitFor();assert.equal(hash(await raw(page)),before);
   assert.deepEqual(await page.evaluate(()=>Object.keys(localStorage).sort()),[key,'unrelated'].sort());assert.equal(await page.evaluate(()=>localStorage.getItem('unrelated')),'unchanged');
   await page.getByLabel('Palabra 1',{exact:true}).fill('');await page.reload();await page.locator('.live-setup__errors').waitFor();assert.equal(await page.getByLabel('Palabra 1',{exact:true}).inputValue(),'');assert.equal(await page.locator('.sopa-grid__cell').count(),0);
  }finally{await context.close();}
 });
 await check('S1/S2 browser hand-edited duplicate cannot restore an approved board',async()=>{
  const state=M.generateLivePreviews(M.createDefaultSetup(),{seedFactory:i=>`browser-forged-${i}`}).state;
  const record=M.serializeLiveSetup(M.approveLivePreview(state,state.previews[0].id).state);record.words[1].text='fé';
  const serialized=JSON.stringify(record);
  const {context,page}=await newPage(({key,serialized})=>localStorage.setItem(key,serialized),{key,serialized});
  try{
   assert.equal(hash(await raw(page)),hash(serialized));assert.match(await page.locator('.live-setup__errors').textContent(),/repite/u);
   console.log('observed restored grid cells='+await page.locator('.live-setup__grid .sopa-grid__cell').count());
   assert.equal(await page.locator('.live-setup__grid .sopa-grid__cell').count(),0,'invalid words must not retain approved board');
  }finally{await context.close();}
 });
}finally{await browser.close();await new Promise(r=>server.close(r));}
console.log(`${passed} passed; ${failed} failed`);process.exitCode=failed?1:0;
