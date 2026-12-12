const assert=require('node:assert/strict');const{test}=require('node:test');const{DatabaseSync}=require('node:sqlite');
const{migrateDatabase}=require('../dist/database/migrations');const{ChatTools}=require('../dist/chat/chat.tools');
function fixture(t){const db=new DatabaseSync(':memory:');migrateDatabase(db);t.after(()=>db.close());
 db.exec("INSERT INTO tenders(id,title,reference_number,issuing_authority,source_url,start_date,submission_deadline) VALUES ('t','IT Hardware','ITOPS-18','PITB','listing','2026-12-11','2026-12-28')");
 for(const[id,url,status]of[['d','main','ready'],['old','versioned','ready'],['new','versioned','ready'],['pending','pending','pending']])db.prepare("INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url,ingestion_status) VALUES (?,'t','Hardware','bidding_document',?,?)").run(id,url,status);
 for(let n=1;n<=7;n++)db.prepare('INSERT INTO document_pages VALUES (?,?,?,?,?)').run('p'+n,'d',n,n===7?'X'.repeat(17000):'Evidence '+n,'text');
 const item=db.prepare('INSERT INTO tender_items(id,tender_id,tender_document_id,document_page_id,item_name,quantity,raw_extraction) VALUES (?,\'t\',?,?,?,?,?)');
 for(let n=1;n<=3;n++){item.run('i'+n,'d','p'+n,'MacBook '+n,n,JSON.stringify({itemNumber:n,lotNumber:'1'}));db.prepare('INSERT INTO tender_item_requirements(id,tender_item_id,document_page_id,attribute,value,evidence) VALUES (?,?,?,?,?,?)').run('r'+n,'i'+n,'p'+n,'ram',16,'16 GB RAM');}
 item.run('obsolete','old',null,'Old equipment',1,'{}');item.run('queued','pending',null,'Queued equipment',1,'{}');
 db.exec("INSERT INTO tender_extensions(id,tender_id,tender_document_id,new_deadline) VALUES ('e','t','d','2027-01-01')");
 const searches=[];const tools=new ChatTools({connection:db},{search:async(...args)=>{searches.push(args);return[];}});
 return{db,tools,searches,call:(tool,args)=>tools.execute({tool,args},new AbortController().signal)};}

test('all eight retrieval tools use canonical data, current versions and source pages',async t=>{
 const f=fixture(t);assert.equal(f.tools.catalogue().length,1);
 const items=await f.call('getTenderItems',{tenderId:'t'});assert.equal(items.coverage.total,3);assert.deepEqual(items.rows.map(r=>r.id),['i1','i2','i3']);assert.ok(items.rows.every(r=>r.totalRequirements===1));
 const req=await f.call('getItemRequirements',{tenderId:'t'});assert.equal(req.coverage.total,3);assert.equal(req.rows[0].pageId,'p1');
 assert.equal((await f.call('getTenderDetails',{tenderId:'t'})).rows[0].submissionDeadline,'2026-12-28');
 const docs=await f.call('listTenderDocuments',{tenderId:'t'});assert.equal(docs.rows.find(r=>r.id==='old').isCurrentReady,0);assert.equal(docs.rows.find(r=>r.id==='pending').isCurrentReady,0);
 assert.equal((await f.call('getDeadlineHistory',{tenderId:'t'})).rows[0].reconciliationStatus,'unreviewed');
 assert.equal((await f.call('searchTenders',{reference:'ITOPS-18',startDate:'2026-12-01',endDate:'2026-12-31',itemQuery:'MacBook AND RAM'})).coverage.total,1);
 const semantic=await f.call('searchTenderPassages',{query:'Experience?',tenderIds:['t']});assert.equal(f.searches.length,1);assert.equal(semantic.coverage.exhaustive,false);assert.equal(semantic.coverage.scope,'semantic_matches');
 assert.equal((await f.call('readDocumentPages',{documentId:'d',startPage:1,endPage:2})).rows.length,2);
 assert.equal(f.tools.source('p1').pageNumber,1);assert.equal(f.tools.source('unknown'),undefined);
});

test('filters, pagination and long-page coverage remain explicit',async t=>{
 const f=fixture(t);const result=await f.call('getTenderItems',{tenderId:'t',offset:1});assert.equal(result.coverage.total,3);assert.equal(result.coverage.returned,2);assert.equal(result.coverage.offset,1);
 assert.equal((await f.call('getItemRequirements',{tenderId:'t',itemIds:['i2']})).rows[0].id,'r2');
 assert.equal((await f.call('getTenderItems',{tenderId:'t',itemQuery:'MacBook 3',lotNumber:'1'})).rows.length,1);
 const long=await f.call('readDocumentPages',{documentId:'d',startPage:7,endPage:7});assert.equal(long.rows[0].textHasMore,true);assert.equal(long.rows[0].nextTextOffset,16000);
 const tail=await f.call('readDocumentPages',{documentId:'d',startPage:7,endPage:7,textOffset:16000});assert.equal(tail.rows[0].text.length,1000);assert.equal(tail.rows[0].textHasMore,false);
 const missing=await f.call('readDocumentPages',{documentId:'d',startPage:6,endPage:9});assert.equal(missing.coverage.hasMore,true);
 for(let n=4;n<=101;n++)f.db.prepare("INSERT INTO tender_items(id,tender_id,tender_document_id,item_name) VALUES (?,'t','d','Extra')").run('i'+n);
 const page=await f.call('getTenderItems',{tenderId:'t'});assert.equal(page.coverage.total,101);assert.equal(page.coverage.returned,100);assert.equal(page.coverage.nextOffset,100);
});

test('tool arguments cannot execute SQL, bypass readiness or exceed read bounds',async t=>{
 const f=fixture(t);
 for(const[tool,args]of[['constructor',{}],['getTenderItems',{tenderId:"t' OR 1=1 --"}],['getTenderItems',{tenderId:'t',sql:'DROP TABLE tenders'}],['readDocumentPages',{documentId:'d',startPage:1,endPage:7}],['readDocumentPages',{documentId:'old',startPage:1,endPage:1}],['getTenderItems',{tenderId:'t',offset:-1}],['getItemRequirements',{tenderId:'t',itemIds:[]}],['searchTenders',{startDate:'2026-02-30'}]])await assert.rejects(f.call(tool,args));
 assert.equal((await f.call('searchTenders',{keyword:"' OR 1=1 --"})).rows.length,0);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM tenders').get().n,1);
 const stop=new AbortController();stop.abort(new Error('Stopped'));await assert.rejects(f.tools.execute({tool:'getTenderDetails',args:{tenderId:'t'}},stop.signal),/Stopped/);
});
