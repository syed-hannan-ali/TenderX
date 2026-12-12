const assert=require('node:assert/strict');const {DatabaseSync}=require('node:sqlite');const {test}=require('node:test');
const {migrateDatabase}=require('../dist/database/migrations');const {readConfiguration}=require('../dist/config.service');
const {ChatRepository}=require('../dist/chat/chat.repository');const {ChatService}=require('../dist/chat/chat.service');
function fixture(t){const db=new DatabaseSync(':memory:');migrateDatabase(db);t.after(()=>db.close());
 for(const[id,ref]of[['t1','ITOPS-18'],['t2','EGOV-26']]){
 db.prepare('INSERT INTO tenders(id,title,reference_number,issuing_authority,source_url) VALUES (?,?,?,?,?)').run(id,ref,ref,'PITB','url');
 db.prepare("INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url,ingestion_status) VALUES (?,?,?,'bidding_document',?,'ready')").run('d'+id,id,ref,'url'+id);
 for(const n of[47,48])db.prepare('INSERT INTO document_pages VALUES (?,?,?,?,?)').run(id+'p'+n,'d'+id,n,'Evidence '+n,'text');}
 const repo=new ChatRepository({connection:db});const queries=[];
 const pinecone={search:async(query,scope)=>{queries.push({query,scope});const id=scope?.[0]??'t1';return[47,48].map((pageNumber,index)=>({pageId:id+'p'+pageNumber,documentId:'d'+id,tenderId:id,pageNumber,text:index?'PKR 16 million and above':'Comparable projects',title:id,referenceNumber:id==='t1'?'ITOPS-18':'EGOV-26',documentType:'bidding_document',publishedAt:null}));}};
 const service=new ChatService({values:readConfiguration({KIMI_API_KEY:'test-kimi',PINECONE_API_KEY:'test-pinecone'})},{connection:db},repo,pinecone);
 return{db,repo,service,queries};}
const collect=events=>async(event,data)=>{events.push({event,data})};

test('streaming emits deltas before completion and saves only completed cited turns',{timeout:5000},async t=>{
 const f=fixture(t);const c=f.repo.create();let release,first;const gate=new Promise(r=>release=r);const started=new Promise(r=>first=r);
 f.service.complete=async(_messages,_signal,rewrite,delta)=>{if(rewrite)return JSON.stringify({query:'Experience ITOPS-18',tenderIds:['t1']});await delta('Comparable projects [1]. ');first();await gate;await delta('PKR 16 million [2].');return'Comparable projects [1]. PKR 16 million [2].';};
 const events=[];const work=f.service.begin({conversationId:c.conversationId,message:'Experience ITOPS-18?'})(collect(events),new AbortController().signal);
 await started;assert.ok(events.some(e=>e.event==='delta'));assert.equal(events.some(e=>e.event==='done'),false);assert.equal(f.repo.history(c.conversationId).length,0);
 assert.throws(()=>f.service.begin({conversationId:c.conversationId,message:'Another question'}),/in progress/);
 release();await work;assert.equal(f.repo.history(c.conversationId).length,2);assert.equal(f.repo.history(c.conversationId)[1].citations.length,2);assert.equal(events.at(-1).event,'done');
});

test('follow-ups use thread history and can switch tenders or search the whole catalogue',async t=>{
 const f=fixture(t);const c=f.repo.create();const plans=[['Experience for ITOPS-18',['t1']],['Minimum amount for ITOPS-18',['t1']],['Experience for EGOV-26',['t2']],['Other tenders requiring experience',null]];let turn=0;
 f.service.complete=async(messages,_signal,rewrite,delta)=>{if(rewrite){if(turn===1){assert.ok(messages.some(m=>m.content.includes('First experience ITOPS-18')));assert.ok(messages.some(m=>m.role==='assistant'&&m.content.includes('Comparable')));assert.ok(messages[0].content.includes('ITOPS-18'));}const[query,tenderIds]=plans[turn];return JSON.stringify({query,tenderIds});}const answer='Comparable projects [1].';await delta(answer);turn++;return answer;};
 for(const message of['First experience ITOPS-18','What about the amount?','Now EGOV-26','Which other tenders?'])await f.service.begin({conversationId:c.conversationId,message})(async()=>{},new AbortController().signal);
 assert.deepEqual(f.queries.map(q=>q.scope),[['t1'],['t1'],['t2'],null]);assert.ok(f.queries[1].query.includes('ITOPS-18'));assert.equal(f.repo.history(c.conversationId).length,8);assert.equal(f.repo.history(c.conversationId)[5].citations[0].referenceNumber,'EGOV-26');
 const other=f.repo.create();f.service.complete=async(messages,_signal,rewrite,delta)=>{if(rewrite){assert.equal(messages.some(m=>m.content.includes('First experience ITOPS-18')),false);return JSON.stringify({query:'A new topic',tenderIds:null});}await delta('Hello.');return'Hello.';};
 await f.service.begin({conversationId:other.conversationId,message:'New thread'})(async()=>{},new AbortController().signal);
});

test('missing thread IDs, PDF binding, failures and unavailable citations do not save partial answers',async t=>{
 const f=fixture(t);const c=f.repo.create();for(const body of[{message:'hi'},{conversationId:c.conversationId,message:''},{conversationId:c.conversationId,message:'hi',documentId:'d'}])assert.throws(()=>f.service.begin(body),/conversationId/);
 f.service.complete=async(_messages,_signal,rewrite,delta)=>{if(rewrite)return JSON.stringify({query:'Question',tenderIds:null});await delta('Unfinished answer [99]');return'Unfinished answer [99]';};
 await assert.rejects(f.service.begin({conversationId:c.conversationId,message:'Question'})(async()=>{},new AbortController().signal),/unavailable citation/);assert.equal(f.repo.history(c.conversationId).length,0);
 assert.equal(f.service.errorMessage(new Error('Failure test-kimi')).includes('test-kimi'),false);
 const cancellation=new AbortController();f.service.complete=async(_messages,_signal,rewrite,delta)=>{if(rewrite)return JSON.stringify({query:'Question',tenderIds:null});await delta('Partial');cancellation.abort(new Error('Cancelled'));throw cancellation.signal.reason;};
 await assert.rejects(f.service.begin({conversationId:c.conversationId,message:'Question'})(async()=>{},cancellation.signal),/Cancelled/);assert.equal(f.repo.history(c.conversationId).length,0);
 assert.doesNotThrow(()=>f.service.begin({conversationId:c.conversationId,message:'Can retry'}));
});
