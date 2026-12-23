import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function registerHostProgressCases({harness,runTurn,makeEvents,contractReply,verbs,HIT,parseObjective}) {
  const makePass=()=>JSON.stringify({passed:true,reason:'本轮实际答复',anchorHits:[HIT],left:[],criteria:[{id:'c1',status:'met',evidenceRefs:['response:3']}]})
  for(const mode of ['same','tightened','restored'])test('2.36 detects real access changes between verdict edit and final Host completion: '+mode,async()=>{
    const events=makeEvents(),h=harness({events,reply:makePass(),contract:i=>{const c=JSON.parse(contractReply(i));c.requirements[0].evidencePolicy={kind:'response'};return JSON.stringify(c)}})
    let n=1000,seen=false
    const orig=h.ctx.goals.edit.bind(h.ctx.goals)
    h.ctx.goals.edit=(...args)=>{const x=orig(...args)
      if(!seen&&parseObjective(h.state.goal.objective).verdict?.kind==='passed') {
        seen=true
        if(mode!=='same')events.push({seq:++n,type:'sandbox/mode',data:{mode:'read-only'}})
        if(mode==='restored')events.push({seq:++n,type:'sandbox/mode',data:{mode:'workspace-write'}})
      }
      return x
    }
    await runTurn(h)
    assert.equal(seen,true);assert.equal(h.state.goal.phase,mode==='same'?'complete':'paused')
    assert.equal(verbs(h.calls).includes('complete'),mode==='same')
    if(mode!=='same')assert.match(h.state.goal.objective,/权限|工作区/)
  })
  test('technical errors retain their cause but never echo credential-like values into history, warnings or diagnostics',async()=>{
    const marker='ONLY_SYNTHETIC_FIXTURE_PASS123', cause='fixture upstream is unavailable', previous=process.env.DSH_GOAL_ITERATION_DIAG
    try{
      process.env.DSH_GOAL_ITERATION_DIAG='1'
      const h=harness({reply:makePass()})
      h.ctx.llm.prepareCall=async()=>{throw new Error(cause+' password='+marker)}
      await runTurn(h)
      assert.equal(h.state.goal.phase,'paused')
      const log=readFileSync(join(process.env.DSH_GOAL_ITERATION_HOME,'goal-iteration-diag.jsonl'),'utf8')
      const warn=h.calls.filter(x=>x[0]==='warn').map(x=>x[1]).join('\n')
      for(const destination of [log,warn,h.state.goal.objective]){
        assert.ok(destination.includes(cause));assert.ok(!destination.includes(marker))
      }
      assert.ok(h.state.goal.objective.includes(HIT))
    } finally {
      if(previous===undefined)delete process.env.DSH_GOAL_ITERATION_DIAG;else process.env.DSH_GOAL_ITERATION_DIAG=previous
    }
  })
  for(const change of ['pause','sandbox','route'])test('cancelled scope sends no second contract request after malformed reply: '+change,async()=>{
    const events=makeEvents();let h,requests=0,verdicts=0,provider='original'
    h=harness({events,config:{provider:{get:()=>provider},model:'model-a'},
      contract:input=>{
        if(++requests===1){
          if(change==='sandbox')events.push({seq:100,type:'sandbox/mode',data:{mode:'read-only'}})
          else if(change==='route')provider='replacement'
          else{
            h.state.goal={...h.state.goal,phase:'paused',revision:h.state.goal.revision+1}
            for(const fn of h.presented['goal/changed']??[])fn({agent:h.agent,change:{operation:'pause',goal:h.state.goal}})
          }
          return '{bad-json'
        }
        return contractReply(input)
      },reply:()=>{verdicts++;return makePass()}})
    await runTurn(h)
    assert.equal(requests,1);assert.equal(verdicts,0);assert.equal(h.state.goal.phase,'paused')
    assert.ok(!verbs(h.calls).includes('complete') && !verbs(h.calls).includes('resume'))
    if(change==='pause')assert.deepEqual(verbs(h.calls),['disarm'])
  })
  test('2.36 malformed then valid contract repairs on the same route without asking for the target again',async()=>{
    let attempts=0,asked=0
    const h=harness({contract:input=>{if(++attempts===1)return 'bad JSON';const c=JSON.parse(contractReply(input));c.requirements[0].evidencePolicy={kind:'response'};return JSON.stringify(c)},reply:makePass(),userQuestions:{ask:async()=>{asked++;return {answers:[]}}}})
    await runTurn(h)
    assert.equal(attempts,2);assert.equal(asked,0)
    assert.equal(h.state.goal.phase,'complete')
  })
}
