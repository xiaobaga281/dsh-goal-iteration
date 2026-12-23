import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shortHash } from '../artifacts.js'
import { parseObjective } from '../logic.js'

const ink = Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,0])
const visualObjective = '逐项核验 report.pdf 的第1至4页；全部正确才结束。'
const marker = '已核对部分，余项须复核'

/** Synthetic model/renderer; only the plugin and its Host entrypoint are real.
 * Do not call an external service or write anything outside this test's temp home. */
export async function runVisualTrace({harness,makeGoal,answerTurn,verbs}, input) {
  const tmp=mkdtempSync(join(tmpdir(),'gi-progress-qa-')), cwd=join(tmp,'files')
  mkdirSync(cwd);const prior=process.env.DSH_GOAL_ITERATION_HOME
  process.env.DSH_GOAL_ITERATION_HOME=join(tmp,'state')
  try {
    const check=input.kind==='check',external=input.kind==='host',prose=input.kind==='response',fileTask=!external&&!prose&&!check,business=input.kind==='json', names=['A','B','C','D'], values=[3,7,5,9], file=business?'items.json':'report.pdf', obj=business?'请交付 items.json，要求 /items/A/count = 3，/items/B/count = 7，/items/C/count = 5，/items/D/count = 9。':check?'运行现有四个本地测试，用命令实际结果核对通过的用例，不得更改用例。':external?'通过现有只读查询核验四个外部任务的实际状态；不执行任何变更。':prose?'交付一段关于四季的文字评论。':visualObjective, target=join(cwd,file), history=[{seq:0,type:'session',cwd}], phases=[],actions=[],renders=[],requests=[]
    writeFileSync(target,'%PDF-1.7\n% qa observation; no real document\n')
    const g=makeGoal({id:'goal-1',phase:'active',activation:'armed',revision:1,roundsStarted:1,maxGoalRounds:5,objective:obj})
    let seq=0,turn=1,read=false
    const add=(type,data)=>history.push({seq:++seq,time:seq,type,data})
    const operation=(op,goal,started)=>add('goal/change',{kind:'goal/change',version:1,operation:op,goal:{...goal},roundsStarted:started,createdAt:1,updatedAt:seq+1})
    for(const [type,data] of [['permission/preset',{preset:'workspace-write'}],['sandbox/mode',{mode:'workspace-write'}],['approval/policy',{policy:'ask'}]])add(type,data)
    operation('create',g,0)
    const contract={version:1,goalReading:obj,doneDefinition:obj,requirements:[{id:'r1',quote:obj,statement:obj,evidenceNeeded:business?'本版文件中指定字段的实际值':check?'现有测试命令的真实退出码和输出':external?'独立的只读业务状态':prose?'本轮的最终文本':'对应版本真实页面图像以及逐项结论',critical:true,evidencePolicy:check?{kind:'check'}:external?{kind:'host'}:prose?{kind:'response'}:business?{kind:'artifact',artifact:file,jsonTests:names.map((v,i)=>({path:'/items/'+v+'/count',value:values[i]}))}:{kind:'visual',artifact:file,pages:[1,2,3,4]}}],ambiguities:[]}
    if(business&&input.legacyPolicy)delete contract.requirements[0].evidencePolicy.jsonTests
    const h=harness({goal:g,events:history,contract:JSON.stringify(contract),config:{stallRounds:3,verifierTimeoutMs:4000},
      resolveModelInfo:async()=>({inputModalities:['text','image']}),
      attachments:{imageLimits:{maxImagesPerMessage:4},async saveImage(req){return {attachmentId:'fixture-png',mediaType:req.mediaType,bytes:req.data.byteLength,width:1,height:1}}},
      officeKit:{async renderImages(r){const pages=r.pages??[1,2,3,4];renders.push({turn,pages:[...pages]});return {pageCount:4,dpi:r.dpi,missingFonts:[],images:pages.map(page=>({page,png:ink,width:1,height:1}))}}}
    })
    const oldEdit=h.ctx.goals.edit,oldResume=h.ctx.goals.resume
    h.ctx.goals.edit=(...a)=>{const v=oldEdit(...a);operation('edit',h.state.goal,turn);return v}
    h.ctx.goals.resume=(...a)=>{const v=oldResume(...a);h.state.goal={...h.state.goal,revision:h.state.goal.revision+1,activation:'armed'};operation('resume',h.state.goal,turn);return v}
    h.ctx.llm.stream=async function* (req){
      requests.push({turn,context:Buffer.byteLength(JSON.stringify([req.system,req.messages])),schema:Buffer.byteLength(JSON.stringify(req.tools??[])),tools:(req.tools??[]).length})
      const pages=input.pages[turn-1]
      if(fileTask&&!read){read=true;const id='read-'+turn
        yield {type:'block-end',index:0,block:{type:'tool-call',id,name:'read_artifact',arguments:JSON.stringify((business?{id:'a1',mode:'text'}:{id:'a1',mode:'render',pages}))}}
        yield {type:'finish',reason:{kind:'tool-calls'}};return
      }
      const win=input.finishAt===turn || turn>=(input.claimFrom??Infinity), receipt='artifact:a1:'+shortHash(readFileSync(target))
      yield* answerTurn(JSON.stringify({passed:win,reason:win?'独立核对完成，模型建议通过':'待核验的条目尚未全部签收',anchorHits:[fileTask?file:obj],criteria:[{id:'r1',status:win?'met':'unmet',critical:true,evidenceRefs:fileTask?[receipt]:[]}],
        artifactRefs:fileTask?[{id:'a1',hash:shortHash(readFileSync(target))}]:[],ledger:win?[]:[{text:marker,criterionId:'r1',blocking:true}],left:win?[]:[marker],...(win?{settlements:(input.noSettlements?[]:parseObjective(h.state.goal.objective)?.carried??[]).map(text=>({text,criterionId:'r1',receipt}))}:{nextFocus:{criterionId:'r1',instruction:'核对 '+file+' 剩余项'}})}))
    }
    for (turn=1;turn<=input.pages.length;turn++){
      if(turn>1 && input.revisionAt===turn){h.state.goal={...h.state.goal,revision:h.state.goal.revision+1};operation('edit',h.state.goal,turn-1)}
      if(business){const m=input.pages[turn-1];const doc={items:Object.fromEntries(names.map((k,i)=>[k,{count:m.includes(i+1)?values[i]:0}]))};if(input.noise)doc.unrelatedTimestamp=turn;writeFileSync(target,JSON.stringify(doc,null,input.formatNoise?turn:0))}
      if(input.rewriteAt===turn)writeFileSync(target,'%PDF-1.7\n% replaced exact measured object\n')
      if(input.noise)writeFileSync(join(cwd,'unrelated.log'),'revision '+turn)
      if(input.permissionAt===turn)add('approval/policy',{policy:'never'});
      read=false;h.state.goal={...h.state.goal,roundsStarted:turn}
      add('turn/start',{turn});add('user/message',{role:'user',source:{kind:'goal',goalId:g.id,round:turn,revision:h.state.goal.revision},content:[{type:'text',text:'继续'}]})
      const id='present-'+turn
      if(fileTask){add('tool/call',{turn,name:'present',arguments:JSON.stringify({files:[{path:file}]}),callId:id})
      add('tool/result',{turn,message:{role:'tool',name:'present',toolCallId:id,isError:false,content:[{type:'text',text:'ok'}]}})}else if(check){const cid='qa-test-'+turn;add('tool/call',{turn,name:'pwsh',arguments:JSON.stringify({command:'npm test'}),callId:cid});add('tool/result',{turn,message:{role:'tool',toolCallId:cid,name:'pwsh',isError:true,content:[{type:'text',text:'TAP (synthetic): passed '+input.pages[turn-1].length+' / 4 tests; other assertions failed, exit code 1'}]}})}else if(external){const cid='inspect-'+turn;add('tool/call',{turn,name:'read_job_state',arguments:'{}',callId:cid});add('tool/result',{turn,message:{role:'tool',toolCallId:cid,name:'read_job_state',isError:false,content:[{type:'json',value:{completed:input.pages[turn-1],snapshot:turn}}]}})}
      add('assistant/message',{turn,message:{role:'assistant',id:'msg-'+turn,content:[{type:'text',text:fileTask?'继续核对 '+file+'。':('本轮结果：'+(prose?'不同措辞。'.repeat(turn):'有新的只读快照'+turn))}]}})
      add('turn/end',{turn,reason:{kind:'completed'}})
      const before=h.calls.length;let job
      h.agent.status='running';h.agent.inbox={nextTurn:[{source:{kind:'goal'}}]};h.agent.runMaintenance=fn=>{job=Promise.resolve().then(()=>fn(new AbortController().signal));return job}
      for(const fn of h.presented['session/event']??[])fn(h.session,history.at(-1))
      h.agent.status='idle';for(const fn of h.presented['agent/status']??[])fn({agent:h.agent,status:'idle'})
      if(!job)throw Error('expected a scheduled Host audit')
      await job;const acts=verbs(h.calls.slice(before));actions.push(acts);phases.push(acts.at(-1))
      if(!acts.includes('resume'))break
    }
    return {phases,actions,renders,requests,last:h.state.goal.objective,warn:h.calls.filter(a=>a[0]==='warn').map(a=>a[1])}
  }finally{if(prior===undefined)delete process.env.DSH_GOAL_ITERATION_HOME;else process.env.DSH_GOAL_ITERATION_HOME=prior;rmSync(tmp,{recursive:true,force:true})}
}

export function registerProgressAcceptanceTests(api) {
  for(const [label,seq] of Object.entries({
    'visual page coverage':{pages:[[1],[2],[3],[1,2,3,4]],finishAt:4},
    'targeted JSON values':{kind:'json',pages:[[1],[1,2],[1,2,3],[1,2,3,4]],finishAt:4},
  }))test('2.36 actual Host: substantiated '+label+' can proceed but not pass early',async()=>{
    const r=await runVisualTrace(api,seq)
    assert.deepEqual(r.phases,['resume','resume','resume','complete'],r.last)
  })
  for(const [label,seq] of Object.entries({
    'repeat a page':{pages:[[1],[1],[1],[1],[1]]},
    'unrelated JSON timestamps':{kind:'json',pages:[[1],[1],[1],[1],[1]],noise:true},
    'JSON reformatting':{kind:'json',pages:[[1],[1],[1],[1],[1]],formatNoise:true},
    'regress and revisit previous maximum':{kind:'json',pages:[[1,2],[1],[1,2],[1],[1,2]]},
  }))test('2.36 actual Host: do not buy extra rounds with '+label,async()=>{
    const r=await runVisualTrace(api,seq)
    assert.equal(r.phases.at(-1),'pause',r.last)
    assert.ok(!r.phases.includes('complete')&&r.phases.length<=3,JSON.stringify(r.phases))
  })
  test('2.36 actual Host: correct file receipt cannot outweigh explicit contrary JSON content',async()=>{
    const r=await runVisualTrace(api,{kind:'json',pages:[[1]],finishAt:1});assert.ok(!r.actions.flat().includes('complete'),r.last)
    for(const key of ['B','C','D'])assert.match(r.last,new RegExp('/items/'+key+'/count'),'name the wrong JSON fields, not an unrelated format error')
  })
  test('2.36 actual Host: repeated partial file and false pass cannot run to the whole budget',async()=>{
    const r=await runVisualTrace(api,{kind:'json',pages:[[1],[1],[1],[1],[1]],claimFrom:1,noSettlements:true})
    assert.equal(r.phases[0],'resume','give the first independently identified missing fields a focused chance')
    assert.equal(r.phases.at(-1),'pause',r.last);assert.equal(r.phases.length,2,r.phases.join(','));assert.ok(!r.phases.includes('complete'));assert.doesNotMatch(r.last,/LEDGER_SETTLEMENT_UNPROVEN/)
  })
  test('2.36 actual Host: false model pass does not block real net repair of the missing fields',async()=>{
    const r=await runVisualTrace(api,{kind:'json',pages:[[1],[1,2],[1,2,3],[1,2,3,4]],claimFrom:1})
    assert.deepEqual(r.phases,['resume','resume','resume','complete'],r.last)
  })
  for(const kind of ['host','response','check'])test('2.36 actual Host: do not invent comparable units for '+kind,async()=>{
    const r=await runVisualTrace(api,{kind,pages:[[1],[1,2],[1,2,3],[1,2,3,4]]});assert.deepEqual(r.phases,['resume','resume','pause'],r.last)
  })
  const {harness,makeEvents,contractReply,HIT}=api
  for (const scenario of ['clean','empty-then-valid','bad-json-then-valid','bad-authorized-fallback','all-bad']) {
    test('2.36 contract generation: '+scenario,async()=>{
      const events=makeEvents(),allowFallback=['bad-authorized-fallback','all-bad'].includes(scenario)
      if(allowFallback)events.push({seq:9,type:'request/header',data:{header:{config:{provider:'session-authorized',model:'model-b'}}}})
      let generated=0,verdictCalls=0,questions=0;let h
      const rawEmpty=JSON.stringify({version:1,goalReading:'',doneDefinition:'',requirements:[],ambiguities:[]})
      h=harness({events,config:{provider:'configured',model:'model-a',verifierTimeoutMs:3000},
        contract:input=>{
          generated++
          if(scenario==='all-bad' || (scenario==='bad-authorized-fallback'&&h.state.routes.at(-1)!=='session-authorized') || (scenario==='empty-then-valid'&&generated===1))return rawEmpty
          if(scenario==='bad-json-then-valid'&&generated===1)return '{"requirements":['
          return contractReply(input)
        },
        userQuestions:{ask:async()=>{questions++;throw Error('a contract-format fault is not a user decision')}},
        reply:()=>{verdictCalls++;return JSON.stringify({passed:true,reason:'宿主观测已复核',anchorHits:[HIT],left:[],criteria:[{id:'c1',status:'met',critical:true,evidenceRefs:['host:5']}]})}
      })
      let job;h.agent.status='running';h.agent.inbox={nextTurn:[{source:{kind:'goal'}}]};h.agent.runMaintenance=fn=>{job=Promise.resolve().then(()=>fn(new AbortController().signal));return job}
      for(const fn of h.presented['session/event']??[])fn(h.session,events.findLast(e=>e.type==='turn/end'))
      h.agent.status='idle';for(const fn of h.presented['agent/status']??[])fn({agent:h.agent,status:'idle'});assert.ok(job);await job
      assert.equal(questions,0);assert.ok(generated>=1&&generated<=4,'format recovery must stay bounded')
      if(scenario==='all-bad'){
        assert.equal(h.state.goal.phase,'paused');assert.equal(verdictCalls,0);assert.ok(!api.verbs(h.calls).includes('complete'))
        assert.match(h.state.goal.objective,/合同|验收/);assert.match(h.state.goal.objective,/生成|模型|路由|格式/,'technical cause is visible')
        assert.ok(h.state.goal.objective.includes(HIT),'preserve original objective')
      }else{
        assert.equal(h.state.goal.phase,'complete',h.state.goal.objective)
        assert.equal(verdictCalls,1)
        if(scenario==='clean')assert.equal(generated,1,'no extra work on a valid contract')
        if(scenario==='bad-authorized-fallback')assert.ok(h.state.routes.includes('session-authorized'),'use only the already-selected other route')
      }
    })
  }
}
