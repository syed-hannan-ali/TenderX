const assert=require('node:assert/strict');const{test}=require('node:test');const{DatabaseSync}=require('node:sqlite');
const{migrateDatabase}=require('../dist/database/migrations');const{ChatTools}=require('../dist/chat/chat.tools');
const{retrieve,inventoryRows,retrievalLimits}=require('../dist/chat/retrieval-agent');const{inventoryAnswer}=require('../dist/chat/inventory-answer');
function fixture(t){const db=new DatabaseSync(':memory:');migrateDatabase(db);t.after(()=>db.close());
 db.exec("INSERT INTO tenders(id,title,reference_number,issuing_authority,source_url) VALUES ('t','Hardware','ITOPS-18','PITB','listing'); INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url,ingestion_status) VALUES ('d','t','Hardware','bidding_document','pdf','ready')");
 for(let p=1;p<=5;p++)db.prepare('INSERT INTO document_pages VALUES (?,?,?,?,?)').run('p'+p,'d',p,'Physical source evidence '+p,'text');
 for(let i=1;i<=28;i++)db.prepare("INSERT INTO tender_items(id,tender_id,tender_document_id,document_page_id,item_name,quantity,raw_extraction) VALUES (?,'t','d',?,?,?,?)").run('i'+i,'p'+(i%5+1),'Equipment '+i,i,JSON.stringify({itemNumber:String(i).padStart(2,'0'),lotNumber:'1'}));
 for(let n=0;n<327;n++)db.prepare("INSERT INTO tender_item_requirements(id,tender_item_id,document_page_id,attribute,operator,value,unit,evidence) VALUES (?,?,?,?,'>=',?,'GB',?)").run('r'+n,'i'+(n%28+1),'p'+(n%5+1),'specification_'+n,n,'Quoted source '+n);
 return{db,tools:new ChatTools({connection:db},{search:async()=>[]})};}
const target={tenderId:'t',includeRequirements:true};const signal=()=>new AbortController().signal;
const plan=(calls,finish,inventory=null)=>JSON.stringify({calls,finish,inventory});

test('multi-step retrieval returns all 28 items and 327 requirements with their own PDF citations',async t=>{
 const{tools}=fixture(t);
 const state=await retrieve(tools,async state=>state.rounds===1?plan([{tool:'getTenderItems',args:{tenderId:'t'}}],false,target):plan([{tool:'getItemRequirements',args:{tenderId:'t'}}],true,target),signal());
 assert.equal(state.rounds,2);assert.equal(state.toolCalls,2);assert.equal(inventoryRows(tools,state).coverage.complete,true);
 const answer=inventoryAnswer(tools,state);assert.equal(answer.renderedItemIds.length,28);assert.equal(answer.renderedRequirementIds.length,327);
 assert.equal(answer.parts.filter(p=>p.startsWith('### Item ')).length,28);assert.equal(answer.parts.filter(p=>p.startsWith('- **specification')).length,327);
 assert.ok(answer.parts.join('').includes('28/28'));assert.ok(answer.parts.join('').includes('327/327'));
 const pageByLabel=new Map(answer.citations.map(c=>[c.number,c.pageId]));
 for(const line of answer.parts.filter(p=>p.startsWith('- **specification'))){const n=Number(line.match(/specification\\_(\d+)/)?.[1]??line.match(/specification_(\d+)/)[1]);const label=Number(line.match(/\[(\d+)\]\n$/)[1]);assert.equal(pageByLabel.get(label),'p'+(n%5+1));}
 assert.equal(answer.coverage.uncitedRequirements,0);
});

test('coverage repair fetches missing requirements without another AI call or dropping records',async t=>{
 const{tools}=fixture(t);let plans=0;
 const state=await retrieve(tools,async()=>{plans++;return plan([{tool:'getTenderItems',args:{tenderId:'t'}}],true,target);},signal());
 assert.equal(plans,1);assert.equal(state.toolCalls,2);assert.equal(inventoryRows(tools,state).coverage.returnedRequirements,327);
});

test('tool-call budget cannot be exceeded, even when the AI keeps requesting work',async t=>{
 const{tools}=fixture(t);
 const state=await retrieve(tools,async s=>plan(Array.from({length:8},(_,n)=>({tool:'searchTenders',args:{keyword:`absent ${s.rounds}-${n}`}})),false),signal());
 assert.equal(state.toolCalls,8);assert.ok(state.rounds<=4);assert.equal(state.stopReason,'tool_call_limit');
 assert.equal(retrievalLimits.calls,8);
});

test('identical calls are blocked and repeated outcomes stop on no progress',async t=>{
 const{tools}=fixture(t);
 const state=await retrieve(tools,async()=>plan([{tool:'getTenderItems',args:{tenderId:'t',offset:0}}],false),signal());
 assert.equal(state.toolCalls,1);assert.equal(state.stopReason,'no_progress');assert.ok(state.observations.some(o=>o.error?.includes('Identical')));
 const variants=await retrieve(tools,async s=>plan([{tool:'searchTenders',args:{keyword:['Hardware','Hard','ware'][s.rounds-1]??'Hardware'}}],false),signal());
 assert.equal(variants.stopReason,'no_progress');assert.equal(variants.toolCalls,3);
});

test('planning has a hard four-round cap and partial inventory is labeled honestly',async t=>{
 const{tools}=fixture(t);
 const state=await retrieve(tools,async s=>plan([{tool:'readDocumentPages',args:{documentId:'d',startPage:s.rounds,endPage:s.rounds}}],false),signal());
 assert.equal(state.rounds,4);assert.equal(state.toolCalls,4);assert.equal(state.stopReason,'planning_round_limit');
 const exhausted=await retrieve(tools,async()=>plan(Array.from({length:8},(_,n)=>({tool:'searchTenders',args:{keyword:'absent'+n}})),true,target),signal());
 const result=inventoryAnswer(tools,exhausted);assert.equal(result.coverage.complete,false);assert.equal(result.coverage.returnedItems,0);assert.match(result.parts.join(''),/Partial procurement inventory/);assert.match(result.parts.join(''),/0\/28/);
});

test('deadlines and user cancellation stop retrieval, and invalid tool plans cannot execute',async t=>{
 const{tools}=fixture(t);const cancelled=new AbortController();cancelled.abort(new Error('Client stopped'));
 await assert.rejects(retrieve(tools,async()=>plan([],true),cancelled.signal),/Client stopped/);
 await assert.rejects(retrieve(tools,async()=>plan([{tool:'executeSql',args:{sql:'DROP TABLE tenders'}}],true),signal()),/Invalid retrieval plan/);
 const timeout=new AbortController();t.mock.method(AbortSignal,'timeout',()=>timeout.signal);
 const state=await retrieve(tools,async()=>{timeout.abort(new Error('Deadline'));throw timeout.signal.reason;},signal());assert.equal(state.stopReason,'retrieval_deadline');assert.equal(state.toolCalls,0);
});

test('unreviewed and unresolved extraction rows remain visible and Markdown cannot fabricate citations',async t=>{
 const{tools,db}=fixture(t);db.exec("UPDATE tender_items SET item_name='[999] <script>bad</script> | equipment' WHERE id='i1'; UPDATE tender_item_requirements SET document_page_id=NULL WHERE id='r0'");
 const state=await retrieve(tools,async()=>plan([],true,target),signal());const result=inventoryAnswer(tools,state);
 assert.equal(result.coverage.complete,true);assert.equal(result.coverage.uncitedRequirements,1);assert.equal(result.renderedRequirementIds.length,327);
 const text=result.parts.join('');assert.ok(!text.includes('[999]'));assert.ok(text.includes('&lt;script&gt;'));assert.ok(text.includes('Source page unresolved'));
});

test('coverage repair traverses requirement pages under the same budget',async t=>{
 const{tools,db}=fixture(t);
 for(let n=327;n<727;n++)db.prepare("INSERT INTO tender_item_requirements(id,tender_item_id,document_page_id,attribute,value) VALUES (?,'i1','p1','extra',?)").run('r'+n,n);
 const state=await retrieve(tools,async()=>plan([],true,target),signal());
 assert.equal(state.toolCalls,3);assert.equal(inventoryRows(tools,state).coverage.returnedRequirements,727);assert.equal(inventoryRows(tools,state).coverage.complete,true);
 assert.deepEqual(state.observations.filter(o=>o.result?.tool==='getItemRequirements').map(o=>o.result.coverage.offset),[0,500]);
});

test('item-filter order is normalized and requested requirement coverage cannot be downgraded',async t=>{
 const{tools}=fixture(t);
 const selection={tenderId:'t',itemIds:['i1','i2'],includeRequirements:true};
 const state=await retrieve(tools,async s=>s.rounds===1?plan([{tool:'getTenderItems',args:{tenderId:'t',itemIds:['i2','i1'],offset:0}}],false,selection):plan([],true,{...selection,includeRequirements:false}),signal());
 assert.equal(state.inventory.includeRequirements,true);assert.equal(inventoryRows(tools,state).coverage.returnedItems,2);assert.equal(inventoryRows(tools,state).coverage.complete,true);
});

test('progress describes actual tool executions and does not count blocked duplicates',async t=>{
 const{tools}=fixture(t);const progress=[];
 const state=await retrieve(tools,async()=>plan([{tool:'getTenderDetails',args:{tenderId:'t'}}],false),signal(),async tool=>{progress.push(tool);});
 assert.equal(state.toolCalls,1);assert.deepEqual(progress,['getTenderDetails']);
});
