const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');const {test}=require('node:test');
const {migrateDatabase}=require('../dist/database/migrations');const {readConfiguration}=require('../dist/config.service');
const {ChatTools}=require('../dist/chat/chat.tools');
const searchPlan=(query,tenderIds)=>JSON.stringify({calls:[{tool:'searchTenderPassages',args:{query,...(tenderIds?{tenderIds}:{})}}],finish:true,inventory:null});
const {ChatRepository}=require('../dist/chat/chat.repository');const {ChatService}=require('../dist/chat/chat.service');
function fixture(t){const db=new DatabaseSync(':memory:');migrateDatabase(db);t.after(()=>db.close());
 for(const[id,ref]of[['t1','ITOPS-18'],['t2','EGOV-26']]){
 db.prepare('INSERT INTO tenders(id,title,reference_number,issuing_authority,source_url) VALUES (?,?,?,?,?)').run(id,ref,ref,'PITB','url');
 db.prepare("INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url,ingestion_status) VALUES (?,?,?,'bidding_document',?,'ready')").run('d'+id,id,ref,'url'+id);
 for(const n of[47,48])db.prepare('INSERT INTO document_pages VALUES (?,?,?,?,?)').run(id+'p'+n,'d'+id,n,'Evidence '+n,'text');}
 const repo=new ChatRepository({connection:db});const queries=[];
 const pinecone={search:async(query,scope)=>{queries.push({query,scope});const id=scope?.[0]??'t1';return[47,48].map((pageNumber,index)=>({pageId:id+'p'+pageNumber,documentId:'d'+id,tenderId:id,pageNumber,text:index?'PKR 16 million and above':'Comparable projects',title:id,referenceNumber:id==='t1'?'ITOPS-18':'EGOV-26',documentType:'bidding_document',publishedAt:null}));}};
 const service=new ChatService({values:readConfiguration({KIMI_API_KEY:'test-kimi',PINECONE_API_KEY:'test-pinecone'})},repo,new ChatTools({connection:db},pinecone));
 return{db,repo,service,queries};}
const collect=events=>async(event,data)=>{events.push({event,data})};

test('streaming emits deltas before completion and saves only completed cited turns',{timeout:5000},async t=>{
 const f=fixture(t);const c=f.repo.create();let release,first;const gate=new Promise(r=>release=r);const started=new Promise(r=>first=r);
 f.service.complete=async(_messages,_signal,rewrite,delta)=>{if(rewrite)return searchPlan('Experience ITOPS-18',['t1']);await delta('Comparable projects [1]. ');first();await gate;await delta('PKR 16 million [2].');return'Comparable projects [1]. PKR 16 million [2].';};
 const events=[];const work=f.service.begin({conversationId:c.conversationId,message:'Experience ITOPS-18?'})(collect(events),new AbortController().signal);
 await started;assert.ok(events.some(e=>e.event==='delta'));assert.equal(events.some(e=>e.event==='done'),false);assert.equal(f.repo.history(c.conversationId).length,0);
 assert.throws(()=>f.service.begin({conversationId:c.conversationId,message:'Another question'}),/in progress/);
 release();await work;assert.equal(f.repo.history(c.conversationId).length,2);assert.equal(f.repo.history(c.conversationId)[1].citations.length,2);assert.equal(events.at(-1).event,'done');
});

test('follow-ups use thread history and can switch tenders or search the whole catalogue',async t=>{
 const f=fixture(t);const c=f.repo.create();const plans=[['Experience for ITOPS-18',['t1']],['Minimum amount for ITOPS-18',['t1']],['Experience for EGOV-26',['t2']],['Other tenders requiring experience',null]];let turn=0;
 f.service.complete=async(messages,_signal,rewrite,delta)=>{if(rewrite){if(turn===1){assert.ok(messages.some(m=>m.content.includes('First experience ITOPS-18')));assert.ok(messages.some(m=>m.role==='assistant'&&m.content.includes('Comparable')));assert.ok(messages[0].content.includes('ITOPS-18'));}const[query,tenderIds]=plans[turn];return searchPlan(query,tenderIds);}const answer='Comparable projects [1].';await delta(answer);turn++;return answer;};
 for(const message of['First experience ITOPS-18','What about the amount?','Now EGOV-26','Which other tenders?'])await f.service.begin({conversationId:c.conversationId,message})(async()=>{},new AbortController().signal);
 assert.deepEqual(f.queries.map(q=>q.scope),[['t1'],['t1'],['t2'],null]);assert.ok(f.queries[1].query.includes('ITOPS-18'));assert.equal(f.repo.history(c.conversationId).length,8);assert.equal(f.repo.history(c.conversationId)[5].citations[0].referenceNumber,'EGOV-26');
 const other=f.repo.create();f.service.complete=async(messages,_signal,rewrite,delta)=>{if(rewrite){assert.equal(messages.some(m=>m.content.includes('First experience ITOPS-18')),false);return searchPlan('A new topic',null);}await delta('Hello.');return'Hello.';};
 await f.service.begin({conversationId:other.conversationId,message:'New thread'})(async()=>{},new AbortController().signal);
});

test('missing thread IDs, PDF binding, failures and unavailable citations do not save partial answers',async t=>{
 const f=fixture(t);const c=f.repo.create();for(const body of[{message:'hi'},{conversationId:c.conversationId,message:''},{conversationId:c.conversationId,message:'hi',documentId:'d'}])assert.throws(()=>f.service.begin(body),/conversationId/);
 f.service.complete=async(_messages,_signal,rewrite,delta)=>{if(rewrite)return searchPlan('Question',null);await delta('Unfinished answer [99]');return'Unfinished answer [99]';};
 await assert.rejects(f.service.begin({conversationId:c.conversationId,message:'Question'})(async()=>{},new AbortController().signal),/unavailable citation/);assert.equal(f.repo.history(c.conversationId).length,0);
 assert.equal(f.service.errorMessage(new Error('Failure test-kimi')).includes('test-kimi'),false);
 const cancellation=new AbortController();f.service.complete=async(_messages,_signal,rewrite,delta)=>{if(rewrite)return searchPlan('Question',null);await delta('Partial');cancellation.abort(new Error('Cancelled'));throw cancellation.signal.reason;};
 await assert.rejects(f.service.begin({conversationId:c.conversationId,message:'Question'})(async()=>{},cancellation.signal),/Cancelled/);assert.equal(f.repo.history(c.conversationId).length,0);
 assert.doesNotThrow(()=>f.service.begin({conversationId:c.conversationId,message:'Can retry'}));
});

test('complete inventory streams all 28 items and 327 requirements instead of model summaries',async t=>{
 const f=fixture(t);const c=f.repo.create();let plannerCalls=0;
 for(let i=1;i<=28;i++)f.db.prepare("INSERT INTO tender_items(id,tender_id,tender_document_id,document_page_id,item_name,quantity,raw_extraction) VALUES (?,'t1','dt1','t1p47',?,?,?)").run('i'+i,'Equipment '+i,i,JSON.stringify({itemNumber:i,lotNumber:'1'}));
 for(let n=0;n<327;n++)f.db.prepare("INSERT INTO tender_item_requirements(id,tender_item_id,document_page_id,attribute,operator,value,evidence) VALUES (?,?,?,?,'=',?,?)").run('r'+n,'i'+(n%28+1),n%2?'t1p48':'t1p47','specification_'+n,n,'Source quote '+n);
 f.service.complete=async(_messages,_signal,rewrite)=>{assert.equal(rewrite,true,'Complete inventory must not be summarized by the model');plannerCalls++;return JSON.stringify({calls:[],finish:true,inventory:{tenderId:'t1',includeRequirements:true}});};
 const events=[];await f.service.begin({conversationId:c.conversationId,message:'Give all 28 items and every requirement for ITOPS-18'})(collect(events),new AbortController().signal);
 const answer=events.filter(e=>e.event==='delta').map(e=>e.data.text).join('');const done=events.at(-1);
 assert.equal(plannerCalls,1);assert.equal((answer.match(/^### Item /gm)||[]).length,28);assert.equal((answer.match(/^- \*\*specification/gm)||[]).length,327);
 assert.equal(done.event,'done');assert.equal(done.data.coverage.complete,true);assert.equal(done.data.coverage.returnedRequirements,327);assert.equal(done.data.retrieval.toolCalls,2);
 assert.equal(events.filter(e=>e.event==='citation').length,2);assert.equal(f.repo.history(c.conversationId)[1].content,answer);
});

test('repeated tool calls terminate and expose the stop reason through the existing stream',async t=>{
 const f=fixture(t);const c=f.repo.create();
 f.service.complete=async(_m,_s,rewrite,delta)=>{if(rewrite)return JSON.stringify({calls:[{tool:'getTenderDetails',args:{tenderId:'t1'}}],finish:false});const answer='Further retrieval was stopped.';await delta(answer);return answer;};
 const events=[];await f.service.begin({conversationId:c.conversationId,message:'Keep looking'})(collect(events),new AbortController().signal);
 assert.equal(events.at(-1).data.retrieval.toolCalls,1);assert.equal(events.at(-1).data.retrieval.stopReason,'no_progress');assert.ok(events.some(e=>e.event==='delta'&&e.data.text.includes('no progress')));
});
