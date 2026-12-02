import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test, { before, after, beforeEach, describe } from 'node:test';
import { setupEnvironment, seedEnvironment, ADMIN_UID, PROJECTOR_UID,
  OPEN_ROUND as R, SOLUTION_KEYS as KEYS } from './helpers.mjs';
import { scoreReceipt, deriveScores } from '../src/score.mjs';
import { submitReceipt } from '../src/receipts.mjs';

describe('Independent public-client adversarial proof', () => {
let env, admin, config, denies = 0;
const errors = new Set();
const read = async (ctx, path) => (await ctx.database().ref(path).once('value')).val();
const path = uid => `receipts/${R}/${uid}`;
const payload = (uid, key = KEYS[0], cfg = config) => ({uid, roundId:R,
  answerKey:key, schema:'jla.receipt.v2', receivedAt:{'.sv':'timestamp'},
  segmentEndsAt:cfg.closesAt, originalDurationMs:cfg.originalDurationMs});
const raw = (ctx, uid, p) => ctx.database().ref('/').update(
  Object.fromEntries(Object.entries(p).map(([k,v])=>[`${path(uid)}/${k}`,v])));
const stable = v => v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])) : v;
async function hash() {
  let root;
  await env.withSecurityRulesDisabled(async ctx => {root=await read(ctx,'/');});
  return createHash('sha256').update(JSON.stringify(stable(root))).digest('hex');
}
async function denied(fn) {
  const before = await hash();
  await assert.rejects(fn, error => {
    errors.add(`${error.code}: ${error.message}`);
    assert.equal(error.code,'PERMISSION_DENIED'); return true;
  });
  assert.equal(await hash(), before, 'rejection changed persistent database bytes');
  denies++;
}
const formula = r => 500 + Math.round(500 * Math.max(0,
  Math.min(r.originalDurationMs,r.segmentEndsAt-r.receivedAt))/r.originalDurationMs);
before(async()=>{env=await setupEnvironment();});
beforeEach(async()=>{
  await seedEnvironment(env); admin=env.authenticatedContext(ADMIN_UID);
  config=await read(admin,`public/config/${R}`);
});
after(async()=>{
  console.log('INDEPENDENT_DENIALS',denies,'EXACT_ERRORS',JSON.stringify([...errors]));
  await env?.cleanup();
});

test('S4/S6: every partial, malformed, unknown, parent and mixed write fails atomically',async()=>{
  const ctx=env.authenticatedContext('matrix'), p=payload('matrix');
  for(const k of Object.keys(p)) {
    await denied(()=>raw(ctx,'matrix',Object.fromEntries(Object.entries(p).filter(([f])=>f!==k))));
    await denied(()=>ctx.database().ref(`${path('matrix')}/${k}`).set(p[k]));
  }
  for(const change of [{uid:'other'},{roundId:'other'},{schema:2},
    {answerKey:'r20c0-r20c4'},{answerKey:'r0c0-r0c1'},{answerKey:0},
    {answerKey:{key:KEYS[0]}},{receivedAt:0},{receivedAt:'now'},
    {segmentEndsAt:config.closesAt+1},{originalDurationMs:0},
    {originalDurationMs:'30000'},{points:1000},{extra:{uid:'matrix'}}]) {
    await denied(()=>raw(ctx,'matrix',{...p,...change}));
  }
  await denied(()=>ctx.database().ref(path('matrix')).set(p));
  await denied(()=>ctx.database().ref(`receipts/${R}`).set({matrix:p}));
  await denied(()=>ctx.database().ref('/').update({
    ...Object.fromEntries(Object.entries(p).map(([k,v])=>[`${path('matrix')}/${k}`,v])),
    [`public/config/${R}/paused`]:true}));
  assert.equal(await read(admin,`receipts/${R}`),null);
});

test('S4: unauthenticated/claims cannot impersonate, escalate or read private ancestors/leaves',async()=>{
  const victim=env.authenticatedContext('victim');
  await raw(victim,'victim',payload('victim'));
  for(const ctx of [env.unauthenticatedContext(),
    env.authenticatedContext('outsider',{admin:true,role:'admin',projector:true}),
    env.authenticatedContext(PROJECTOR_UID)]) {
    for(const p of ['/', 'private', 'private/admin/uids', 'private/roles/projectors',
      `private/solutions/${R}`,`private/solutions/${R}/${KEYS[0]}/word`])
      await denied(()=>read(ctx,p));
    for(const [p,v] of [[`scores/${R}/victim`,1000],['players/victim/score',1000],
      ['private/admin/uids/outsider',true],['private/roles/projectors/outsider',true],
      [`public/config/${R}/closesAt`,config.closesAt+60000],['rooms/demo/state','finished']])
      await denied(()=>ctx.database().ref(p).set(v));
    await denied(()=>raw(ctx,'victim',payload('victim',KEYS[1])));
  }
  const anon=env.unauthenticatedContext();
  await denied(()=>raw(anon,'nobody',payload('nobody')));
  const outsider=env.authenticatedContext('outsider');
  await denied(()=>read(outsider,path('victim')));
  await denied(()=>read(outsider,`receipts/${R}`));
  // Deliberately records the bounded admission gap, not a claim of room isolation.
  await raw(outsider,'outsider',payload('outsider'));
  assert.equal((await read(outsider,path('outsider'))).uid,'outsider');
});

test('S5/S18-S22: 30 independent raw clients + different-key duplicate rejects and exact derivation',async()=>{
  const contexts=Array.from({length:30},(_,i)=>env.authenticatedContext(`raw-${i}`));
  await Promise.all(contexts.map((ctx,i)=>raw(ctx,`raw-${i}`,payload(`raw-${i}`,KEYS[i%2]))));
  const tree=await read(admin,`receipts/${R}`);
  assert.equal(Object.keys(tree).length,30);
  for(const [i,ctx] of contexts.entries()) {
    const r=tree[`raw-${i}`];
    assert.equal(scoreReceipt(r),formula(r)); assert.ok(formula(r)>=500&&formula(r)<=1000);
    await denied(()=>raw(ctx,`raw-${i}`,payload(`raw-${i}`,KEYS[(i+1)%2])));
  }
  const scores=deriveScores(Object.values(tree));
  assert.equal(scores.length,30); assert.ok(scores.every(s=>s.receiptCount===1));
  assert.equal(scores.reduce((n,s)=>n+s.points,0),Object.values(tree).reduce((n,r)=>n+formula(r),0));
});

test('S5/S12/S13: eight separate same-UID clients race two keys; raw denial vs helper retry',async()=>{
  const clients=Array.from({length:8},()=>env.authenticatedContext('race'));
  const settled=await Promise.allSettled(clients.map((c,i)=>raw(c,'race',payload('race',KEYS[i%2]))));
  assert.equal(settled.filter(r=>r.status==='fulfilled').length,1);
  for(const result of settled.filter(r=>r.status==='rejected')) assert.equal(result.reason.code,'PERMISSION_DENIED');
  const stored=await read(admin,path('race')), frozen=await hash();
  const ctx=env.authenticatedContext('race');
  assert.deepEqual(await read(ctx,path('race')),stored);
  await denied(()=>raw(ctx,'race',payload('race',KEYS[1])));
  const result=await submitReceipt(ctx.database(),{uid:'race',roundId:R,
    start:{row:1,col:1},end:{row:5,col:5},config});
  assert.equal(result.created,false); assert.deepEqual(result.receipt,stored);
  assert.equal(await hash(),frozen);
  for(const field of Object.keys(stored))
    await denied(()=>ctx.database().ref(`${path('race')}/${field}`).remove());
  await denied(()=>ctx.database().ref(path('race')).remove());
});

test('S6/S13/S14/S16: pushed pause, stale snapshot rejection, admin resume and immutable prior score',async()=>{
  const old=env.authenticatedContext('old'), fresh=env.authenticatedContext('fresh');
  await raw(old,'old',payload('old'));
  const receipt=await read(admin,path('old')), score=scoreReceipt(receipt);
  const ref=fresh.database().ref(`public/config/${R}`);
  let off;
  const pushed=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{ref.off();reject(new Error('pause subscription timeout'));},3000);
    const listener=s=>{if(s.val()?.paused===true){clearTimeout(timer);ref.off('value',listener);resolve(s.val());}};
    ref.on('value',listener); off=()=>{clearTimeout(timer);ref.off('value',listener);};
  });
  try {
    await admin.database().ref(`public/config/${R}/paused`).set(true);
    assert.equal((await pushed).paused,true);
  } finally {off();}
  await denied(()=>raw(fresh,'fresh',payload('fresh')));
  await denied(()=>submitReceipt(fresh.database(),{uid:'fresh',roundId:R,
    start:{row:0,col:0},end:{row:0,col:4},config}));
  const resumed={...config,opensAt:Date.now()-100,closesAt:Date.now()+15000,paused:false};
  await admin.database().ref(`public/config/${R}`).set(resumed);
  await denied(()=>raw(fresh,'fresh',payload('fresh')));
  await raw(fresh,'fresh',payload('fresh',KEYS[1],resumed));
  assert.deepEqual(await read(admin,path('old')),receipt);
  assert.equal(scoreReceipt(receipt),score);
  const r=await read(admin,path('fresh')); assert.equal(scoreReceipt(r),formula(r));
  assert.ok(scoreReceipt(r)>=740&&scoreReceipt(r)<=755);
});

test('S6/S13/S18-S22: closed/future/exact published server deadline denies; full millisecond formula domain',async()=>{
  const ctx=env.authenticatedContext('deadline');
  for(const cfg of [{...config,opensAt:Date.now()+60000,closesAt:Date.now()+90000},
    {...config,opensAt:Date.now()-60000,closesAt:Date.now()-1},
    {...config,opensAt:Date.now()-60000,closesAt:{'.sv':'timestamp'}}]) {
    await admin.database().ref(`public/config/${R}`).set(cfg);
    const current=await read(admin,`public/config/${R}`);
    await denied(()=>raw(ctx,'deadline',payload('deadline',KEYS[0],current)));
  }
  const p={...payload('domain'),receivedAt:1000};
  for(let ms=0;ms<=30000;ms++)
    assert.equal(scoreReceipt({...p,segmentEndsAt:1000+ms}),500+Math.round(500*ms/30000));
  assert.equal(scoreReceipt({...p,segmentEndsAt:31000}),1000);
  assert.equal(scoreReceipt({...p,segmentEndsAt:16000}),750);
  assert.equal(scoreReceipt({...p,segmentEndsAt:1000}),500);
});

});
