const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {test}=require('node:test');
const {migrateDatabase}=require('../dist/database/migrations');
const {ChatRepository}=require('../dist/chat/chat.repository');
function fixture(t){const db=new DatabaseSync(':memory:');migrateDatabase(db);t.after(()=>db.close());
 db.exec("INSERT INTO tenders(id,title,issuing_authority,source_url) VALUES ('t','Tender','PITB','url'); INSERT INTO tender_documents(id,tender_id,title,document_type,resource_url) VALUES ('d','t','PDF','bidding_document','url'); INSERT INTO document_pages VALUES ('p','d',47,'Comparable projects','text')");
 return{db,repo:new ChatRepository({connection:db})};}
test('general conversations retain ordered turns and answer-specific page citations',t=>{
 const{db,repo}=fixture(t);const c=repo.create();const cite={number:1,pageId:'p',pageNumber:47,documentId:'d',title:'Tender',referenceNumber:null,text:'Comparable projects'};
 const messageId=repo.saveTurn(c.conversationId,'Experience?','Comparable projects [1]',[cite]);
 repo.saveTurn(c.conversationId,'And the amount?','Not found in this passage.',[]);
 const history=repo.history(c.conversationId);assert.equal(history.length,4);assert.deepEqual(history.map(m=>m.sequenceNumber),[1,2,3,4]);
 assert.equal(history[1].messageId,messageId);assert.equal(history[1].citations[0].pageNumber,47);
 assert.equal(db.prepare("SELECT count(*) AS n FROM pragma_table_info('conversations') WHERE name LIKE '%document%' OR name='tender_id'").get().n,0);
 assert.throws(()=>repo.history('missing'),/Conversation not found/);
});
test('a failed citation rolls back both messages and source records stay protected',t=>{
 const{db,repo}=fixture(t);const c=repo.create();assert.throws(()=>repo.saveTurn(c.conversationId,'Question','Answer',[{number:1,pageId:'missing',text:'Quote'}]),/FOREIGN KEY/);
 assert.equal(repo.history(c.conversationId).length,0);
 const id=repo.saveTurn(c.conversationId,'Question','Answer [1]',[{number:1,pageId:'p',text:'Quote'}]);
 assert.throws(()=>db.exec("DELETE FROM document_pages WHERE id='p'"),/FOREIGN KEY/);
 assert.throws(()=>db.prepare("UPDATE messages SET role='user' WHERE id=?").run(id),/assistant/);
 db.prepare('DELETE FROM conversations WHERE id=?').run(c.conversationId);assert.equal(db.prepare('SELECT count(*) AS n FROM citations').get().n,0);
});
