import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { artifactSection, collectObserved, gateVerdict, registerContractArtifacts, scanArtifacts, snapshotFile } from '../artifacts.js'
import { createArtifactToolkit } from '../artifact-toolkit.js'
import { verifyEvidenceCommit, redactModelText, mergeEvidenceReceipts, visualRequirementsFor, visualReceiptCovers, rebaseReadReceipts } from '../trusted-evidence.js'

function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'gi-trusted-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const scope={root,sessionId:'s',goalId:'g',revision:2,contractRevision:1,anchorHash:'anchor'}
  const file=(name,body,id='a1',kind='text')=>{
    const path=join(root,name);writeFileSync(path,body)
    return {id,path,kind,...snapshotFile(path),status:'fresh',readback:true,relevant:true}
  }
  const toolkit=(manifest,extra={})=>createArtifactToolkit({manifest,root,scope,round:1,trace:()=>{},cfg:{maxArtifactTotalChars:8000},...extra})
  const run=(tk,id,opts={})=>tk.run({name:'read_artifact',arguments:{id,...opts}})
  return {root,scope,file,toolkit,run}
}
const req=(kind,artifact,extra={})=>({requirements:[{id:'r1',critical:true,evidencePolicy:{kind,artifact,...extra}}]})
const verdict=(refs=[])=>({passed:true,criteria:[{id:'r1',evidenceRefs:refs}]})
test('unquoted stdout braces denote an observed file only, never write proof or wider file access',t=>{
  const {root}=setup(t), work=join(root,'work'), dir=join(work,'#!sandbox.{016efe5d-ae82-41fc-9099-34ef441cd081}')
  mkdirSync(dir,{recursive:true});const ok=join(dir,'out.txt'), denied=join(dir,'credentials.json'), outside=join(root,'not-delivered.txt')
  for(const p of [ok,denied,outside]) writeFileSync(p,'synthetic')
  const stream=(data)=>[{seq:1,type:'turn/start',data:{turn:1}},
    {seq:2,type:'tool/call',data:{callId:'s',name:'pwsh',arguments:JSON.stringify({command:'python build.py'})}},
    {seq:3,type:'tool/result',data:{message:{toolCallId:'s',isError:false,content:[{type:'text',text:data}]}}},
    {seq:4,type:'turn/end',data:{turn:1}}]
  const events=stream('saved '+ok+'; done.\nignored '+denied+'\noutside '+outside+'\nnot-a-file')
  const found=collectObserved(events,1,work)
  assert.deepEqual(found.map(i=>i.path),[ok]);assert.equal(found[0].presented,false)
  const scan=scanArtifacts({events,turn:1,round:1,root:work,previous:[],anchor:'out.txt',carried:[],focus:''})
  assert.equal(scan.writes.length,0);assert.equal(scan.manifest[0].readback,false)
})
test('workspace changes retain an inaccessible obligation and restore the same id without widening scope',t=>{
  const {root,scope,file}=setup(t), item=file('delivery.txt','original')
  const next=join(root,'next');mkdirSync(next)
  const scan=(root,previous)=>scanArtifacts({events:[],turn:2,round:2,root,previous,anchor:'test',carried:[],focus:''})
  const moved=scan(next,[item])
  assert.equal(moved.manifest[0].status,'outside-workspace'); assert.equal(moved.manifest[0].id,'a1')
  assert.equal(gateVerdict({passed:true,artifactRefs:[{id:'a1',hash:item.hash}]},{manifest:moved.manifest}).passed,false)
  assert.equal(verifyEvidenceCommit({manifest:moved.manifest,scope:{...scope,root:next}}).ok,false)
  assert.equal(scan(root,moved.manifest).manifest[0].id,'a1')
})
test('discovery adds only an exact user-named allowed target, without marking it read',t=>{
  const {root,file}=setup(t);file('one.txt','ok');file('other.txt','ok','a2');file('private.env','placeholder','a3');file('note.txt','local','a4')
  const manifest=registerContractArtifacts({root,anchor:'Inspect one.txt and private.env, not sub/note.txt.',manifest:[],contract:{requirements:['one.txt','other.txt','private.env','note.txt'].map(artifact=>({evidencePolicy:{kind:'artifact',artifact}}))}})
  assert.deepEqual(manifest.map(i=>i.path),[join(root,'one.txt')]);assert.equal(manifest[0].readback,false)
})
test('normal text, LLM excerpts, and JSON pointer responses redact the synthetic secret; source is unchanged',async t=>{
  const {root,file,toolkit,run}=setup(t), v='FIXTURE_NOT_A_REAL_CREDENTIAL'
  const item=file('response.json',JSON.stringify({meta:{api_key:v},ok:true})), tk=toolkit([item])
  const masked=redactModelText('password='+v+'; Authorization: Bearer '+v)
  assert.equal(redactModelText(masked),masked);assert.equal(JSON.parse(redactModelText(JSON.stringify({password:v}))).password,'[已省略]')
  assert.ok(redactModelText('password='+v).includes('[已省略]'));assert.ok(!artifactSection([item]).includes(v))
  assert.ok(!artifactSection([item],{includeExcerpts:false}).includes('"meta"'))
  assert.ok(!(await run(tk,'a1',{jsonPointer:'/meta'})).text.includes(v))
  assert.ok(readFileSync(join(root,'response.json'),'utf8').includes(v))
  assert.ok(tk.receipts.get('a1').bodyRead)
  assert.equal((await run(tk,'a1',{jsonPointer:'/absent'})).isError,true)
})
test('only the actual current and named file receipt can satisfy each criterion',async t=>{
  const {scope,file,run,toolkit}=setup(t), one=file('one.md','A'),two=file('two.md','B','a2')
  const tk=toolkit([one,two]);await run(tk,'a1')
  const go=(contract,v=verdict(),extra={})=>verifyEvidenceCommit({scope,manifest:[one,two],contract,receipts:tk.receipts,verdict:v,...extra})
  assert.ok(go(req('artifact','one.md')).ok)
  assert.equal(go(req('artifact','two.md')).ok,false)
  assert.equal(go(req('artifact'),verdict([])).ok,false)
  const ok=go(req('artifact'),verdict(['artifact:a1:'+one.hash]))
  assert.ok(ok.ok);assert.equal(ok.receipt.claims[0].criterionId,'r1')
  assert.equal(go(req('artifact','one.md'),verdict(),{scope:{...scope,goalId:'other'}}).ok,false)
  writeFileSync(one.path,'A2')
  assert.equal(go(req('artifact','one.md'),verdict(),{priorReceipt:ok.receipt}).ok,false)
})
test('missing content or name does not manufacture a body-read receipt',async t=>{
  const {file,run,toolkit}=setup(t),tk=toolkit([file('readme.md','aaa')])
  assert.equal((await run(tk,'a1',{query:'nonexistent'})).isError,true)
  assert.equal(tk.receipts.size,0)
})
test('file-version visual coverage merges pages across batches, not across versions',async t=>{
  const {file,toolkit,run,scope}=setup(t),pdf=file('slides.pdf','fixture-only PDF','a1','binary')
  const extra={visionCapable:true,officeRenderCapable:true,attachments:{saveImages:async xs=>xs.map(()=>({width:1,height:1}))},
    officeKit:{renderImages:async({pages})=>({pageCount:3,images:pages.map(page=>({page,png:new Uint8Array([1])}))})}}
  const tk=toolkit([pdf],extra);await run(tk,'a1',{pages:[1]})
  const contract=req('visual','slides.pdf',{pages:'all'})
  const go=(receipts,more={})=>verifyEvidenceCommit({scope,manifest:[pdf],contract,receipts,verdict:verdict(),...more})
  assert.equal(go(tk.receipts).ok,false)
  const tk2=toolkit([pdf],{...extra,priorReceipts:tk.receipts});await run(tk2,'a1',{pages:[2,3]})
  assert.ok(go(tk2.receipts).ok)
  assert.equal(mergeEvidenceReceipts(tk.receipts,tk2.receipts).get('a1').pages.length,3)
  const approval={...scope,id:'a1',hash:pdf.hash,pages:'all',criterionIds:['r1']}
  assert.ok(go([],{approvedGaps:[approval]}).ok)
  assert.equal(go([],{approvedGaps:[{...approval,pages:[1]}]}).ok,false)
  assert.equal(go([],{approvedGaps:[{...approval,criterionIds:['r2']}]}).ok,false)
  assert.equal(go([],{approvedGaps:[{...approval,revision:3}]}).ok,false)
  assert.equal(visualRequirementsFor(contract,[pdf],scope.root)[0].artifactId,'a1')
})
test('visual receipt for one sheet/range does not authenticate another',()=>{
  const receipt={visual:true,sheets:['Ledger\u0000A1:D5']}
  assert.ok(visualReceiptCovers(receipt,{sheet:'Ledger',range:'B2:C4'}))
  assert.equal(visualReceiptCovers(receipt,{sheet:'Ledger',range:'D5:D6'}),false)
  assert.equal(visualReceiptCovers(receipt,{sheet:'Ledger'}),false)
  assert.equal(visualReceiptCovers(receipt,{sheet:'Other',range:'B2:C4'}),false)
  assert.equal(visualReceiptCovers({visual:true,sheets:['Ledger\u0000']},{sheet:'Ledger',range:'A1$0'}),false)
})
test('non-file contracts: grounded reply/check/host/human receipts work without fake artifacts',t=>{
  const {scope}=setup(t)
  for(const [kind,id] of [['response','response:32'],['check','check:1234'],['host','host:30'],['human','human:r1']]) {
    const check=availableReceipts=>verifyEvidenceCommit({contract:req(kind),manifest:[],verdict:verdict([id]),scope:{...scope,availableReceipts}})
    assert.ok(check(new Set([id])).ok);assert.equal(check(new Set()).ok,false)
  }
})
test('legacy requirements produce a scoped claim; file-backed work cannot pass on a response only',t=>{
  const {scope,file}=setup(t),contract={requirements:[{id:'r1',critical:true}]}
  const mark={...scope,availableReceipts:new Set(['response:4'])}
  const assess=(manifest,receipts=mark.availableReceipts)=>verifyEvidenceCommit({scope:{...mark,availableReceipts:receipts},manifest,contract,verdict:verdict()})
  assert.equal(assess([]).problems[0].code,'CRITERION_MODE_CLARIFICATION')
  assert.equal(verifyEvidenceCommit({scope:{...mark,directResponseCriterionIds:new Set(['r1'])},contract,verdict:verdict()}).receipt.claims[0].method,'response')
  assert.equal(assess([file('delivery.md','A')]).ok,false); assert.equal(assess([],new Set()).ok,false)
  const results={...scope,availableReceipts:new Set(['check:1:abcd','check:9:abcd'])}
  assert.equal(verifyEvidenceCommit({scope:results,contract:req('check'),verdict:verdict(['check:abcd'])}).ok,false)
  assert.equal(verifyEvidenceCommit({scope:results,contract:req('check'),verdict:verdict(['check:9:abcd'])}).receipt.claims[0].receiptId,'check:9:abcd')
})
test('no external operation receipt: a legacy inventory job cannot pass on the executor saying it is done',t=>{
  const {scope}=setup(t),state={...scope,availableReceipts:new Set(['response:3'])}
  const old={requirements:[{id:'r1',critical:true,statement:'更新库存',evidenceNeeded:'真实宿主操作及库存状态证据'}]}
  const given={passed:true,criteria:[{id:'r1',status:'met',evidence:'我已经全部操作完成了',evidenceRefs:['response:3']}]}
  assert.equal(verifyEvidenceCommit({scope:state,contract:old,verdict:given}).ok,false)
  assert.equal(verifyEvidenceCommit({scope:state,contract:req('host'),verdict:given}).ok,false)
  assert.equal(verifyEvidenceCommit({scope:state,contract:req('response'),verdict:given}).receipt.claims[0].method,'response')
})
test('only plugin-owned intent continuity can reuse A while B changed; human and old verdict do not migrate',async t=>{
  const {scope,file,run,toolkit,root}=setup(t),a=file('A.md','A'),b=file('B.md','B','a2')
  const previousScope={...scope,routeKey:'route1'}
  const tk=toolkit([a,b],{scope:previousScope});await run(tk,a.id);await run(tk,b.id)
  writeFileSync(b.path,'B2');const n={...b,...snapshotFile(b.path)},next={...previousScope,revision:3}
  const opts={scope:next,previousScope,manifest:[a,n],unchangedIntent:true}
  const picked=rebaseReadReceipts(tk.receipts,opts)
  assert.deepEqual([...picked.keys()],['a1'])
  const tk2=toolkit([a,n],{scope:next,priorReceipts:picked})
  assert.deepEqual([...tk2.readIds],['a1'])
  assert.equal(rebaseReadReceipts(tk.receipts,{...opts,unchangedIntent:false}).size,0)
  assert.equal(rebaseReadReceipts(tk.receipts,{...opts,scope:{...next,routeKey:'other'}}).size,0)
  assert.equal(rebaseReadReceipts(tk.receipts,{...opts,scope:{...next,anchorHash:'changed'}}).size,0)
  assert.equal(picked.get('a1').observedRevision,2)
})
test('no-tool fallback records only complete small read versions and never promotes oversized snippets',t=>{
  const {scope,file,toolkit}=setup(t),a=file('one.md','tiny actual body'),b=file('big.md','A'.repeat(4000),'a2')
  const tk=toolkit([a,b]);const s=tk.fallbackText()
  assert.ok(s.includes(a.hash));assert.ok(s.includes('tiny actual body'));assert.ok(!s.includes(b.hash))
  assert.equal(tk.receipts.get('a1').completeText,true);assert.equal(tk.receipts.has('a2'),false)
})
test('two artifact tools support filtered paged listing, current check and capability metadata',async t=>{
  const {file,toolkit}=setup(t),tk=toolkit([file('one.md','1'),file('two.md','2','a2')],{checks:[{command:'npm test',ok:true,outputHash:'c1',outputTail:'1 passed',round:1}]})
  assert.deepEqual(tk.schemas.map(s=>s.name),['list_artifacts','read_artifact'])
  const ask=async args=>JSON.parse((await tk.run({name:'list_artifacts',arguments:args})).text)
  assert.equal((await ask({query:'two'})).items[0].id,'a2');assert.equal((await ask({limit:1})).next,1)
  assert.equal((await ask({view:'checks'})).items[0].id,'check:c1')
  assert.equal((await ask({view:'capabilities'})).office,false)
})

test('JSON selections preserve field privacy and do not generate proof for withheld fields',async t=>{
  const {file,toolkit,run}=setup(t),marker='SYNTHETIC_TEST_ONLY'
  const x=file('values.json',JSON.stringify({payload:{clientSecret:{value:marker},items:[{access_token:marker}],publicLabel:'safe'}})), tk=toolkit([x])
  const denied=await run(tk,'a1',{jsonPointer:'/payload/clientSecret/value'})
  assert.equal(denied.isError,true);assert.ok(!denied.text.includes(marker));assert.equal(tk.receipts.size,0)
  const group=await run(tk,'a1',{jsonPointer:'/payload'});assert.ok(!group.text.includes(marker));assert.ok(group.text.includes('safe'))
  assert.ok((await run(tk,'a1',{jsonPointer:'/payload/publicLabel'})).text.includes('safe'))
})
test('scope revocation stops new provider/tool/degraded requests and preserves the original cancellation',async()=>{
  const {createVerifierRuntime}=await import('../verifier-runtime.js')
  const runtime=createVerifierRuntime({createUserMessage:x=>x,createAssistantMessage:x=>x,createToolResultMessage:x=>x})
  for(const mode of ['before','prepare','tool','degrade','during-fallback','normal']){
    let permitted=mode!=='before',prepared=0,streams=0,runs=0,reads=0
    const denied=Object.assign(new Error('scope changed'),{code:'AUDIT_ACCESS_CHANGED'})
    const llm={prepareCall:async()=>{prepared++;if(mode==='prepare')permitted=false;return {config:{}}},
      stream:async function*(){
        streams++
        if(mode==='degrade'){permitted=false;throw new Error('route failed')}
        if(mode==='during-fallback' && streams===1)throw new Error('tools unavailable')
        if(streams===1){yield {type:'block-end',block:{type:'tool-call',id:'c',name:'read_artifact',arguments:'{}'}}}
        else yield {type:'text-delta',text:'ok'}
      }}
    const tk={schemas:[],run:async()=>{runs++;if(mode==='tool')permitted=false;return {text:'fake'}},
      fallbackText(){reads++;return 'synthetic only'}}
    const promise=runtime.callVerifier({llm},{provider:'mock',model:'mock'},{maxArtifactToolCalls:1},'synthetic',new AbortController().signal,tk,'s',{
      assertScope(){if(!permitted)throw denied}, onToolsDegraded(){if(mode==='during-fallback')permitted=false}})
    if(mode==='normal'){assert.equal((await promise).text,'ok');assert.deepEqual([prepared,streams,runs,reads],[1,2,1,0]);continue}
    await assert.rejects(promise,e=>e===denied && !e.routeUnreachable && !e.afterTools)
    assert.deepEqual([prepared,streams,runs,reads],{before:[0,0,0,0],prepare:[1,0,0,0],tool:[1,1,1,0],
      degrade:[1,1,0,0],'during-fallback':[1,1,0,1]}[mode])
  }
})
