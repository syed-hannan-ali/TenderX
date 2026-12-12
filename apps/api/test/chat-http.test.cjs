require('reflect-metadata');
const assert=require('node:assert/strict');const {test}=require('node:test');const http=require('node:http');
const {mkdtempSync,mkdirSync,writeFileSync,rmSync}=require('node:fs');const {join}=require('node:path');const {tmpdir}=require('node:os');
const {NestFactory}=require('@nestjs/core');const {ApiModule}=require('../dist/api.module');const {DatabaseService}=require('../dist/database.service');
const {ChatRepository}=require('../dist/chat/chat.repository');
const doc='10000000-0000-4000-8000-000000000001';
function request(port,path,body,onData){return new Promise((resolve,reject)=>{
 const req=http.request({hostname:'127.0.0.1',port,path,method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json'}},res=>{
 let raw='';res.on('data',part=>{raw+=part;onData?.(raw,req)});const finish=()=>resolve({status:res.statusCode,headers:res.headers,raw});res.on('end',finish);res.on('close',finish);res.on('error',error=>{if(error.code!=='ECONNRESET')reject(error)});
 });req.on('error',error=>{if(error.code!=='ECONNRESET')reject(error)});req.end(body===undefined?undefined:JSON.stringify(body));});}
const events=raw=>raw.split('\n\n').filter(part=>part.startsWith('event:')).map(part=>({event:part.split('\n')[0].slice(7),data:JSON.parse(part.split('\n').find(line=>line.startsWith('data:')).slice(6))}));
const sse=(text,finish='stop')=>new Response('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\ndata: '+JSON.stringify({choices:[{delta:{},finish_reason:finish}]})+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
async function fixture(t,answer,planner){
 const root=mkdtempSync(join(tmpdir(),'tenderx-http-'));const previous={};const env={SQLITE_PATH:':memory:',DOCUMENT_STORAGE_PATH:join(root,'documents'),INGESTION_ENABLED:'false',KIMI_API_KEY:'test-kimi',PINECONE_API_KEY:'test-pinecone'};
 for(const[key,value]of Object.entries(env)){previous[key]=process.env[key];process.env[key]=value;}
 const app=await NestFactory.create(ApiModule,{logger:false});app.setGlobalPrefix('api');const db=app.get(DatabaseService).connection;
 db.exec("INSERT INTO tenders(id,title,reference_number,issuing_authority,source_url) VALUES ('t','Hardware','ITOPS-18','PITB','url')");
 db.prepare("INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url,ingestion_status,local_file_path) VALUES (?,'t','Hardware','bidding_document','url','ready','test.pdf')").run(doc);
 for(const n of[47,48]){db.prepare('INSERT INTO document_pages VALUES (?,?,?,?,?)').run('p'+n,doc,n,n===47?'Comparable projects required':'PKR 16 million and above','text');db.prepare('INSERT INTO passages VALUES (?,?,?,?,?)').run('passage'+n,'p'+n,0,n===47?'Comparable projects required':'PKR 16 million and above','multilingual-e5-large');}
 mkdirSync(env.DOCUMENT_STORAGE_PATH,{recursive:true});writeFileSync(join(env.DOCUMENT_STORAGE_PATH,'test.pdf'),'%PDF-1.4\nfixture');
 const calls=[];t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=options.body&&JSON.parse(options.body);calls.push({url,body});
  if(url.includes('chat/completions')){
   assert.equal(body.stream,true);
   if(body.response_format)return sse(JSON.stringify(planner??{calls:[{tool:'searchTenderPassages',args:{query:'Prior experience for ITOPS-18',tenderIds:['t']}}],finish:true,inventory:null}));
   return answer?answer(options):sse('Comparable projects [1] worth PKR 16 million [2].');
  }
  if(url.includes('/indexes/'))return new Response(JSON.stringify({host:'test.example.pinecone.io',dimension:1024,metric:'cosine',status:{ready:true}}));
  if(url.endsWith('/embed'))return new Response(JSON.stringify({data:[{values:Array(1024).fill(0.1)}]}));
  assert.deepEqual(body.filter,{tender_document_id:{$in:[doc]}});
  return new Response(JSON.stringify({matches:[{id:'passage47',score:.9},{id:'passage48',score:.8}]}));
 });
 try{await app.listen(0,'127.0.0.1');}catch(error){await app.close();throw error;}
 t.after(async()=>{await app.close();for(const[key,value]of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}rmSync(root,{recursive:true,force:true});});
 return{app,db,port:app.getHttpServer().address().port,calls,repo:app.get(ChatRepository)};
}

test('curl-style HTTP chat requires a conversation and persists cited history with clickable PDFs',{timeout:10000},async t=>{
 const f=await fixture(t);const created=await request(f.port,'/api/conversations',{});assert.equal(created.status,201);const{id,conversationId}=JSON.parse(created.raw);assert.equal(id,undefined);assert.ok(conversationId);
 assert.equal((await request(f.port,'/api/chat',{message:'Question'})).status,400);
 const result=await request(f.port,'/api/chat',{conversationId,message:'What prior experience is required for ITOPS-18?'});assert.equal(result.status,200);assert.match(result.headers['content-type'],/text\/event-stream/);
 const output=events(result.raw);assert.equal(output[0].event,'meta');assert.equal(output.at(-1).event,'done');const citations=output.filter(row=>row.event==='citation');assert.deepEqual(citations.map(row=>row.data.pageNumber),[47,48]);assert.match(citations[0].data.url,new RegExp(`/api/documents/${doc}/file#page=47$`));
 const pdf=await request(f.port,`/api/documents/${doc}/file`);assert.equal(pdf.status,200);assert.equal(pdf.headers['content-type'],'application/pdf');assert.ok(pdf.raw.startsWith('%PDF-'));
 const followup=await request(f.port,'/api/chat',{conversationId,message:'What about the amount?'});assert.equal(events(followup.raw).at(-1).event,'done');
 const modelCalls=f.calls.filter(call=>call.body?.messages&&!call.body.response_format);assert.ok(modelCalls[1].body.messages.some(m=>m.role==='user'&&m.content.includes('What prior experience')));
 const history=await request(f.port,`/api/conversations/${conversationId}`);assert.equal(JSON.parse(history.raw).messages.length,4);assert.equal(JSON.parse(history.raw).messages[1].citations[0].pageNumber,47);
});

test('HTTP deltas arrive before model completion rather than being buffered',{timeout:10000},async t=>{
 let release,started;const first=new Promise(resolve=>started=resolve);const gate=new Promise(resolve=>release=resolve);
 const f=await fixture(t,()=>new Response(new ReadableStream({async start(controller){
  controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify({choices:[{delta:{content:'Comparable projects [1]. '}}]})+'\n\n'));
  await gate;controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify({choices:[{delta:{content:'PKR 16 million [2].'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'));controller.close();
 }}),{headers:{'Content-Type':'text/event-stream'}}));
 const c=f.repo.create();const pending=request(f.port,'/api/chat',{conversationId:c.conversationId,message:'Experience?'},raw=>{if(raw.includes('event: delta'))started();});
 await first;assert.equal(f.repo.history(c.conversationId).length,0);release();const result=await pending;assert.equal(events(result.raw).at(-1).event,'done');
});

test('stream errors leave no completed turn and client disconnect cancels upstream work',{timeout:10000},async t=>{
 let cancelled;const closed=new Promise(resolve=>cancelled=resolve);let mode='error';
 const f=await fixture(t,options=>mode==='error'?sse('Unsupported citation [99]'):new Response(new ReadableStream({start(controller){
  controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify({choices:[{delta:{content:'Partial answer'}}]})+'\n\n'));
  options.signal.addEventListener('abort',()=>{cancelled();controller.error(options.signal.reason);},{once:true});
 }}),{headers:{'Content-Type':'text/event-stream'}}));
 const c=f.repo.create();const failure=await request(f.port,'/api/chat',{conversationId:c.conversationId,message:'Question'});assert.equal(events(failure.raw).at(-1).event,'error');assert.equal(f.repo.history(c.conversationId).length,0);
 mode='cancel';await request(f.port,'/api/chat',{conversationId:c.conversationId,message:'Question'},(raw,req)=>{if(raw.includes('event: delta'))req.destroy();});await closed;
 assert.equal(f.repo.history(c.conversationId).length,0);
});

test('HTTP inventory response includes every item and requirement, coverage counts and clickable citations',{timeout:10000},async t=>{
 const f=await fixture(t,undefined,{calls:[],finish:true,inventory:{tenderId:'t',includeRequirements:true}});
 for(let i=1;i<=28;i++)f.db.prepare("INSERT INTO tender_items(id,tender_id,tender_document_id,document_page_id,item_name,quantity,raw_extraction) VALUES (?,'t',?,'p47',?,?,?)").run('i'+i,doc,'Equipment '+i,i,JSON.stringify({itemNumber:i}));
 for(let n=0;n<327;n++)f.db.prepare("INSERT INTO tender_item_requirements(id,tender_item_id,document_page_id,attribute,value,evidence) VALUES (?,?,?,?,?,?)").run('r'+n,'i'+(n%28+1),n%2?'p48':'p47','specification_'+n,n,'Source '+n);
 const c=f.repo.create();const result=await request(f.port,'/api/chat',{conversationId:c.conversationId,message:'List all 28 items and their requirements'});
 const output=events(result.raw);const content=output.filter(e=>e.event==='delta').map(e=>e.data.text).join('');
 assert.equal((content.match(/^### Item /gm)||[]).length,28);assert.equal((content.match(/^- \*\*specification/gm)||[]).length,327);
 const done=output.at(-1);assert.equal(done.event,'done');assert.deepEqual(done.data.coverage,{totalItems:28,returnedItems:28,totalRequirements:327,returnedRequirements:327,requirementsRequested:true,complete:true,uncitedItems:0,uncitedRequirements:0});
 assert.equal(done.data.retrieval.toolCalls,2);assert.ok(output.filter(e=>e.event==='citation').every(e=>e.data.url.includes(`/api/documents/${doc}/file#page=`)));
 const structured=output.find(e=>e.event==='inventory').data;
 assert.equal(structured.items.length,28);assert.equal(structured.items.reduce((n,i)=>n+i.requirements.length,0),327);
 assert.equal(structured.markdownLength,content.length);assert.ok(content.startsWith(structured.preamble));
 assert.ok(output.findIndex(e=>e.event==='citation')<output.findIndex(e=>e.event==='delta'));
 assert.equal(new Set(output.filter(e=>e.event==='citation').map(e=>e.data.number)).size,2);
 assert.ok(output.some(e=>e.event==='status'&&e.data.message.includes('technical requirements')));

});
