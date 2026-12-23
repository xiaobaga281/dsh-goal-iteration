import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,mkdirSync,writeFileSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { groundedJsonTests } from '../progress-policy.js'
import { observeProgress } from '../progress-evidence.js'
import { snapshotFile } from '../artifacts.js'
import { createArtifactToolkit } from '../artifact-toolkit.js'
import { verifyEvidenceCommit, rebaseReadReceipts } from '../trusted-evidence.js'

const anchor='请交付 items.json，要求 /items/A/count = 3，/items/B/count = 7。'
const jsonTests=[{path:'/items/A/count',value:3},{path:'/items/B/count',value:7}]
const p={kind:'artifact',artifact:'items.json',jsonTests}
const r=(policy=p,quote=anchor)=>({critical:true,id:'counts',quote,evidencePolicy:policy})
const conf=req=>({goalId:'g',anchorHash:'h',revision:1,requirements:[req]})
function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'dsh-progress-'));t.after(()=>rmSync(root,{recursive:true,force:true}))
  const scope={root,sessionId:'local',goalId:'g',anchorHash:'h',revision:2,contractRevision:1,routeKey:'local.model',accessKey:'pinned'}
  const file=(name='items.json',body=JSON.stringify({items:{A:{count:3},B:{count:0}}}),kind='text')=>{
    const path=join(root,name);writeFileSync(path,body)
    return {id:'a1',path,relevant:true,status:'fresh',readback:true,kind,...snapshotFile(path)}
  }
  const start=(file,extra={})=>createArtifactToolkit({manifest:[file],root,scope,round:1,trace:()=>{},cfg:{maxArtifactTotalChars:9000},...extra})
  const read=(tk,args={})=>tk.run({name:'read_artifact',arguments:{id:'a1',...args}})
  const capture=(item,tk,contract=conf(r()),more={})=>{
    const args={anchor,scope,contract,manifest:[item],receipts:tk.receipts,verdict:{passed:true,criteria:[{id:'counts',status:'met',evidenceRefs:['artifact:a1:'+item.hash]}]},...more}
    const proof=verifyEvidenceCommit(args)
    return {proof,args,snap:observeProgress({...args,proof})}
  }
  return {root,scope,file,start,read,capture}
}
test('only exact, positively grounded, complete predicates; no changing scope or cherry-picking',()=>{
  assert.deepEqual(groundedJsonTests(p,anchor,anchor),jsonTests)
  for(const [policy,quote,original] of [
    [p,anchor,anchor.replace('3','30')],
    [p,anchor.replace('3','30')],[{...p,artifact:'wrong.json'},anchor],
    [{...p,jsonTests:jsonTests.slice(0,1)},anchor],[p,anchor,anchor+' 另有 /items/C/count = 2。'],
    [p,anchor,'假设：'+anchor],[p,anchor,'示例。'+anchor],[p,anchor.replace('，/items/B',' 或 /items/B')],
    [{...p,artifact:'a.json',jsonTests:[{path:'/count',value:3}]},'只读 a.json；更新 b.json，要求 /count=3。'],
    [{...p,artifact:'b.json',jsonTests:[{path:'/count',value:3}]},'只读 a.json；更新 b.json，要求 /count=3。'],
    [{...p,artifact:'cfg.json',jsonTests:[{path:'/debug',value:true}]},'cfg.json：禁止 /debug=true，应保持关闭。'],
    [{...p,artifact:'cfg.json',jsonTests:[{path:'/debug',value:true}]},'旧 cfg.json 中 /debug=true，需要修复这个问题。'],
    [{...p,jsonTests:[{path:'/items/0',value:3}]},'Deliver items.json, /items/0=3.'],
    [{...p,jsonTests:[{path:'/password',value:'demo'}]},'Deliver items.json, /password="demo".'],
  ])assert.equal(groundedJsonTests(policy,quote,original??quote),undefined)
  const patch='Validate items.json, [{"op":"test","path":"/items/A/count","value":3},{"op":"test","path":"/items/B/count","value":7}]'
  assert.deepEqual(groundedJsonTests(p,patch,patch),jsonTests)
})
test('true local JSON observations support partial, no-op, exchange, regression and full matching independently of verifier claim',async t=>{
  const {file,start,read,capture}=setup(t)
  const cases=[[3,0,false,[0]],[3,0,false,[0]],[0,7,false,[1]],[0,0,false,[]],[3,7,true,[0,1]]]
  for(let i=0;i<cases.length;i++){
    const [A,B,pass,seen]=cases[i], item=file('items.json',JSON.stringify({items:{B:{count:B},A:{count:A}},unrelated:i}))
    const tk=start(item);assert.notEqual((await read(tk)).isError,true)
    const {snap,proof}=capture(item,tk)
    assert.equal(proof.ok,pass)
    assert.deepEqual(snap.units[0].observed,seen.map(i=>'json:'+jsonTests[i].path))
    assert.deepEqual(snap.units[0].required,jsonTests.map(t=>'json:'+t.path));assert.equal(snap.units[0].rechecked,true)
    if(!pass)assert.equal(proof.problems[0].code,'JSON_FIELD_MISMATCH')
    else assert.equal(proof.receipt.claims[0].method,'artifact')
  }
})
test('partial/current truth never forged from event hash, external outcome, or model-labelled earned units',async t=>{
  const {scope,file,start,read,capture}=setup(t), item=file(),tk=start(item)
  assert.deepEqual(capture(item,tk).snap.unknown,['counts'])
  await read(tk)
  for(const kind of ['host','check','human','response']) {
    const id=kind+':99',sc={...scope,availableReceipts:new Set([id])}
    const c=capture(item,tk,conf(r({kind})),{scope:sc,verdict:{criteria:[{id:'counts',evidenceRefs:[id]}]},verifiedUnits:[{key:'done'}]})
    assert.deepEqual(c.snap.units,[]);assert.deepEqual(c.snap.unknown,['counts'])
  }
  const ungrounded=capture(item,tk,conf(r({...p,jsonTests:[{path:'/items/A/count',value:7}]})))
  assert.equal(ungrounded.proof.ok,true);assert.deepEqual(ungrounded.snap.units,[])
})
test('stale versions, changed model/scope/permissions, and revoked registrations cannot supply measurements',async t=>{
  const {file,start,read,capture,scope,root}=setup(t), item=file(),tk=start(item);await read(tk)
  const {args,proof}=capture(item,tk);mkdirSync(join(root,'other'))
  for(const patch of [{goalId:'different'},{anchorHash:'another'},{contractRevision:2},{revision:3},{routeKey:'other'},{accessKey:'changed'},{root:join(root,'other')}]) {
    assert.deepEqual(observeProgress({...args,scope:{...scope,...patch},proof}).units,[])
  }
  assert.equal(rebaseReadReceipts(tk.receipts,{manifest:[item],scope:{...scope,revision:3,accessKey:'changed'},previousScope:scope,unchangedIntent:true}).size,0)
  assert.equal(capture(item,tk,conf(r()),{scope:{...scope,accessKey:'changed'}}).proof.ok,false)
  const changed=file('items.json','{"items":{}}')
  assert.deepEqual(capture(changed,tk).snap.units,[])
  assert.deepEqual(capture({...changed,status:'protected'},tk).snap.units,[])
  const later=capture(item,tk);assert.equal(later.proof.ok,false);assert.deepEqual(later.snap.units,[])
})
test('malformed, oversized, secret or invented JSON cannot act as authoritative progress report',async t=>{
  const {file,start,read,capture}=setup(t)
  for(const [name,value] of [['items.json','{bad'],['items.json',' '.repeat(1048576)+'{}'],['credentials.json','{}'],['progress.json','{"done":100}']]){
    const item=file(name,value),tk=start(item);await read(tk)
    const v=capture(item,tk);assert.deepEqual(v.snap.units,[])
    if(value==='{bad'){assert.equal(v.proof.ok,false);assert.equal(v.proof.problems[0].code,'JSON_ARTIFACT_INVALID')}
    else assert.ok(!v.proof.problems.some(p=>p.code==='JSON_ARTIFACT_INVALID'))
  }
})
test('actual renderer page/worksheet observations are scoped and labelled as observation, not semantic completion',async t=>{
  const {file,start,read,capture}=setup(t)
  const extra={visionCapable:true,officeRenderCapable:true,attachments:{saveImages:async xs=>xs.map(()=>({width:1,height:1}))},
    officeKit:{renderImages:async({pages,sheet,range})=>({pageCount:3,images:sheet?[{sheet,range,png:new Uint8Array([1])}]:pages.map(page=>({page,png:new Uint8Array([1])}))})}}
  const pdf=file('slides.pdf','fake pdf','binary'), tk=start(pdf,extra)
  await read(tk,{pages:[2],mode:'render'});await read(tk,{pages:[2],mode:'render'})
  const c=capture(pdf,tk,conf(r({kind:'visual',artifact:'slides.pdf',pages:'all'})))
  assert.equal(c.proof.ok,false);assert.deepEqual(c.snap.units[0].observed,['page:2']);assert.equal(c.snap.units[0].semantics,'observed')
  assert.deepEqual(c.snap.units[0].required,['page:1','page:2','page:3'])
  const x=file('plan.xlsx','fake xlsx','document'),tx=start(x,extra)
  await read(tx,{mode:'render',sheet:'Items',range:'B2:C2'})
  const sheet=range=>capture(x,tx,conf(r({kind:'visual',artifact:'plan.xlsx',sheet:'Items',range}))).snap
  assert.deepEqual(sheet('A2:B3').units[0].observed,['cell:B2'])
  assert.deepEqual(sheet('A1:XFD1048576').units,[])
})

test('whole-range sign-off accepts the exact union of rendered regions, not an uncovered cell, old version, another sheet, or missing range metadata',async t=>{
  const {file,start,read,capture}=setup(t),x=file('tasks.xlsx','synthetic one','document')
  const confFor=range=>conf(r({kind:'visual',artifact:'tasks.xlsx',sheet:'Rows',range}))
  const extra=omit=>({visionCapable:true,officeRenderCapable:true,attachments:{saveImages:async xs=>xs.map(()=>({width:1,height:1}))},
    officeKit:{renderImages:async({sheet,range})=>({pageCount:1,images:[{sheet,...(!omit && range?{range}:{}),png:new Uint8Array([1])}]})}})
  const tk=start(x,extra(false)), get=(s,rg)=>read(tk,{mode:'render',sheet:s,range:rg})
  await get('Rows','A1:A2');await get('Rows','B1');await get('Other','B2')
  assert.equal(capture(x,tk,confFor('A1:B2')).proof.ok,false)
  await get('Rows','B2');const all=capture(x,tk,confFor('A1:B2'));assert.equal(all.proof.ok,true)
  assert.equal(all.snap.units[0].observed.length,4)
  assert.equal(capture(x,tk,confFor(undefined)).proof.ok,false)
  const noRange=start(x,extra(true));await read(noRange,{mode:'render',sheet:'Rows',range:'A1:B2'})
  assert.equal(capture(x,noRange,confFor('A1:B2')).proof.ok,false)
  assert.ok(noRange.renderFailedIds.has(x.id))
  const changed=file('tasks.xlsx','synthetic two','document')
  assert.equal(capture(changed,tk,confFor('A1:B2')).proof.ok,false)
})
