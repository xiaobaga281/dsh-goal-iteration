import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeVerdict, gateContractVerdict, carriedAfter,
  stripAnsweredBlocking, normalizeContract, validateContract,
  validateContractAmendment, buildVerifierInput,
} from '../logic.js'
import { answersAccept, isExplicitArtifactAcceptance } from '../questions.js'

const req = { id:'r1', quote:'写出完整说明', statement:'交付完整说明', evidenceNeeded:'最终回复正文', critical:true }
const contract = { version:1, revision:1, goalReading:'说明', doneDefinition:'交付', requirements:[req], ambiguities:[] }
const old = '说明必须包含操作步骤'
const receipt = 'response:157'
const context = { carried:[old], evidenceReceipts:new Set([receipt]) }
const judge = (fields, policy, ctx = context) => gateContractVerdict(
  normalizeVerdict({ passed:true, criteria:[{id:'r1',status:'met',evidenceRefs:[receipt]}], ...fields }),
  { ...contract, requirements:[{...req,...(policy ? {evidencePolicy: policy} : {})}] },ctx)
const settlement = { text:old, criterionId:'r1', receipt }

test('invalid left/ledger/settlements cannot become an explicit empty ledger', () => {
  for(const fields of [{left:[{text:old}]},{left:'done'},{left:['']},{ledger:[{criterionId:'r1'}]},
    {ledger:[{text:old,blocking:'false'}]},{settlements:[{text:old}]}]) {
    const result = judge(fields)
    assert.equal(result.ok,false)
    assert(result.problems.some(p=>p.code==='VERDICT_LEDGER_SHAPE'))
    assert.deepEqual(carriedAfter(result.verdict,[old]),[old])
  }
})

test('omission, explicit [], and an invented proof do not settle an old item', () => {
  for(const fields of [{},{left:[]},{ledger:[]},{left:[],settledTexts:[old]}]) {
    const r=judge(fields)
    assert.deepEqual(carriedAfter(r.verdict,[old]),[old])
    assert.equal(r.verdict.passed,false)
  }
  for (const change of [{receipt:'response:0000'},{text:'近似但不是本条账'},{criterionId:'foreign'}]) {
    assert.equal(judge({settlements:[{...settlement,...change}]}).ok,false)
  }
})

test('one receipted response settles one item; the other open debt is not lost', () => {
  const result=judge({settlements:[settlement],left:[]},{kind:'response'},
    {...context,carried:[old,'保留后续案例']})
  assert.equal(result.ok,true)
  assert.deepEqual(carriedAfter(result.verdict,[old,'保留后续案例']),['保留后续案例'])
  assert.equal(result.verdict.passed,false)
  const complete=judge({settlements:[settlement],left:[]},{kind:'response'})
  assert.equal(complete.ok,true)
  assert.equal(complete.verdict.passed,true)
  assert.deepEqual(carriedAfter(complete.verdict,[old]),[])
})

test('a released response proves a textual deliverable, not a claimed external action', () => {
  for (const pol of [{kind:'check'},{kind:'host'},{kind:'human'},{kind:'artifact'},{kind:'visual',artifact:'sheet.pdf'}]) {
    assert.equal(judge({settlements:[settlement]},pol).ok,false)
  }
  const elsewhere=judge({settlements:[{...settlement,receipt:'response:156'}]},{kind:'response'},
    {...context,evidenceReceipts:new Set([receipt,'response:156'])})
  assert.equal(elsewhere.ok,false,'a real receipt from this audit must also be cited for this requirement')
  const withRef = normalizeVerdict({criteria:[{id:'r1',status:'met',evidenceRefs:[receipt,receipt]}]})
  assert.deepEqual(withRef.criteria[0].evidenceRefs,[receipt])
})

test('unrelated blocking questions with identical option labels do not share authorization', () => {
  const options=[{label:'需要'},{label:'不需要'}]
  const oldQuestion={text:'目录树',question:'是否生成目录树？',options:options.map(o=>o.label),answer:'需要'}
  const different={text:'封面署名',question:'是否加上署名？',blocking:true,options}
  const exact={text:oldQuestion.text,question:oldQuestion.question,blocking:true,options}
  const stripped=stripAnsweredBlocking({ambiguities:[different,exact]},[oldQuestion])
  assert.deepEqual(stripped.contract.ambiguities,[different])
})

test('visual scope validation and legacy or file-free policy do not force new files', () => {
  for(const policy of [undefined,{kind:'response'},{kind:'check'},{kind:'host'},{kind:'human'},
    {kind:'visual',artifact:'demo.pdf',pages:[1,2]}, {kind:'visual',artifact:'a1',sheet:'Sheet',range:'B1:B2'}]) {
    const r={...req,...(policy?{evidencePolicy:policy}:{})}
    assert.equal(validateContract(normalizeContract({...contract,requirements:[r]}),req.quote).valid,true)
  }
  for(const bad of [{kind:'visual'},{kind:'visual',artifact:'demo.pdf',pages:[0]},
    {kind:'check',pages:'all'},{kind:'response',artifact:'not-relevant'}]) {
    assert.equal(validateContract(normalizeContract({...contract,requirements:[{...req,evidencePolicy:bad}]}),req.quote).valid,false)
  }
})

test('a contract gap can append once without dropping/downgrading existing requirements', () => {
  const gap={quote:'还要列出限制',statement:'列出限制',evidenceNeeded:'最终回复'}
  const added={id:'r2',...gap,critical:true}
  assert.equal(validateContractAmendment(contract,{requirements:[req,added]},gap).valid,true)
  for(const requirements of [[added],[{...req,critical:false},added],[{...req,evidencePolicy:{kind:'check'}},added],
    [req,{...added,quote:'其他话'}],[added,req]]) {
    assert.equal(validateContractAmendment(contract,{requirements},gap).valid,false)
  }
})

test('current gap only, no accidental approvals from deferral, objection or an unrelated card',()=>{
  for(const custom of ['不能接受','Not OK','等我确认后再说','我确认了吗？','会通过吗','okay, if it passes','all but the charts']) {
    assert.equal(answersAccept([{id:'evidence-gap',custom}]),false)
    assert.equal(isExplicitArtifactAcceptance(custom,{context:'chat'}),false)
  }
  assert.equal(answersAccept([{id:'evidence-gap',selected:['接受当前产物，完成目标']}]),true)
  assert.equal(answersAccept([{id:'wrong',selected:['接受当前产物，完成目标']}]),false)
})

test('sensitive values are redacted in evidence, checks, diff and the executor self-report',()=>{
  const token='synthetic-secret-before-redaction'
  const guarded=buildVerifierInput({anchor:req.quote,evidence:'token="'+token+'"',workspaceDiff:'password='+token,
    artifacts:'API_KEY='+token,selfReport:'Authorization: Bearer '+token,
    checks:[{command:'token='+token,outputTail:'passwd='+token}],evidenceReceipts:new Set([receipt])})
  assert.ok(!guarded.includes(token))
  assert.ok(guarded.includes(receipt))
  assert.ok(guarded.includes(req.quote))
})
