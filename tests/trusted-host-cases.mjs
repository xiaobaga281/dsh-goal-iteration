import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { shortHash } from '../artifacts.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Uses the same actual apply()/session event entry as the established host suite. */
export function registerTrustedHostCases({harness,runTurn,makeGoal,makeEvents,artifactEvents,answerTurn,contractReply,HIT,ANCHOR,verbs,parseObjective}) {
  const pass=(over={})=>JSON.stringify({passed:true,anchorHits:[HIT],reason:'按合同逐项校验',left:[],
    criteria:[{id:'c1',status:'met',evidenceRefs:['response:3']}],...over})
  const end={type:'turn/end',data:{turn:1,reason:{kind:'completed'}}}
  test('2.35 rejects append reentry: an oversized goal is synchronously disarmed and parked outside publication',async()=>{
    const a='A'.repeat(4800), events=makeEvents(); events[0].data.goal.objective=a
    const h=harness({events,goal:makeGoal({objective:a,roundsStarted:1}),config:{maxObjectiveChars:4000}})
    let locked=true; const attempts=[]
    for(const action of ['edit','pause']){
      const original=h.ctx.goals[action].bind(h.ctx.goals)
      h.ctx.goals[action]=(...args)=>{attempts.push([action,locked]); if(locked)throw new Error('session append cannot reenter');return original(...args)}
    }
    for(const fn of h.presented['session/event'])fn(h.session,end)
    assert.equal(h.state.goal.activation,'disarmed'); locked=false
    await new Promise(ok=>setTimeout(ok,45))
    assert.equal(h.state.goal.phase,'paused')
    assert.equal(h.state.routes.length,0)
    assert.ok(attempts.length>=1&&attempts.every(([,wasLocked])=>!wasLocked))
    assert.ok(h.state.goal.objective.includes(a))
  })
  for(const fail of [false,true])test('2.35 manual edit invalidates stale '+(fail?'error':'success')+' and schedules a fresh audit without a fake next turn',async()=>{
    const h=harness({reply:pass()})
    const original=h.ctx.llm.prepareCall.bind(h.ctx.llm)
    let oldDone=false, freshBegan=false, stopFresh, signalFresh, timer
    const freshStarted=new Promise(resolve=>{signalFresh=resolve})
    const newer='请只按人工的新目标审计'
    h.ctx.llm.prepareCall=async(req)=>{
      if(!oldDone){
        oldDone=true
        h.state.goal={...h.state.goal,revision:h.state.goal.revision+1,objective:newer}
        for(const fn of h.presented['goal/changed'])fn({agent:h.agent,change:{operation:'edit',goal:h.state.goal}})
        if(fail)throw new Error('old route is offline')
      } else {
        freshBegan=true
        // Observe the new audit before allowing the artificial verifier to alter it.
        return new Promise((_,reject)=>{stopFresh=()=>reject(new Error('isolated test shutdown'));signalFresh()})
      }
      return original(req)
    }
    try {
      for(const fn of h.presented['session/event']) fn(h.session,end)
      // Assert the actual new maintenance request, not how long a busy worker took to schedule it.
      await Promise.race([freshStarted,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('the replacement audit never began')),5000)})])
      assert.ok(freshBegan)
      assert.equal(h.state.goal.phase,'active');assert.equal(h.state.goal.objective,newer)
      assert.ok(!verbs(h.calls).includes('pause') && !verbs(h.calls).includes('complete'))
    } finally {
      clearTimeout(timer)
      for(const fn of h.presented['agent/disposed'])fn({agent:h.agent})
      stopFresh?.()
    }
  })
  test('2.35 disabling verification while the model answers cannot commit or park',async()=>{
    let enabled=true
    const h=harness({config:{enabled:{get:()=>enabled}},reply:()=>{enabled=false;return pass()}})
    await runTurn(h,end);assert.equal(h.state.goal.phase,'active');assert.deepEqual(verbs(h.calls),['disarm'])
  })
  test('2.35 explicit human contract without files asks a scoped question and can finish with a concrete human receipt',async()=>{
    const asked=[]
    const h=harness({contract:input=>{const c=JSON.parse(contractReply(input));c.requirements[0].evidencePolicy={kind:'human'};return JSON.stringify(c)},
      reply:pass(),userQuestions:{async ask(request){const q=request.questions[0];asked.push(q);return {answers:[{id:q.id,selected:['接受当前产物，完成目标']}]}}}})
    await runTurn(h);assert.equal(h.state.goal.phase,'complete');assert.equal(asked.length,1)
    const path=join(process.env.DSH_GOAL_ITERATION_HOME,'goal-iteration-acceptance','s1__goal-1.json')
    const receipt=JSON.parse(readFileSync(path,'utf8'))
    assert.ok(receipt.claims.some(c=>c.criterionId==='c1' && c.method==='human'))
  })
  test('2.35 negative answer to individual non-file human requirement parks without another executor turn',async()=>{
    const h=harness({contract:i=>{const c=JSON.parse(contractReply(i));c.requirements[0].evidencePolicy={kind:'human'};return JSON.stringify(c)},
      reply:pass(),userQuestions:{async ask({questions}){return {answers:[{id:questions[0].id,custom:'不能接受'}]}}}})
    await runTurn(h);assert.equal(h.state.goal.phase,'paused');assert.ok(!verbs(h.calls).includes('resume'))
  })
  test('2.35 a mixed checklist keeps the truly proved item green, not the unresolved human claim',async()=>{
    const h=harness({contract:i=>{const c=JSON.parse(contractReply(i)),r=c.requirements[0];c.requirements=[
      {...r,id:'c1',evidencePolicy:{kind:'response'}},{...r,id:'c2',evidencePolicy:{kind:'human'}}];return JSON.stringify(c)},
      reply:pass({criteria:[{id:'c1',status:'met',evidenceRefs:['response:3']},{id:'c2',status:'met'}]}),
      userQuestions:{async ask({questions}){return {answers:[{id:questions[0].id,custom:'不能接受'}]}}}})
    await runTurn(h);assert.equal(h.state.goal.phase,'paused')
    const list=parseObjective(h.state.goal.objective).acceptance
    assert.ok(list.some(s=>s.includes('c1')&&s.includes('已通过')))
    assert.ok(list.some(s=>s.includes('c2')&&s.includes('待核验')))
  })
  for(const replace of [false,true])test('2.35 final Host commit after the goal edit '+(replace?'rejects a changed signed dependency':'accepts unchanged signed evidence'),async()=>{
    const cwd=mkdtempSync(join(tmpdir(),'gi-final-commit-')),path=join(cwd,'report.txt')
    writeFileSync(path,'reviewed version');const hash=shortHash(readFileSync(path))
    const h=harness({events:artifactEvents(cwd)})
    let called=0, adjusted=false
    h.ctx.llm.stream=async function*(){
      if(++called===1){
        const name='read_artifact',id='one',args='{"id":"a1"}'
        yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:args}
        yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:args}}
        yield {type:'finish',reason:{kind:'tool-calls'}};return
      }
      yield* answerTurn(pass({criteria:[{id:'c1',status:'met',evidenceRefs:['artifact:a1:'+hash]}],artifactRefs:[{id:'a1',hash}]}))
    }
    const edit=h.ctx.goals.edit.bind(h.ctx.goals)
    h.ctx.goals.edit=(...args)=>{const v=edit(...args)
      if(!adjusted && parseObjective(h.state.goal.objective).verdict?.kind==='passed'){
        adjusted=true;if(replace)writeFileSync(path,'changed by a synchronous host observer')
      }
      return v
    }
    await runTurn(h)
    assert.equal(adjusted,true)
    assert.equal(h.state.goal.phase,replace?'paused':'complete')
    assert.equal(verbs(h.calls).includes('complete'),!replace)
    if(replace){const obj=parseObjective(h.state.goal.objective);assert.ok(obj.acceptance.some(s=>s.includes('待核验')));assert.match(obj.verdict.reason,/证据已改变/)}
  })
  test('2.35 repairable evidence hands an actionable missing-file focus back to the executor; it never asks to sign a missing file',async()=>{
    const cwd=mkdtempSync(join(tmpdir(),'gi-proof-missing-'))
    const asked=[]
    const h=harness({events:artifactEvents(cwd),userQuestions:{async ask(q){asked.push(q);return {answers:[]}}},
      reply:pass({artifactRefs:[{id:'a1',hash:'not-present'}]})})
    await runTurn(h); assert.ok(verbs(h.calls).includes('resume')); assert.ok(!verbs(h.calls).includes('complete'))
    assert.match(h.state.goal.objective,/只补验收证据/);assert.equal(asked.length,0)
  })
}

