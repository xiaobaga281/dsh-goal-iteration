import test from 'node:test'
import assert from 'node:assert/strict'

/** Ordinary host entry: a regenerated contract is not a receipt for an unanswered decision. */
export function registerContractEntryCases({harness,runTurn,makeEvents,contractReply,HIT,verbs}) {
  for(const mode of ['unanswered','answered','still malformed']) test('2.36 malformed contract ambiguity: '+mode,async()=>{
    const q={text:'报告格式',question:'报告用表格还是列表？',blocking:true,options:[{label:'表格'},{label:'列表'}]}
    const asked=[];let builds=0
    const h=harness({events:makeEvents(),userQuestions:{async ask(r) {
      asked.push(r.questions.map(i=>i.question))
      return {answers:r.questions.map(i=>({id:i.id,selected:mode==='answered'?['表格']:[]}))}
    }},contract(input){
      const c=JSON.parse(contractReply(input));builds++
      c.requirements[0].evidencePolicy={kind:'response'}
      c.ambiguities=builds===1||mode==='still malformed'?q:builds===2?[q]:[]
      return JSON.stringify(c)
    },reply:JSON.stringify({passed:true,anchorHits:[HIT],criteria:[{id:'c1',status:'met',evidenceRefs:['response:3']}],reason:'已核交付正文',left:[]})})
    await runTurn(h)
    assert.ok(builds>=2,'model gets correction rather than an accidental pass')
    assert.deepEqual(asked,mode==='still malformed'?[]:[[q.question]])
    assert.equal(verbs(h.calls).includes('complete'),mode==='answered')
    assert.equal(h.state.goal.phase,mode==='answered'?'complete':'paused')
  })
  for (const allAnswered of [false,true]) test('2.35 contract rebuild '+(allAnswered?'permits completion after both human decisions':'preserves a skipped decision even if omitted by the model'),async()=>{
    const questions=['是否列出名词表？','是否在封面署名？'], asked=[]
    let builds=0
    const h=harness({events:makeEvents(), userQuestions:{async ask(r){
      asked.push(r.questions.map(i=>i.question))
      return {answers:r.questions.map((q,i)=>({id:q.id,selected:i===0||allAnswered?['需要']:[]}))}
    }},contract(input){
      const c=JSON.parse(contractReply(input))
      c.requirements[0].evidencePolicy={kind:'response'}
      c.ambiguities=++builds===1 ? questions.map(q=>({text:q,question:q,blocking:true,options:[{label:'需要'},{label:'不需要'}]})) : []
      return JSON.stringify(c)
    },reply:JSON.stringify({passed:true,anchorHits:[HIT],criteria:[{id:'c1',status:'met',evidenceRefs:['response:3']}],reason:'已验交付正文',left:[]})})
    await runTurn(h)
    assert.deepEqual(asked,[questions],'a blank box is not re-asked in this batch')
    assert.equal(h.state.goal.phase,allAnswered?'complete':'paused')
    assert.equal(verbs(h.calls).includes('complete'),allAnswered)
    if(!allAnswered) assert.ok(h.state.goal.objective.includes(questions[1]))
  })
}
