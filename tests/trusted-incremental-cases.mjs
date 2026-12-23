import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shortHash } from '../artifacts.js'

/** Test-only cases registered inside the verdict suite so they exercise the same real Host entry. */
export function registerIncrementalTests({harness,makeGoal,answerTurn,verbs}) {
  for (const mutation of ['only B changed','unread A also changed','intervening user revision','read scope tightened','scope tightened then restored','unconfirmed initial scope','fresh reads under the new scope']) {
    test('next admitted round: ' + mutation, async t => {
      const base=mkdtempSync(join(tmpdir(),'gi-incr-')), cwd=join(base,'files'), oldHome=process.env.DSH_GOAL_ITERATION_HOME
      mkdirSync(cwd); process.env.DSH_GOAL_ITERATION_HOME=join(base,'state')
      t.after(()=>{if(oldHome===undefined) delete process.env.DSH_GOAL_ITERATION_HOME; else process.env.DSH_GOAL_ITERATION_HOME=oldHome;rmSync(base,{recursive:true,force:true})})
      const files=['report-a.txt','report-b.txt'], paths=files.map(f=>join(cwd,f))
      writeFileSync(paths[0],'A: complete');writeFileSync(paths[1],'B: pending')
      const anchor='核对 report-a.txt 和 report-b.txt 的最终内容',goalId='goal-1'
      const goal=makeGoal({phase:'active',activation:'armed',revision:1,roundsStarted:1,objective:anchor})
      const history=[{seq:0,type:'session',cwd}],reads=[[],[],[]];let seq=0,turn=1,readRequested=false
      const add=(type,data)=>history.push({seq:++seq,time:seq,type,data})
      const change=(operation,g,roundsStarted)=>add('goal/change',{kind:'goal/change',version:1,operation,goal:{...g},roundsStarted,createdAt:1,updatedAt:seq+1})
      if(mutation!=='unconfirmed initial scope') {
        add('permission/preset',{preset:'workspace-write'});add('sandbox/mode',{mode:'workspace-write'});add('approval/policy',{policy:'ask'})
      }
      change('create',goal,0)
      const writeRound=(n,revision,targets)=>{
        add('turn/start',{turn:n})
        add('user/message',{turn:n,role:'user',id:'u'+n,source:{kind:'goal',goalId,round:n,revision},content:[{type:'text',text:'继续'}]})
        for(const f of targets){
          const id='w'+n+f;add('tool/call',{turn:n,name:'write',arguments:JSON.stringify({file_path:f}),callId:id})
          add('tool/result',{turn:n,message:{role:'tool',toolCallId:id,isError:false,content:[{type:'text',text:'ok'}]}})
        }
        // The executor wrote B before the permissions changed; all audit calls afterwards are reads.
        if(n===2 && ['read scope tightened','scope tightened then restored','fresh reads under the new scope'].includes(mutation)) {
          add('sandbox/mode',{mode:'read-only'})
          if(mutation==='scope tightened then restored')add('sandbox/mode',{mode:'workspace-write'})
        }
        add('assistant/message',{turn:n,step:1,message:{id:'m'+n,role:'assistant',content:[{type:'text',text:'交付文件在工作区。'}]}})
        add('turn/end',{turn:n,reason:{kind:'completed'}})
      }
      writeRound(1,1,files)
      const requirements=files.map((name,i)=>({id:i?'rb':'ra',quote:name,statement:'核对 '+name,evidenceNeeded:'当前的文件内容',critical:true,evidencePolicy:{kind:'artifact',artifact:name}}))
      const h=harness({events:history,goal,contract:JSON.stringify({version:1,goalReading:anchor,doneDefinition:anchor,requirements,ambiguities:[]})})
      const edit=h.ctx.goals.edit, resume=h.ctx.goals.resume
      h.ctx.goals.edit=(...args)=>{const result=edit(...args);change('edit',h.state.goal,turn);return result}
      h.ctx.goals.resume=(...args)=>{const result=resume(...args);h.state.goal={...h.state.goal,activation:'armed',revision:h.state.goal.revision+1};change('resume',h.state.goal,turn);return result}
      h.ctx.llm.stream=async function*(){
        if(!readRequested){
          readRequested=true
          for(const id of turn===1||mutation==='fresh reads under the new scope'?['a1','a2']:['a2']){
            reads[turn].push(id)
            yield {type:'block-end',block:{type:'tool-call',id:'t'+turn+id,name:'read_artifact',arguments:JSON.stringify({id})}}
          }
          yield {type:'finish',reason:{kind:'tool-calls'}};return
        }
        const refs=paths.map((p,i)=>({id:'a'+(i+1),hash:shortHash(readFileSync(p))}))
        const criteria=requirements.map((r,i)=>({id:r.id,status:i===1&&turn===1?'unmet':'met',critical:true,statement:r.statement,evidenceRefs:['artifact:'+refs[i].id+':'+refs[i].hash]}))
        yield* answerTurn(JSON.stringify({passed:turn===2,left:[],ledger:[],reason:turn===1?'B 尚待完成':'核对当前版本',anchorHits:files,criteria,artifactRefs:refs,...(turn===1?{nextFocus:'补齐 report-b.txt',nextFocusCriterion:'rb'}:{})}))
      }
      const submit=async()=>{
        const before=h.calls.length, end=history.at(-1)
        for(const fn of h.presented['session/event']??[])fn(h.session,end)
        const terminal=()=>verbs(h.calls.slice(before)).some(k=>['complete','resume','pause','block'].includes(k))
        for(let n=0;n<300&&!terminal();n++)await new Promise(r=>setTimeout(r,5))
        assert.ok(terminal(),'the round should reach an explicit outcome')
        return verbs(h.calls.slice(before))
      }
      assert.equal((await submit()).at(-1),'resume')
      assert.equal(h.state.goal.revision,3,'real active/disarmed resume commits the rearmed revision after edit')
      writeFileSync(paths[1],'B: corrected');turn=2;readRequested=false
      if(mutation==='unread A also changed')writeFileSync(paths[0],'A: someone changed the source')
      if(mutation==='intervening user revision'){h.state.goal={...h.state.goal,revision:h.state.goal.revision+1};change('edit',h.state.goal,1)}
      h.state.goal={...h.state.goal,roundsStarted:2}
      writeRound(2,h.state.goal.revision,[files[1]])
      const second=await submit()
      assert.deepEqual(reads.slice(1),[['a1','a2'],mutation==='fresh reads under the new scope'?['a1','a2']:['a2']])
      assert.equal(second.includes('complete'),['only B changed','fresh reads under the new scope'].includes(mutation),'reuse only a current observation for this goal and unchanged, confirmed permissions; a fresh authorized review remains possible')
    })
  }
}
