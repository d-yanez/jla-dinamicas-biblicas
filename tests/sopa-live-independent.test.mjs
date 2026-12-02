import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
Object.defineProperty(globalThis, 'localStorage', { configurable:true, get(){throw Error('module-load storage access');} });
Object.defineProperty(globalThis, 'document', { configurable:true, get(){throw Error('module-load DOM access');} });
const M = await import('../src/core/sopa-live-setup.js');
const S = await import('../src/core/sopa-live-storage.js');
const G = await import('../src/core/sopa.js');
const R = await import('../src/core/router.js');
await import('../src/ui/sopa-live-setup.js');
delete globalThis.localStorage; delete globalThis.document;
const clone = x => JSON.parse(JSON.stringify(x));
const fresh = () => M.createDefaultSetup();
const generated = () => M.generateLivePreviews(fresh(), {seedFactory:i=>`independent-${i}`}).state;
const approved = () => {const state=generated(); return M.approveLivePreview(state,state.previews[2].id).state;};
const record = () => M.serializeLiveSetup(approved());
test('S4/S7 imports have no DOM/storage side effects',()=>assert.ok(M && S && G && R));
test('S1/S2 all editable; 20-letter boundary, accents and all levels',()=>{
 let state=fresh();
 ['ORACIÓN','AMOR','PAZ','BIBLIA','JESÚS','MOISÉS','ISRAEL','DAVID','ABRAHAM','ABCDEFGHIJKLMNOPQRST'].forEach((text,i)=>state=M.editLiveWord(state,i,text));
 for(const [level,allowed] of Object.entries({facil:['right','down'],medio:['right','down','down-right','down-left'],dificil:['right','left','down','up','down-right','down-left','up-right','up-left']})){
  for(let seed=0;seed<12;seed++){
   const input=M.changeLiveDifficulty(state,level), before=hash(input);
   const result=M.generateLivePreviews(input,{seedFactory:i=>`independent-${level}-${seed}-${i}`});
   assert.equal(result.ok,true,result.error); assert.equal(hash(input),before);
   assert.equal(new Set(result.state.previews.map(v=>v.grid)).size,3);
   for(const v of result.state.previews){
    assert.equal(v.size,20); assert.equal(v.grid.length,400); assert.equal(v.placements.length,10);
    for(const p of v.placements){assert.ok(allowed.includes(p.direction)); const text=input.words.find(w=>w.id===p.wordId).text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase(); assert.equal(p.normalized,text);}
   }
  }
 }
});
test('S1/S2 exact validation errors; rejection never mutates draft or stored bytes',()=>{
 for(const [text,error] of [['','La palabra 1 está vacía.'],['   ','La palabra 1 está vacía.'],['FE!','La palabra 1 no es válida: usá solo letras, sin números, espacios ni signos.'],['A'.repeat(21),'La palabra 1 supera las 20 letras.'],['crúz','La palabra 2 repite «CRUZ» (ya está en la 1).']]){
  const state=fresh(); state.words[0]={...state.words[0],text,normalized:'FE'};
  const raw=JSON.stringify(M.serializeLiveSetup(state)), before=hash(state);
  const storage={getItem:()=>raw,setItem:()=>{throw Error('unexpected write');}};
  assert.equal(M.generateLivePreviews(state).error,error); assert.equal(hash(state),before); assert.equal(hash(storage.getItem(S.LIVE_SETUP_STORAGE_KEY)),hash(raw));
 }
 const state=fresh(); state.words.pop(); assert.equal(M.generateLivePreviews(state).error,'Necesitás exactamente 10 palabras (hay 9).');
});
test('S2 real duplicate generation and injected failure are atomic',()=>{
 const state=approved(), before=hash(state);
 const repeated=M.generateLivePreviews(state,{seedFactory:()=> 'same'});
 assert.equal(repeated.error,'No se pudieron generar tres variantes distintas. Probá de nuevo.'); assert.equal(repeated.state,undefined); assert.equal(hash(state),before);
 let calls=0; const failed=M.generateLivePreviews(state,{generate:args=>++calls===3?{ok:false,error:'probe refused'}:G.generateVariant(args)});
 assert.equal(failed.error,'probe refused'); assert.equal(failed.state,undefined); assert.equal(hash(state),before);
});
test('S2 exact artifact restoration and edit invalidation',()=>{
 const state=approved(), raw=JSON.stringify(M.serializeLiveSetup(state));
 const storage={getItem:()=>raw,setItem:()=>{throw Error('unexpected write');}};
 const restored=S.readStoredLiveSetup(storage); assert.equal(restored.ok,true); assert.deepEqual(restored.state,state); assert.equal(storage.getItem(),raw);
 for(const edited of [M.editLiveWord(state,8,'Salvación'),M.changeLiveDifficulty(state,'dificil')]){assert.deepEqual(edited.previews,[]); assert.equal(edited.selectedVariantId,''); assert.equal(edited.approvedVariantId,'');}
});
test('S2 malformed restore, foreign IDs, directions, stray approval/selection do not write storage',()=>{
 for(const alter of [r=>r.previews[0].placements[0].wordId='foreign',r=>r.previews[0].placements[0].direction='up',r=>r.approvedVariantId='missing',r=>r.selectedVariantId='missing',r=>r.previews[0].grid='!',r=>r.previews.push(null)]){
  const r=record(); alter(r); const raw=JSON.stringify(r), before=hash(raw);
  const restored=S.readStoredLiveSetup({getItem:()=>raw,setItem:()=>{throw Error('unexpected write');}});
  assert.equal(restored.ok,false); assert.ok(restored.warnings.length); assert.equal(hash(raw),before);
 }
});
test('S2 restored IDs must identify their own word, not another current word',()=>{
 const r=record(); for(const v of r.previews){[v.placements[0].wordId,v.placements[1].wordId]=[v.placements[1].wordId,v.placements[0].wordId];}
 const before=hash(r), restored=M.restoreLiveSetup(r); assert.equal(hash(r),before);
 assert.equal(restored.ok,false,'swapped current IDs must be rejected'); assert.deepEqual(restored.state.previews,[]); assert.equal(restored.state.approvedVariantId,'');
});
test('S1/S2 invalid duplicate restored words must invalidate approved artifacts',()=>{
 const r=record(); r.words[1].text='fé'; const before=hash(r), restored=M.restoreLiveSetup(r); assert.equal(hash(r),before);
 assert.equal(restored.ok,false,'normalized duplicate words must invalidate previews'); assert.deepEqual(restored.state.previews,[]); assert.equal(restored.state.approvedVariantId,''); assert.equal(restored.state.words[1].text,'fé');
});
test('S3/S4 omitted direction list has exactly explicit classic geometry',()=>{
 for(let i=0;i<30;i++){
  const args={words:fresh().words,seed:`shared-independent-${i}`};
  const a=G.generateVariant(args).variant,b=G.generateVariant({...args,directions:['right','left','down','up','down-right','down-left','up-right','up-left']}).variant;
  assert.deepEqual([a.attempt,a.seed,a.size,a.grid,a.placements],[b.attempt,b.seed,b.size,b.grid,b.placements]);
 }
});
test('S3 exact route/query/fallback/admin lock public contracts',()=>{
 for(const h of ['#/juego/sopa/multijugador','#/juego/sopa/multijugador?foo=bar'])assert.equal(R.parseRoute(h).name,'sopaMultiplayer');
 for(const h of ['#/juego/sopa/multijugador/extra','#/juego/palabras/multijugador','#/juego/sopa/Multijugador','#/juego/sopa/multijugador%2F'])assert.deepEqual(R.parseRoute(h),{name:'notFound',params:{raw:h}});
 const admin=R.parseRoute('#/admin/config'), local=R.parseRoute('#/juego/sopa/multijugador'); assert.equal(R.shouldLockOnNavigation(admin,local),true); assert.equal(R.shouldLockOnNavigation(local,admin),false);
});
