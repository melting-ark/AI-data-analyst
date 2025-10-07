import { Request, Response } from 'express';
import { assistantService } from '../services/AssistantService';
import fs from 'fs/promises';

export class AnalysisController {
  constructor() {}

  /**
   * Create new session with auto-fetched campaign reports
   */
  async createSession(req: Request, res: Response) {
    try {
      const { fileName } = req.body;
      
      console.log(`\n🎯 [CONTROLLER] Creating session...`);
      const session = await assistantService.createSession(fileName || undefined);
      
      res.json({ success: true, session });
    } catch (error: any) {
      console.error(`❌ [CONTROLLER ERROR]`, error.message);
      res.status(500).json({ 
        success: false, 
        error: error.message,
        hint: 'Failed to create session. Please check your RCS credentials and try again.'
      });
    }
  }

  /**
   * Refresh campaign reports for existing session
   */
  async refreshCampaignReports(req: Request, res: Response) {
    try {
      const { sessionId } = req.params;
      
      console.log(`\n🔄 [CONTROLLER] Refreshing reports for session: ${sessionId}`);
      await assistantService.refreshCampaignReports(sessionId);
      
      res.json({ 
        success: true, 
        message: 'Campaign reports refreshed successfully' 
      });
    } catch (error: any) {
      console.error(`❌ [CONTROLLER ERROR]`, error.message);
      res.status(500).json({ 
        success: false, 
        error: error.message 
      });
    }
  }

  /**
   * Upload additional file (optional, for custom analysis)
   */
  async uploadFile(req: Request, res: Response) {
    try {
      const { sessionId } = req.body;
      const file = req.file;

      if (!file) {
        return res.status(400).json({ success: false, error: 'No file provided' });
      }

      console.log(`\n📤 [CONTROLLER] Uploading file for session: ${sessionId}`);
      const fileId = await assistantService.uploadFile(sessionId, file.path, file.originalname);

      // Clean up local file
      await fs.unlink(file.path);

      res.json({ success: true, fileId });
    } catch (error: any) {
      console.error(`❌ [CONTROLLER ERROR]`, error.message);
      res.status(500).json({ success: false, error: error.message });
    }
  }

  /**
   * Stream analysis response via SSE
   */
  async stream(req: Request, res: Response) {
    let heartbeatInterval: NodeJS.Timeout | null = null;

    try {
      const sessionId = String(req.query.sessionId || '');
      const query = String(req.query.query || req.query.q || '');
      
      if (!sessionId || !query) {
        res.status(400).end('Missing sessionId or query');
        return;
      }

      // SSE headers with extended timeout support
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      
      // Increase timeout for long-running operations (5 minutes)
      res.setTimeout(5 * 60 * 1000);
      
      // Flush headers immediately
      if (res.flushHeaders) {
        res.flushHeaders();
      }

      let isClosed = false;
      let lastActivityTime = Date.now();

      const send = (event: string, data: any) => {
        if (isClosed) return;
        try {
          const written = res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
          console.log(`📤 [SSE SEND] Event: ${event}, Written: ${written}`);
          
          // Update last activity time
          lastActivityTime = Date.now();
          
          // Force flush if available
          if ((res as any).flush) {
            (res as any).flush();
          }
        } catch (err: any) {
          console.error(`❌ [SSE ERROR] Failed to send event ${event}:`, err.message);
          isClosed = true;
        }
      };

      // Send keepalive heartbeat every 15 seconds to prevent timeout
      heartbeatInterval = setInterval(() => {
        if (isClosed) {
          if (heartbeatInterval) {
            clearInterval(heartbeatInterval);
          }
          return;
        }
        
        // Only send heartbeat if no activity in last 10 seconds
        const timeSinceLastActivity = Date.now() - lastActivityTime;
        if (timeSinceLastActivity > 10000) {
          try {
            res.write(':heartbeat\n\n'); // SSE comment (keeps connection alive)
            console.log('💓 [HEARTBEAT] Sent keepalive');
            if ((res as any).flush) {
              (res as any).flush();
            }
          } catch (err) {
            console.error('❌ [HEARTBEAT ERROR]', err);
            if (heartbeatInterval) {
              clearInterval(heartbeatInterval);
            }
            isClosed = true;
          }
        }
      }, 15000); // Every 15 seconds

      // Close on client disconnect
      req.on('close', () => {
        console.log('🔌 [CLIENT DISCONNECT] Client closed connection');
        if (heartbeatInterval) {
          clearInterval(heartbeatInterval);
        }
        isClosed = true;
        try { res.end(); } catch {}
      });
      
      // Cleanup on response finish
      res.on('finish', () => {
        if (heartbeatInterval) {
          clearInterval(heartbeatInterval);
        }
      });

      await assistantService.streamAnalysisSSE(
        sessionId,
        query,
        (event, payload) => {
          if (event === 'done') {
            if (heartbeatInterval) {
              clearInterval(heartbeatInterval);
            }
            send('done', {});
            // Small delay to ensure client receives the last frame
            setTimeout(() => {
              if (!isClosed) {
                try { res.end(); } catch {}
              }
            }, 50);
            return;
          }
          send(event, payload);
        }
      );

    } catch (error: any) {
      console.error(`❌ [STREAM CONTROLLER ERROR]`, error);
      if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
      }
      
      try {
        res.write(`event: error\ndata: ${JSON.stringify({ message: error?.message || 'Unknown error' })}\n\n`);
      } catch {}
      try { res.end(); } catch {}
    }
  }

  async getSessions(req: Request, res: Response) {
    try {
      const sessions = await assistantService.getAllSessions();
      res.json({ success: true, sessions });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }

  async getSession(req: Request, res: Response) {
    try {
      const { sessionId } = req.params;
      const messages = await assistantService.getSessionMessages(sessionId);
      res.json({ success: true, messages });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }

  async deleteSession(req: Request, res: Response) {
    try {
      const { sessionId } = req.params;
      await assistantService.deleteSession(sessionId);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }

  async getImage(req: Request, res: Response) {
    try {
      const { fileId } = req.params;
      const { openai } = await import('../config/openai.config');
      const file = await openai.files.content(fileId);
      const buffer = Buffer.from(await file.arrayBuffer());
      res.setHeader('Content-Type', 'image/png');
      res.send(buffer);
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }

  async renameSession(req: Request, res: Response) {
    try {
      const { sessionId } = req.params;
      const { title } = req.body as { title?: string };
      if (!title || !title.trim()) {
        return res.status(400).json({ success: false, error: 'Title is required' });
      }
      await assistantService.updateSessionTitle(sessionId, title.trim());
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }

  async getFile(req: Request, res: Response) {
    try {
      const { fileId } = req.params;
      const { openai } = await import('../config/openai.config');
      const file = await openai.files.content(fileId);
      const meta = await openai.files.retrieve(fileId);
      const filename = (meta as any)?.filename || 'download';
      const buffer = Buffer.from(await file.arrayBuffer());

      // Set proper content type based on file extension
      let contentType = 'application/octet-stream';
      if (filename.toLowerCase().endsWith('.csv')) {
        contentType = 'text/csv';
      } else if (filename.toLowerCase().endsWith('.json')) {
        contentType = 'application/json';
      } else if (filename.toLowerCase().endsWith('.txt')) {
        contentType = 'text/plain';
      } else if (filename.toLowerCase().endsWith('.xlsx') || filename.toLowerCase().endsWith('.xls')) {
        contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      }

      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Length', buffer.length);
      res.send(buffer);
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }

  /**
   * DEBUG: Get session details including assistant info
   */
  async debugSession(req: Request, res: Response) {
    try {
      const { sessionId } = req.params;
      const { openai } = await import('../config/openai.config');
      const session = await assistantService['db'].getSession(sessionId);
      
      if (!session) {
        return res.status(404).json({ success: false, error: 'Session not found' });
      }

      // Get assistant details
      const assistant = await openai.beta.assistants.retrieve(session.assistantId);
      
      // Get thread messages
      const messages = await openai.beta.threads.messages.list(session.threadId);
      
      // Get file info if exists
      let fileInfo = null;
      if (session.fileId) {
        try {
          fileInfo = await openai.files.retrieve(session.fileId);
        } catch (e) {
          fileInfo = { error: 'Could not retrieve file' };
        }
      }

      res.json({
        success: true,
        debug: {
          session: {
            id: session.id,
            title: session.title,
            fileId: session.fileId,
            fileName: session.fileName,
            token: session.token ? 'Present' : 'Missing',
            tokenAge: session.tokenCreatedAt ? `${((Date.now() - session.tokenCreatedAt.getTime()) / (1000 * 60 * 60)).toFixed(2)} hours` : 'Unknown',
          },
          assistant: {
            id: assistant.id,
            model: assistant.model,
            name: assistant.name,
            tools: assistant.tools,
            instructions: assistant.instructions?.substring(0, 200) + '...',
          },
          thread: {
            id: session.threadId,
            messageCount: messages.data.length,
            messages: messages.data.slice(0, 3).map(m => ({
              role: m.role,
              content: m.content[0]?.type === 'text' ? (m.content[0] as any).text.value.substring(0, 100) + '...' : 'Non-text content',
            })),
          },
          file: fileInfo,
        }
      });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
}