import test from 'node:test'
import assert from 'node:assert/strict'
import { assessFocusProgress as step, normalizeProgressState, invalidateProgressState } from '../progress.js'
import { extractContractCandidate, normalizeContract, validateContract, validateContractAmendment,
  normalizeRoundState, buildContractInput, PARK } from '../logic.js'

const identity={sessionId:'s',goalId:'g',anchorHash:'a',contractRevision:1,root:'/work',routeKey:'r'}
const policy={kind:'artifact',artifact:'items.json',jsonTests:[{path:'/A',value:3},{path:'/B',value:7}]}
const raw=a=>({goalReading:'read',doneDefinition:'deliver',requirements:[{id:'r1',quote:a,statement:'deliver the artifact',evidenceNeeded:'actual verified file',evidencePolicy:policy,critical:true}],ambiguities:[]})
const pages=(seen,opts={})=>({criterionId:'r1',objectKey:'pages:slides',version:'file-1',semantics:'observed',
  required:['page:1','page:2','page:3','page:4'],observed:seen.map(i=>'page:'+i),...opts})
const json=(seen,opts={})=>({criterionId:'r1',objectKey:'json:items',version:'file-1',semantics:'content-match',rechecked:true,
  required:['json:/A','json:/B','json:/C','json:/D'],observed:seen.map(i=>'json:/'+i),...opts})
const run=(units,prior,opts={})=>step({focusIds:['r1'],current:{identity,units,unknown:[]},prior,
  legacyStalled:true,budgetRemaining:8,round:prior?prior.round+1:1,...opts})
test('current-version page observations advance only the remaining scope; cannot certify content',()=>{
  const a=run([pages([1])]), b=run([pages([2])],a.state)
  assert.equal(a.decision,'legacy'); assert.equal(b.decision,'continue'); assert.equal(b.signal,'advanced'); assert.match(b.focusHint,/3、4/)
  assert.equal(b.passed,undefined); assert.equal(b.settledTexts,undefined)
  assert.equal(run([pages([2])],b.state).decision,'park')
  assert.equal(run([pages([1,2,3,4])],b.state).decision,'legacy')
})
test('exact fresh JSON values can advance across versions, using only real unearned units',()=>{
  const a=run([json(['A'])])
  const b=run([json(['A','B'],{version:'v2'})],a.state); assert.equal(b.decision,'continue'); assert.match(b.focusHint,/\/C、\/D/)
  const c=run([json(['A'],{version:'v3'})],b.state); assert.notEqual(c.decision,'continue')
  const d=run([json(['A','B'],{version:'v4'})],c.state); assert.notEqual(d.decision,'continue')
  const e=run([json(['A'],{version:'v5'})],d.state)
  assert.equal(run([json(['A','C'],{version:'v6'})],e.state).decision,'continue')
  assert.equal(run([json(['A','B','C'],{version:'v3',rechecked:false})],b.state).signal,'unknown')
})
test('lost current visual coverage is not transferred to a changed file nor credited twice',()=>{
  let s=run([pages([1])]).state
  s=run([pages([1,2])],s).state
  let r=run([pages([1],{version:'revised'})],s)
  assert.equal(r.signal,'unknown');assert.notEqual(r.state.objects[0].mask,r.state.objects[0].ever)
  assert.notEqual(run([pages([1,2],{version:'revised'})],r.state).decision,'continue')
  assert.equal(run([pages([1,3],{version:'revised'})],r.state).decision,'continue')
})
test('a temporarily unavailable source drops present evidence but cannot refund earlier units',()=>{
  const a=run([json(['A'])]),b=run([json(['A','B'])],a.state)
  const missing=run([],b.state);assert.equal(missing.decision,'legacy');assert.equal(missing.state.objects[0].mask,'00')
  assert.deepEqual(missing.state,invalidateProgressState(b.state,3));assert.equal(missing.state.objects[0].ever,b.state.objects[0].ever)
  const restored=run([json(['A'])],missing.state);assert.equal(restored.decision,'legacy')
  const repeated=run([json(['A','B'])],restored.state);assert.notEqual(repeated.decision,'continue')
  assert.equal(run([json(['A','B','C'])],repeated.state).decision,'continue')
})
test('scope, denominator, competing focus, budget, or stale round cannot buy continuation',()=>{
  const s=run([pages([1])]).state
  for(const key of ['goalId','sessionId','anchorHash','root','routeKey','contractRevision']) {
    const changed={...identity,[key]:key==='contractRevision'?2:'other'}
    assert.equal(run([],s,{current:{identity:changed,units:[pages([1,2])],unknown:[]}}).decision,'legacy')
  }
  assert.equal(run([pages([1,2],{required:['page:1','page:2','page:9']})],s).decision,'legacy')
  assert.equal(run([pages([1,2])],s,{budgetRemaining:0}).decision,'legacy')
  assert.equal(run([pages([1,2])],s,{round:s.round}).decision,'legacy')
  assert.equal(run([pages([1,2],{criterionId:'other'})],s).decision,'legacy')
})
test('unchanged comparable evidence does not override the host stall or make a new procedure',()=>{
  const a=run([pages([1])]); assert.equal(run([pages([1])],a.state,{legacyStalled:false}).decision,'legacy')
  assert.equal(run([pages([1])],a.state).decision,'park')
  assert.equal(run([pages([1,2])],a.state).decision,'continue')
})
test('partial source loss cannot refund spent units of a coupled goal; truly new units still count',()=>{
  const a=pages([1]), b=seen=>pages(seen,{criterionId:'r2',objectKey:'second'})
  const focusIds=['r1','r2']
  const first=run([a,b([1])],undefined,{focusIds}), second=run([a,b([1,2])],first.state,{focusIds})
  assert.equal(second.decision,'continue')
  const missing=run([],second.state,{focusIds,current:{identity,units:[a],unknown:['r2']}})
  assert.equal(missing.state.objects.length,2);assert.equal(missing.decision,'legacy')
  const restored=run([a,b([1])],missing.state,{focusIds})
  assert.equal(restored.signal,'unknown')
  const repeat=run([a,b([1,2])],restored.state,{focusIds});assert.notEqual(repeat.decision,'continue')
  const advance=run([a,b([1,2,3])],repeat.state,{focusIds});assert.equal(advance.decision,'continue');assert.match(advance.focusHint,/^r2：/)
  const changed=run([],missing.state,{focusIds,current:{identity:{...identity,contractRevision:2},units:[a,b([1,2])],unknown:[]}})
  assert.equal(changed.decision,'legacy');assert.notEqual(changed.state.scope,missing.state.scope)
})
test('hint belongs to the specific criterion whose remaining scope is progressing',()=>{
  const a1=pages([1]), a2=pages([1],{criterionId:'r2',objectKey:'doc2'})
  const a=run([a1,a2],undefined,{focusIds:['r1','r2']})
  const b=run([a1,pages([1,2],{criterionId:'r2',objectKey:'doc2'})],a.state,{focusIds:['r1','r2']})
  assert.equal(b.decision,'continue');assert.match(b.focusHint,/^r2：/)
})
test('subjective, unbound, malformed, or unmeasured scopes use legacy; no raw private data in sidecar',()=>{
  const a=run([pages([1])])
  const opaque=run([],a.state,{current:{identity,units:[],unknown:['r1'],modelProgress:99}})
  assert.equal(opaque.signal,'unknown');assert.equal(opaque.decision,'legacy')
  assert.equal(run([pages([1,1])],a.state).decision,'legacy')
  assert.equal(run([pages([7])],a.state).decision,'legacy')
  assert.equal(run([pages([1],{semantics:'model-reported'})],a.state).decision,'legacy')
  const raw={goalId:'g',anchorHash:'a',rounds:[{turn:1,progress:{...a.state,private:'do not retain'}},{turn:2,progress:{...a.state,objects:[{key:'invalid'}]}}]}
  const rounds=normalizeRoundState(raw,'g','a').rounds
  assert.deepEqual(rounds[0].progress,a.state);assert.equal(rounds[1].progress,undefined)
  assert.ok(!JSON.stringify(rounds[0].progress).includes('page:'))
  assert.equal(normalizeProgressState({...a.state,objects:[{...a.state.objects[0],ever:'00'}]}),undefined)
})
test('optional JSON units must be anchored; a malformed measure does not block regular acceptance',()=>{
  const anchor='交付 items.json，要求 /A = 3，/B = 7。'
  const c=normalizeContract(raw(anchor),anchor);assert.deepEqual(c.requirements[0].evidencePolicy.jsonTests,policy.jsonTests);assert.ok(validateContract(c,anchor).valid)
  const bogus=raw(anchor);bogus.requirements[0].evidencePolicy={...policy,jsonTests:[{path:'/wrong',value:42}]}
  const regular=normalizeContract(bogus,anchor);assert.ok(validateContract(regular,anchor).valid);assert.equal(regular.requirements[0].evidencePolicy.jsonTests,undefined)
  assert.equal(normalizeContract(raw(anchor),'other anchor').requirements[0].evidencePolicy.jsonTests,undefined)
  const extra={...c.requirements[0],id:'r2',quote:'附页'}
  assert.equal(validateContractAmendment(c,{...c,requirements:[{...regular.requirements[0]},extra]},{quote:'附页'}).valid,false)
})
test('malformed decisions cannot normalize into an accepted contract without its question or options',()=>{
  const a='交付销售报告',base=raw(a),q={text:'报告格式',question:'采用什么格式？',blocking:true}
  for(const malformed of [q,[{...q,blocking:'true'}],[...Array.from({length:100},()=>({text:'备注',blocking:false})),q],
      [{...q,options:[1,2,3,4,5].map(n=>({label:String(n)}))}],[{...q,options:{label:'表格'}}]]) {
    const check=validateContract(normalizeContract({...base,ambiguities:malformed},a),a)
    assert.equal(check.valid,false);assert.ok(check.problems.some(p=>p.code==='CONTRACT_AMBIGUITY_SHAPE'))
  }
  for(const ok of [undefined,[],[q],[{text:'术语说明'}]]) {
    assert.equal(validateContract(normalizeContract({...base,ambiguities:ok},a),a).valid,true)
  }
})
test('contract parser accepts a unique complete bare/fenced/explicit wrapper and never repairs a missing contract',()=>{
  const c=raw('真正的目标'),s=JSON.stringify(c)
  for(const a of [s,'```json\n'+s+'\n```',JSON.stringify({contract:c})]) assert.deepEqual(extractContractCandidate(a),c)
  for(const a of ['[ '+s+' ]',s+' '+s,s.slice(0,-1),'这里是示例：'+s,JSON.stringify({contract:c,other:c}),'null']) assert.equal(extractContractCandidate(a),undefined)
  const empty=normalizeContract(extractContractCandidate('{}'),'用户原话')
  assert.equal(validateContract(empty,'用户原话').valid,false)
  assert.equal(validateContract(normalizeContract(c,'无此条'),'无此条').valid,false)
  const feedback=buildContractInput({anchor:'用户原话',problems:[{code:'CONTRACT_REQUIREMENTS',message:'requirements 至少要有 1 条'}]})
  assert.match(feedback,/用户原话/);assert.match(feedback,/不是用户的歧义/);assert.match(feedback,/不要编造/)
  assert.ok(PARK.contractUnavailable.includes('暂未生成'))
})
