import Database from 'better-sqlite3';
import { Session } from '../types';

class SessionDatabase {
  private db: Database.Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.init();
  }

  private init() {
    const createTable = `
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        assistant_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        file_id TEXT,
        file_name TEXT,
        rcs_file_id TEXT,
        wa_file_id TEXT,
        token TEXT NOT NULL,
        token_created_at DATETIME NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `;
    this.db.exec(createTable);

    // Add columns if they don't exist (for existing databases)
    this.addColumnIfNotExists('token', 'TEXT');
    this.addColumnIfNotExists('token_created_at', 'DATETIME');
    this.addColumnIfNotExists('rcs_file_id', 'TEXT');
    this.addColumnIfNotExists('wa_file_id', 'TEXT');
  }

  private addColumnIfNotExists(columnName: string, columnType: string) {
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN ${columnName} ${columnType}`);
      console.log(`✅ [DB MIGRATION] Added column: ${columnName}`);
    } catch (e: any) {
      // Column already exists - this is fine
      if (!e.message.includes('duplicate column name')) {
        console.warn(`⚠️ [DB MIGRATION] Warning for ${columnName}:`, e.message);
      }
    }
  }

  createSession(session: Omit<Session, 'createdAt' | 'updatedAt'>): Session {
    const stmt = this.db.prepare(`
      INSERT INTO sessions (
        id, title, assistant_id, thread_id, 
        file_id, file_name, 
        rcs_file_id, wa_file_id,
        token, token_created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    stmt.run(
      session.id,
      session.title,
      session.assistantId,
      session.threadId,
      session.fileId,
      session.fileName,
      session.rcsFileId,
      session.waFileId,
      session.token,
      session.tokenCreatedAt.toISOString()
    );

    return this.getSession(session.id)!;
  }

  getSession(id: string): Session | null {
    const stmt = this.db.prepare(`
      SELECT * FROM sessions WHERE id = ?
    `);
    
    const row = stmt.get(id) as any;
    if (!row) return null;

    return {
      id: row.id,
      title: row.title,
      assistantId: row.assistant_id,
      threadId: row.thread_id,
      fileId: row.file_id,
      fileName: row.file_name,
      rcsFileId: row.rcs_file_id,
      waFileId: row.wa_file_id,
      token: row.token,
      tokenCreatedAt: new Date(row.token_created_at),
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at)
    };
  }

  getAllSessions(): Session[] {
    const stmt = this.db.prepare(`
      SELECT * FROM sessions ORDER BY updated_at DESC
    `);
    
    const rows = stmt.all() as any[];
    return rows.map(row => ({
      id: row.id,
      title: row.title,
      assistantId: row.assistant_id,
      threadId: row.thread_id,
      fileId: row.file_id,
      fileName: row.file_name,
      rcsFileId: row.rcs_file_id,
      waFileId: row.wa_file_id,
      token: row.token,
      tokenCreatedAt: new Date(row.token_created_at),
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at)
    }));
  }

  updateSessionTitle(id: string, title: string): void {
    const stmt = this.db.prepare(`
      UPDATE sessions SET title = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    stmt.run(title, id);
  }

  updateSessionTime(id: string): void {
    const stmt = this.db.prepare(`
      UPDATE sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `);
    stmt.run(id);
  }

  updateSessionFile(id: string, fileId: string, fileName: string | null): void {
    const stmt = this.db.prepare(`
      UPDATE sessions SET file_id = ?, file_name = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    stmt.run(fileId, fileName, id);
  }

  // NEW: Update both RCS and WhatsApp file IDs
  updateSessionFiles(id: string, rcsFileId: string | null, waFileId: string | null): void {
    const stmt = this.db.prepare(`
      UPDATE sessions 
      SET rcs_file_id = ?, wa_file_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    stmt.run(rcsFileId, waFileId, id);
  }

  updateSessionToken(id: string, token: string, tokenCreatedAt: Date): void {
    const stmt = this.db.prepare(`
      UPDATE sessions SET token = ?, token_created_at = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    stmt.run(token, tokenCreatedAt.toISOString(), id);
  }

  deleteSession(id: string): void {
    const stmt = this.db.prepare(`
      DELETE FROM sessions WHERE id = ?
    `);
    stmt.run(id);
  }

  close() {
    this.db.close();
  }
}

export default SessionDatabase;