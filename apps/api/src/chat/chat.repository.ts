import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database.service';

export interface ChatCitation {
  number: number; pageId: string; pageNumber: number; documentId: string;
  title: string; referenceNumber: string | null; text: string;
}
export interface ChatMessage {
  messageId: string; sequenceNumber: number; role: 'user' | 'assistant'; content: string; createdAt: string;
  citations: ChatCitation[];
}

@Injectable()
export class ChatRepository {
  constructor(private readonly database: DatabaseService) {}

  create() {
    const id = randomUUID();
    this.database.connection.prepare('INSERT INTO conversations(id) VALUES (?)').run(id);
    return this.conversation(id);
  }

  conversation(id: string) {
    const result = this.database.connection.prepare('SELECT id AS conversationId,created_at AS createdAt,updated_at AS updatedAt FROM conversations WHERE id=?')
      .get(id) as { conversationId: string; createdAt: string; updatedAt: string } | undefined;
    if (!result) throw new NotFoundException('Conversation not found');
    return result;
  }

  history(id: string): ChatMessage[] {
    this.conversation(id);
    const db = this.database.connection;
    const messages = db.prepare(`SELECT id AS messageId,sequence_number AS sequenceNumber,role,content,created_at AS createdAt
      FROM messages WHERE conversation_id=? ORDER BY sequence_number`).all(id) as unknown as Omit<ChatMessage, 'citations'>[];
    return messages.map((message) => ({ ...message, citations: db.prepare(`SELECT c.citation_number AS number,
      pg.id AS pageId,pg.page_number AS pageNumber,d.id AS documentId,t.title,t.reference_number AS referenceNumber,
      c.supporting_excerpt AS text FROM citations c JOIN document_pages pg ON pg.id=c.document_page_id
      JOIN tender_documents d ON d.id=pg.tender_document_id JOIN tenders t ON t.id=d.tender_id
      WHERE c.message_id=? ORDER BY c.citation_number`).all(message.messageId) as unknown as ChatCitation[] }));
  }

  saveTurn(id: string, question: string, answer: string, citations: ChatCitation[]) {
    const db = this.database.connection;
    db.exec('BEGIN IMMEDIATE');
    try {
      this.conversation(id);
      const sequence = (db.prepare('SELECT COALESCE(MAX(sequence_number),0) AS n FROM messages WHERE conversation_id=?').get(id) as { n: number }).n;
      const messageId = randomUUID();
      const insert = db.prepare('INSERT INTO messages(id,conversation_id,sequence_number,role,content) VALUES (?,?,?,?,?)');
      insert.run(randomUUID(), id, sequence + 1, 'user', question);
      insert.run(messageId, id, sequence + 2, 'assistant', answer);
      for (const citation of citations) {
        db.prepare('INSERT INTO citations(id,message_id,document_page_id,citation_number,supporting_excerpt) VALUES (?,?,?,?,?)')
          .run(randomUUID(), messageId, citation.pageId, citation.number, citation.text);
      }
      db.prepare("UPDATE conversations SET updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(id);
      db.exec('COMMIT');
      return messageId;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
}
