import { openai, ASSISTANT_CONFIG } from '../config/openai.config';
import SessionDatabase from '../db/database';
import { Session, DataSourceStatus, FetchResult } from '../types';
import { v4 as uuidv4 } from 'uuid';
import path from 'path';
import fs from 'fs/promises';
import fsSync from 'fs';
import { getrcsCampaignReports } from '../ai_tools/get_rcs_campaign_reports';
import { getwaCampaignReports } from '../ai_tools/get_wa_campaign_reports';

export class AssistantService {
  private db: SessionDatabase;

  constructor() {
    // Ensure data directory exists
    const dbDir = path.dirname(process.env.DB_PATH || './data/sessions.db');
    if (!fsSync.existsSync(dbDir)) {
      fsSync.mkdirSync(dbDir, { recursive: true });
    }
    
    // Ensure temp directory exists
    const tempDir = './temp';
    if (!fsSync.existsSync(tempDir)) {
      fsSync.mkdirSync(tempDir, { recursive: true });
    }
    
    this.db = new SessionDatabase(process.env.DB_PATH || './data/sessions.db');
  }

  /**
   * Generate authentication token from RCS API
   */
  private async generateToken(): Promise<string> {
    console.log(`\n🔐 [TOKEN] Generating authentication token...`);
    
    if (!process.env.UNAME || !process.env.PASSWORD) {
      throw new Error('UNAME and PASSWORD must be set in environment variables');
    }

    try {
      const response = await fetch('https://hub.telinfy.com/rcswebapi/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ 
          name: process.env.UNAME, 
          psw: process.env.PASSWORD 
        }),
      });

      if (!response.ok) {
        throw new Error(`Token generation failed: ${response.statusText}`);
      }

      const data = await response.json().catch(() => null) as any;
      console.log(`✅ [TOKEN] Generated successfully`);
      return data.token;
      
    } catch (error: any) {
      console.error(`❌ [TOKEN ERROR]`, error.message);
      throw new Error(`Failed to generate authentication token: ${error.message}`);
    }
  }

  /**
   * Check if token is expired (2-4 hours validity)
   * Using 2 hours as conservative threshold
   */
  private isTokenExpired(tokenCreatedAt: Date): boolean {
    const now = new Date();
    const diffHours = (now.getTime() - tokenCreatedAt.getTime()) / (1000 * 60 * 60);
    const isExpired = diffHours >= 2;
    
    console.log(`🕐 [TOKEN] Age: ${diffHours.toFixed(2)} hours, Expired: ${isExpired}`);
    return isExpired;
  }

  /**
   * Refresh token if expired
   */
  private async refreshTokenIfNeeded(session: Session): Promise<string> {
    if (this.isTokenExpired(session.tokenCreatedAt)) {
      console.log(`🔄 [TOKEN] Token expired, refreshing...`);
      const newToken = await this.generateToken();
      this.db.updateSessionToken(session.id, newToken, new Date());
      return newToken;
    }
    
    console.log(`✅ [TOKEN] Token still valid`);
    return session.token;
  }

  /**
   * Generate dynamic assistant instructions based on data availability
   */
  private generateAssistantInstructions(dataStatus: DataSourceStatus): string {
    const dataAvailability = `

**📊 CURRENT DATA AVAILABILITY:**
${dataStatus.rcs.available ? '✅ RCS campaign data IS available for analysis.' : '❌ RCS campaign data is NOT available.'}
${dataStatus.whatsapp.available ? '✅ WhatsApp campaign data IS available for analysis.' : '❌ WhatsApp campaign data is NOT available.'}

${!dataStatus.rcs.available && dataStatus.rcs.error ? `⚠️ RCS Error: ${dataStatus.rcs.error}` : ''}
${!dataStatus.whatsapp.available && dataStatus.whatsapp.error ? `⚠️ WhatsApp Error: ${dataStatus.whatsapp.error}` : ''}

**IMPORTANT:** When a user asks about data that is NOT available, politely inform them:
- "The [RCS/WhatsApp] campaign data is currently not available. This might be due to API connectivity issues or missing credentials."
- Suggest: "You can try refreshing the data using the refresh button, or contact support to verify your API access."
- DO NOT attempt to analyze or generate fake data for unavailable sources.
`;
    console.log(`📋 [ASSISTANT INSTRUCTIONS] ${dataAvailability}`);

    return ASSISTANT_CONFIG.instructions + dataAvailability;
  }

  /**
   * Convert JSON campaign data to CSV format
   * Keeps ALL original columns exactly as they are - no modifications
   */
  private async convertJsonToCsv(jsonString: string): Promise<string> {
    try {
      const data = JSON.parse(jsonString);
      const campaigns = data.message || data.campaigns || [];
      
      if (!Array.isArray(campaigns) || campaigns.length === 0) {
        throw new Error('No campaign data found in response');
      }

      // Get all unique column names from all campaigns
      const columnSet = new Set<string>();
      campaigns.forEach((campaign: any) => {
        Object.keys(campaign).forEach(key => columnSet.add(key));
      });
      
      const columns = Array.from(columnSet);

      // Create CSV header
      const header = columns.join(',');

      // Create CSV rows - keep data exactly as is
      const rows = campaigns.map((campaign: any) => {
        return columns.map(col => {
          const value = campaign[col];
          
          // Handle null/undefined
          if (value === null || value === undefined) {
            return '';
          }
          
          // Convert to string and escape quotes if needed
          const stringValue = String(value);
          
          // If value contains comma, quote, or newline, wrap in quotes and escape existing quotes
          if (stringValue.includes(',') || stringValue.includes('"') || stringValue.includes('\n')) {
            return `"${stringValue.replace(/"/g, '""')}"`;
          }
          
          return stringValue;
        }).join(',');
      });

      // Combine header and rows
      const csv = [header, ...rows].join('\n');
      
      console.log(`✅ [CSV CONVERSION] Converted ${campaigns.length} campaigns with ${columns.length} columns`);
      console.log(`📋 [CSV COLUMNS] ${columns.join(', ')}`);
      
      return csv;
      
    } catch (error: any) {
      console.error(`❌ [CSV CONVERSION ERROR]`, error.message);
      throw new Error(`Failed to convert JSON to CSV: ${error.message}`);
    }
  }

  /**
   * Fetch both RCS and WhatsApp campaign reports
   * Creates TWO SEPARATE CSV files - one for RCS, one for WhatsApp
   * Returns file IDs and availability status
   */
  private async fetchAllCampaignReports(sessionId: string, token: string): Promise<FetchResult> {
    console.log(`\n📥 [FETCH ALL] Fetching RCS and WhatsApp campaign reports...`);
    
    const dataStatus: DataSourceStatus = {
      rcs: { available: false },
      whatsapp: { available: false }
    };

    let rcsFileId: string | null = null;
    let waFileId: string | null = null;
    let tempFiles: string[] = [];

    // ========================================
    // 📊 RCS FILE - SEPARATE CSV
    // ========================================
    try {
      console.log(`\n📊 [RCS] Fetching RCS campaign reports...`);
      const rcsJson = await getrcsCampaignReports(token);
      
      // Convert to CSV (keeping original structure)
      const rcsCsv = await this.convertJsonToCsv(rcsJson);
      
      const rcsFileName = `rcs_campaigns_${sessionId}.csv`;
      const rcsFilePath = path.join('./temp', rcsFileName);
      
      await fs.writeFile(rcsFilePath, rcsCsv, 'utf-8');
      tempFiles.push(rcsFilePath);
      console.log(`✅ [RCS] Saved separate RCS CSV to ${rcsFilePath}`);
      
      // Upload to OpenAI
      rcsFileId = await this.uploadFileToOpenAI(rcsFilePath, rcsFileName);
      dataStatus.rcs.available = true;
      dataStatus.rcs.fileId = rcsFileId;
      console.log(`✅ [RCS] Uploaded to OpenAI: ${rcsFileId}`);
      
    } catch (error: any) {
      console.error(`❌ [RCS ERROR]`, error.message);
      dataStatus.rcs.available = false;
      dataStatus.rcs.error = error.message;
    }

    // ========================================
    // 📊 WHATSAPP FILE - SEPARATE CSV
    // ========================================
    try {
      console.log(`\n📊 [WHATSAPP] Fetching WhatsApp campaign reports...`);
      const waJson = await getwaCampaignReports(token);
      
      // Convert to CSV (keeping original structure)
      const waCsv = await this.convertJsonToCsv(waJson);
      
      const waFileName = `whatsapp_campaigns_${sessionId}.csv`;
      const waFilePath = path.join('./temp', waFileName);
      
      await fs.writeFile(waFilePath, waCsv, 'utf-8');
      tempFiles.push(waFilePath);
      console.log(`✅ [WHATSAPP] Saved separate WhatsApp CSV to ${waFilePath}`);
      
      // Upload to OpenAI
      waFileId = await this.uploadFileToOpenAI(waFilePath, waFileName);
      dataStatus.whatsapp.available = true;
      dataStatus.whatsapp.fileId = waFileId;
      console.log(`✅ [WHATSAPP] Uploaded to OpenAI: ${waFileId}`);
      
    } catch (error: any) {
      console.error(`❌ [WHATSAPP ERROR]`, error.message);
      dataStatus.whatsapp.available = false;
      dataStatus.whatsapp.error = error.message;
    }

    // Cleanup temp files
    for (const filePath of tempFiles) {
      await this.deleteTempFile(filePath);
    }

    // Check if at least one source is available
    if (!dataStatus.rcs.available && !dataStatus.whatsapp.available) {
      throw new Error('Failed to fetch both RCS and WhatsApp campaign reports. Please check your credentials and API connectivity.');
    }

    console.log(`\n✅ [FETCH ALL] Complete - RCS: ${dataStatus.rcs.available}, WhatsApp: ${dataStatus.whatsapp.available}`);
    
    return {
      rcsFileId,
      waFileId,
      dataStatus
    };
  }

  /**
   * Upload file to OpenAI and attach to assistant
   */
  private async uploadFileToOpenAI(filePath: string, fileName: string): Promise<string> {
    console.log(`\n📤 [UPLOAD] Uploading ${fileName} to OpenAI...`);
    
    const fileStream = fsSync.createReadStream(filePath);
    const file = await openai.files.create({
      file: fileStream,
      purpose: 'assistants',
    });
    
    console.log(`✅ [UPLOAD] File uploaded with ID: ${file.id}`);
    return file.id;
  }

  /**
   * Delete temporary local file
   */
  private async deleteTempFile(filePath: string): Promise<void> {
    try {
      await fs.unlink(filePath);
      console.log(`🗑️ [CLEANUP] Deleted temp file: ${filePath}`);
    } catch (error) {
      console.warn(`⚠️ [CLEANUP] Could not delete temp file: ${filePath}`);
    }
  }

  /**
   * Delete OpenAI file
   */
  private async deleteOpenAIFile(fileId: string): Promise<void> {
    try {
      await openai.files.del(fileId);
      console.log(`🗑️ [CLEANUP] Deleted OpenAI file: ${fileId}`);
    } catch (error) {
      console.warn(`⚠️ [CLEANUP] Could not delete OpenAI file: ${fileId}`);
    }
  }

  /**
   * Create a new analysis session with auto-fetched campaign reports
   */
  async createSession(fileName?: string): Promise<Session> {
    console.log(`\n🚀 [SESSION] Creating new session...`);
    
    const sessionId = uuidv4();
    let token: string;

    try {
      // Step 1: Generate authentication token
      token = await this.generateToken();

      // Step 2: Fetch all campaign reports (RCS + WhatsApp)
      const fetchResult = await this.fetchAllCampaignReports(sessionId, token);

      // Step 3: Create OpenAI assistant with dynamic instructions
      console.log(`\n🤖 [ASSISTANT] Creating assistant...`);
      const assistantInstructions = this.generateAssistantInstructions(fetchResult.dataStatus);
      
      const assistant = await openai.beta.assistants.create({
        ...ASSISTANT_CONFIG,
        instructions: assistantInstructions
      });
      console.log(`✅ [ASSISTANT] Created: ${assistant.id}`);
      
      // Step 4: Create thread
      console.log(`\n💬 [THREAD] Creating thread...`);
      const thread = await openai.beta.threads.create();
      console.log(`✅ [THREAD] Created: ${thread.id}`);

      // Step 5: Create session record
      const session: Omit<Session, 'createdAt' | 'updatedAt'> = {
        id: sessionId,
        title: fileName || 'New Campaign Analysis',
        assistantId: assistant.id,
        threadId: thread.id,
        fileId: null, // Legacy field
        fileName: null, // Legacy field
        rcsFileId: fetchResult.rcsFileId,
        waFileId: fetchResult.waFileId,
        token: token,
        tokenCreatedAt: new Date(),
      };

      const createdSession = this.db.createSession(session);
      
      console.log(`✅ [SESSION] Created successfully: ${sessionId}`);
      console.log(`   📊 RCS Data: ${fetchResult.dataStatus.rcs.available ? '✅' : '❌'}`);
      console.log(`   📊 WhatsApp Data: ${fetchResult.dataStatus.whatsapp.available ? '✅' : '❌'}`);
      
      return createdSession;

    } catch (error: any) {
      console.error(`❌ [SESSION ERROR] ${error.message}`);
      throw error;
    }
  }

  /**
   * Refresh campaign reports for an existing session
   * Deletes old files and uploads new ones
   */
  async refreshCampaignReports(sessionId: string): Promise<void> {
    console.log(`\n🔄 [REFRESH] Refreshing campaign reports for session: ${sessionId}`);
    
    const session = this.db.getSession(sessionId);
    if (!session) {
      throw new Error('Session not found');
    }

    try {
      // Step 1: Refresh token if needed
      const token = await this.refreshTokenIfNeeded(session);

      // Step 2: Delete old files from OpenAI
      if (session.rcsFileId) {
        console.log(`🗑️ [REFRESH] Deleting old RCS file: ${session.rcsFileId}`);
        await this.deleteOpenAIFile(session.rcsFileId);
      }
      if (session.waFileId) {
        console.log(`🗑️ [REFRESH] Deleting old WhatsApp file: ${session.waFileId}`);
        await this.deleteOpenAIFile(session.waFileId);
      }

      // Step 3: Fetch new campaign reports
      const fetchResult = await this.fetchAllCampaignReports(sessionId, token);

      // Step 4: Update session with new file IDs
      this.db.updateSessionFiles(sessionId, fetchResult.rcsFileId, fetchResult.waFileId);

      // Step 5: Update assistant instructions with new data availability
      const assistantInstructions = this.generateAssistantInstructions(fetchResult.dataStatus);
      await openai.beta.assistants.update(session.assistantId, {
        instructions: assistantInstructions
      });

      console.log(`✅ [REFRESH] Campaign reports refreshed successfully`);
      console.log(`   📊 RCS Data: ${fetchResult.dataStatus.rcs.available ? '✅' : '❌'}`);
      console.log(`   📊 WhatsApp Data: ${fetchResult.dataStatus.whatsapp.available ? '✅' : '❌'}`);

    } catch (error: any) {
      console.error(`❌ [REFRESH ERROR]`, error.message);
      throw new Error(`Failed to refresh campaign reports: ${error.message}`);
    }
  }

  /**
   * Upload additional file (e.g., user's custom CSV)
   */
  async uploadFile(sessionId: string, filePath: string, originalName?: string): Promise<string> {
    const session = this.db.getSession(sessionId);
    if (!session) {
      throw new Error('Session not found');
    }

    // Note: This uploads as legacy fileId (for custom user uploads)
    // RCS/WhatsApp files use rcsFileId and waFileId
    if (session.fileId) {
      await this.deleteOpenAIFile(session.fileId);
    }

    const fileId = await this.uploadFileToOpenAI(filePath, originalName || 'uploaded_file');
    this.db.updateSessionFile(sessionId, fileId, originalName ?? null);

    return fileId;
  }

  /**
   * Stream analysis with SSE
   */
  async streamAnalysisSSE(
    sessionId: string,
    query: string,
    onEvent: (event: string, payload: any) => void
  ): Promise<void> {
    console.log(`\n🚀 [STREAM START] Session: ${sessionId}`);
    console.log(`💬 [USER QUERY] "${query}"`);
    
    const session = this.db.getSession(sessionId);
    if (!session) {
      console.error(`❌ [ERROR] Session not found: ${sessionId}`);
      throw new Error('Session not found');
    }

    console.log(`✅ [SESSION] Found - Thread: ${session.threadId}, Assistant: ${session.assistantId}`);
    console.log(`📁 [SESSION FILES] RCS: ${session.rcsFileId || 'None'}, WhatsApp: ${session.waFileId || 'None'}, Legacy: ${session.fileId || 'None'}`);

    try {
      // Refresh token if expired
      await this.refreshTokenIfNeeded(session);

      // Update session timestamp
      this.db.updateSessionTime(sessionId);

      // IMPORTANT: Verify assistant configuration
      const assistant = await openai.beta.assistants.retrieve(session.assistantId);
      console.log(`🤖 [ASSISTANT CHECK] Model: ${assistant.model}`);
      console.log(`🔧 [ASSISTANT TOOLS]`, JSON.stringify(assistant.tools, null, 2));
      
      if (!assistant.tools || assistant.tools.length === 0) {
        console.error(`❌ [ERROR] Assistant has no tools enabled!`);
        throw new Error('Assistant does not have code_interpreter tool enabled');
      }

      // Create message with file attachments (both RCS and WhatsApp if available)
      const messageData: any = {
        role: 'user' as const,
        content: query,
      };

      const attachments: any[] = [];
      
      if (session.rcsFileId) {
        console.log(`📎 [ATTACH] Adding RCS file: ${session.rcsFileId}`);
        attachments.push({
          file_id: session.rcsFileId,
          tools: [{ type: 'code_interpreter' }]
        });
      } else {
        console.log(`⚠️ [ATTACH] No RCS file ID found in session`);
      }
      
      if (session.waFileId) {
        console.log(`📎 [ATTACH] Adding WhatsApp file: ${session.waFileId}`);
        attachments.push({
          file_id: session.waFileId,
          tools: [{ type: 'code_interpreter' }]
        });
      } else {
        console.log(`⚠️ [ATTACH] No WhatsApp file ID found in session`);
      }

      if (attachments.length > 0) {
        messageData.attachments = attachments;
        console.log(`✅ [ATTACH] Total files attached: ${attachments.length}`);
      } else {
        console.log(`ℹ️ [ATTACH] No files attached to this session`);
      }

      console.log(`📤 [MESSAGE] Creating user message in thread...`);
      console.log(`📋 [MESSAGE DATA]`, JSON.stringify(messageData, null, 2));
      
      const createdMessage = await openai.beta.threads.messages.create(
        session.threadId,
        messageData
      );
      console.log(`✅ [MESSAGE] User message created: ${createdMessage.id}`);

      // Buffered block emitters
      type BufferedHandler = {
        id: string;
        type: 'assistant_text' | 'code_block';
        buffer: string;
        timer: NodeJS.Timeout | null;
      };

      function createBufferedEmitter(
        id: string,
        type: 'assistant_text' | 'code_block',
        flushIntervalMs = 50
      ): BufferedHandler {
        const handler: BufferedHandler = { id, type, buffer: '', timer: null };
        handler.timer = setInterval(() => {
          if (handler.buffer.length > 0) {
            onEvent(type + '_delta', { id, content: handler.buffer });
            handler.buffer = '';
          }
        }, flushIntervalMs);
        return handler;
      }

      function flushAndStop(handler: BufferedHandler) {
        if (handler.buffer.length > 0) {
          onEvent(handler.type + '_delta', { id: handler.id, content: handler.buffer });
          handler.buffer = '';
        }
        if (handler.timer) {
          clearInterval(handler.timer);
          handler.timer = null;
        }
        onEvent(handler.type + '_done', { id: handler.id });
      }

      let currentTextHandler: BufferedHandler | null = null;
      const codeHandlers = new Map<string, BufferedHandler>();

      function closeAllActiveCodeHandlers() {
        for (const [toolId, handler] of codeHandlers.entries()) {
          flushAndStop(handler);
          codeHandlers.delete(toolId);
        }
      }

      // Initial run stream
      console.log(`🏃 [RUN] Starting assistant run stream...`);
      console.log(`🔧 [RUN CONFIG] Assistant: ${session.assistantId}, Thread: ${session.threadId}`);
      
      try {
        const stream = openai.beta.threads.runs.stream(
          session.threadId,
          { assistant_id: session.assistantId }
        );

        console.log(`📡 [STREAM] Stream object created, setting up handlers...`);

        await this.handleStreamEvents(stream, onEvent, session, query, sessionId, {
          currentTextHandler,
          codeHandlers,
          closeAllActiveCodeHandlers,
          createBufferedEmitter,
          flushAndStop,
        });

        console.log(`✅ [STREAM END] Stream completed successfully`);
      } catch (streamError: any) {
        console.error(`❌ [STREAM CREATION ERROR]`, streamError);
        
        // Re-throw with more context
        if (streamError.error?.code === 'insufficient_quota') {
          throw new Error('OpenAI API quota exceeded. Please add credits to your account.');
        } else if (streamError.status === 429) {
          throw new Error('Rate limit exceeded. Please wait a moment and try again.');
        }
        
        throw streamError;
      }

    } catch (error: any) {
      console.error(`❌ [STREAM ERROR]`, error);
      
      // Detect specific OpenAI errors
      let errorMessage = error.message || 'Unknown error occurred';
      
      // Check for quota errors
      if (error.message?.includes('quota') || error.message?.includes('insufficient_quota')) {
        errorMessage = '⚠️ OpenAI API Quota Exceeded: Your OpenAI account has run out of credits. Please add credits at https://platform.openai.com/account/billing';
      }
      // Check for rate limit errors
      else if (error.message?.includes('rate_limit') || error.message?.includes('Rate limit')) {
        errorMessage = '⚠️ Rate Limit Exceeded: Too many requests. Please wait a moment and try again.';
      }
      // Check for authentication errors
      else if (error.message?.includes('authentication') || error.message?.includes('API key')) {
        errorMessage = '⚠️ Authentication Error: Please check your OPENAI_API_KEY in the .env file';
      }
      // Check for network errors
      else if (error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND') {
        errorMessage = '⚠️ Network Error: Cannot connect to OpenAI API. Please check your internet connection.';
      }
      
      console.error(`💬 [ERROR MESSAGE]`, errorMessage);
      
      onEvent('error', { 
        message: errorMessage,
        code: error.code,
        type: error.type
      });
    }
  }

  /**
   * Centralized stream event handler
   */
  private async handleStreamEvents(
    stream: any,
    onEvent: (event: string, payload: any) => void,
    session: Session,
    query: string,
    sessionId: string,
    handlers: {
      currentTextHandler: any;
      codeHandlers: Map<string, any>;
      closeAllActiveCodeHandlers: () => void;
      createBufferedEmitter: (id: string, type: 'assistant_text' | 'code_block', ms?: number) => any;
      flushAndStop: (handler: any) => void;
    }
  ): Promise<void> {
    console.log(`📡 [STREAM EVENTS] Setting up event listeners...`);
    
    let { currentTextHandler, codeHandlers, closeAllActiveCodeHandlers, createBufferedEmitter, flushAndStop } = handlers;

    // Add event counters for debugging
    let eventCount = 0;
    let textDeltaCount = 0;
    let toolCallCount = 0;

    return new Promise((resolve, reject) => {
      stream
        // Log ALL events for debugging
        .on('event', (event: any) => {
          eventCount++;
          console.log(`🎯 [EVENT ${eventCount}] Type: ${event.event}`);
          
          // Log the full event for debugging
          if (event.event.includes('error') || event.event.includes('failed')) {
            console.error(`❌ [ERROR EVENT]`, JSON.stringify(event, null, 2));
          }
        })
        
        // Track run status changes
        .on('runStepCreated', (runStep: any) => {
          console.log(`📝 [RUN STEP CREATED] ID: ${runStep.id}, Type: ${runStep.type}`);
        })
        
        .on('runStepDelta', (delta: any) => {
          console.log(`📊 [RUN STEP DELTA]`, JSON.stringify(delta, null, 2));
        })
        // Assistant text
        .on('textCreated', (text: any) => {
          console.log(`✨ [TEXT CREATED]`, text);
        })
        .on('textDelta', (textDelta: any) => {
          textDeltaCount++;
          const chunk = (textDelta && textDelta.value) || '';
          if (!chunk) {
            console.log(`⚠️ [TEXT DELTA ${textDeltaCount}] Empty chunk received`);
            return;
          }

          console.log(`📝 [TEXT DELTA ${textDeltaCount}] Received ${chunk.length} chars: "${chunk.substring(0, 50)}..."`);

          if (!currentTextHandler && codeHandlers.size > 0) {
            closeAllActiveCodeHandlers();
          }

          if (!currentTextHandler) {
            const msgId = 'msg_' + Date.now() + '_' + uuidv4();
            currentTextHandler = createBufferedEmitter(msgId, 'assistant_text');
            onEvent('assistant_text_start', { id: msgId });
            console.log(`✨ [TEXT START] Message ID: ${msgId}`);
          }
          currentTextHandler.buffer += chunk;
        })
        .on('messageDone', async (message: any) => {
          console.log(`✅ [MESSAGE DONE] Message completed`);
          
          if (currentTextHandler) {
            flushAndStop(currentTextHandler);
            currentTextHandler = null;
          }

          // Surface any downloadable files
          try {
            const contentBlocks = Array.isArray(message?.content) ? message.content : [];
            for (const block of contentBlocks) {
              if (block?.type === 'text' && Array.isArray(block?.text?.annotations)) {
                for (const ann of block.text.annotations) {
                  if (ann?.type === 'file_path' && ann?.file_path?.file_id) {
                    onEvent('tool_output', {
                      id: message.id,
                      outputType: 'file',
                      fileId: ann.file_path.file_id,
                    });
                  }
                }
              }
            }
          } catch {}

          // Update session title heuristically
          const hasDefaultTitle = session.title === 'New Campaign Analysis' || session.title.startsWith('Analysis:');
          if (hasDefaultTitle) {
            const words = query.trim().split(/\s+/).slice(0, 8).join(' ');
            const shortTitle = words + (query.trim().split(/\s+/).length > 8 ? '...' : '');
            if (shortTitle) {
              this.db.updateSessionTitle(sessionId, shortTitle);
              onEvent('title', { content: shortTitle });
            }
          }
        })

        // Code tool call lifecycle
        .on('toolCallCreated', (toolCall: any) => {
          toolCallCount++;
          console.log(`🔨 [TOOL ${toolCallCount} CREATED] Type: ${toolCall?.type}, ID: ${toolCall?.id}`);
          console.log(`🔧 [TOOL DETAILS]`, JSON.stringify(toolCall, null, 2));
          
          if (currentTextHandler) {
            flushAndStop(currentTextHandler);
            currentTextHandler = null;
          }

          if (toolCall?.type === 'code_interpreter') {
            const toolId = toolCall.id;
            const codeHandler = createBufferedEmitter(toolId, 'code_block');
            codeHandlers.set(toolId, codeHandler);
            onEvent('code_block_start', { id: toolId, language: 'python' });
            console.log(`💻 [CODE START] Tool ID: ${toolId}`);
          }
        })
        .on('toolCallDelta', (toolCallDelta: any) => {
          if (toolCallDelta?.type === 'code_interpreter') {
            const toolId = toolCallDelta.id;
            // Ensure handler exists
            if (!codeHandlers.has(toolId)) {
              const handler = createBufferedEmitter(toolId, 'code_block');
              codeHandlers.set(toolId, handler);
              onEvent('code_block_start', { id: toolId, language: 'python' });
              console.log(`💻 [CODE START LATE] Tool ID: ${toolId}`);
            }

            if (toolCallDelta.code_interpreter?.input) {
              const handler = codeHandlers.get(toolId)!;
              handler.buffer += toolCallDelta.code_interpreter.input;
            }

            if (toolCallDelta.code_interpreter?.outputs) {
              console.log(`📊 [CODE OUTPUT] Got ${toolCallDelta.code_interpreter.outputs.length} outputs`);
              toolCallDelta.code_interpreter.outputs.forEach((output: any) => {
                if (output.type === 'logs') {
                  console.log(`📄 [LOGS]`, output.logs.substring(0, 100));
                  onEvent('tool_output', {
                    id: toolId,
                    outputType: 'logs',
                    content: output.logs,
                  });
                }
                if (output.type === 'image' && output.image?.file_id) {
                  console.log(`🖼️ [IMAGE] File ID: ${output.image.file_id}`);
                  onEvent('tool_output', {
                    id: toolId,
                    outputType: 'image',
                    fileId: output.image.file_id,
                  });
                }
                if (output.type === 'file' && output.file_id) {
                  console.log(`📁 [FILE] File ID: ${output.file_id}`);
                  onEvent('tool_output', {
                    id: toolId,
                    outputType: 'file',
                    fileId: output.file_id,
                  });
                }
                if (output.type === 'file_path' && output.file_path?.file_id) {
                  console.log(`📁 [FILE PATH] File ID: ${output.file_path.file_id}`);
                  onEvent('tool_output', {
                    id: toolId,
                    outputType: 'file',
                    fileId: output.file_path.file_id,
                  });
                }
              });
            }
          }
        })
        .on('toolCallDone', (toolCall: any) => {
          console.log(`✅ [TOOL DONE] ID: ${toolCall?.id}`);
          const toolId = toolCall?.id;
          if (toolId && codeHandlers.has(toolId)) {
            const handler = codeHandlers.get(toolId)!;
            flushAndStop(handler);
            codeHandlers.delete(toolId);
          }
        })

        // Images (standalone)
        // .on('imageFileDone', (image: any) => {
        //   if (image?.file_id) {
        //     onEvent('tool_output', {
        //       id: image.id,
        //       outputType: 'image',
        //       fileId: image.file_id,
        //     });
        //   }
        // })

        // End
        .on('end', async () => {
          console.log(`🏁 [STREAM END] Stream finished`);
          console.log(`📊 [STATS] Total events: ${eventCount}, Text deltas: ${textDeltaCount}, Tool calls: ${toolCallCount}`);
          
          if (eventCount === 0) {
            console.error(`❌ [ERROR] No events received! This indicates a problem with the assistant or stream.`);
          }
          
          if (currentTextHandler) {
            flushAndStop(currentTextHandler);
            currentTextHandler = null;
          }
          if (codeHandlers.size > 0) {
            closeAllActiveCodeHandlers();
          }
          onEvent('done', { runId: session.threadId });
          resolve();
        })
        .on('error', (error: any) => {
          console.error(`❌ [STREAM ERROR]`, error);
          onEvent('error', { message: error?.message || 'Unknown error' });
          reject(error);
        });
    });
  }

  async getSessionMessages(sessionId: string): Promise<any[]> {
    const session = this.db.getSession(sessionId);
    if (!session) {
      throw new Error('Session not found');
    }

    const messages = await openai.beta.threads.messages.list(session.threadId);
    return messages.data;
  }

  async getAllSessions(): Promise<Session[]> {
    return this.db.getAllSessions();
  }

  async deleteSession(sessionId: string): Promise<void> {
    const session = this.db.getSession(sessionId);
    if (!session) {
      return;
    }

    try {
      // Delete OpenAI files (both RCS and WhatsApp)
      if (session.rcsFileId) {
        console.log(`🗑️ [DELETE] Deleting RCS file: ${session.rcsFileId}`);
        await this.deleteOpenAIFile(session.rcsFileId);
      }
      if (session.waFileId) {
        console.log(`🗑️ [DELETE] Deleting WhatsApp file: ${session.waFileId}`);
        await this.deleteOpenAIFile(session.waFileId);
      }
      if (session.fileId) {
        console.log(`🗑️ [DELETE] Deleting legacy file: ${session.fileId}`);
        await this.deleteOpenAIFile(session.fileId);
      }

      // Delete thread
      if (session.threadId) {
        console.log(`🗑️ [DELETE] Deleting thread: ${session.threadId}`);
        await openai.beta.threads.del(session.threadId);
      }

      // Delete assistant
      if (session.assistantId) {
        console.log(`🗑️ [DELETE] Deleting assistant: ${session.assistantId}`);
        await openai.beta.assistants.del(session.assistantId);
      }

    } catch (error) {
      console.error('❌ [DELETE ERROR] Error cleaning up OpenAI resources:', error);
    }

    // Delete from database
    this.db.deleteSession(sessionId);
    console.log(`✅ [DELETE] Session deleted: ${sessionId}`);
  }

  async getImageUrl(fileId: string): Promise<string> {
    const file = await openai.files.content(fileId);
    const buffer = await file.arrayBuffer();
    const base64 = Buffer.from(buffer).toString('base64');
    return `data:image/png;base64,${base64}`;
  }

  async updateSessionTitle(sessionId: string, title: string): Promise<void> {
    const session = this.db.getSession(sessionId);
    if (!session) {
      throw new Error('Session not found');
    }
    this.db.updateSessionTitle(sessionId, title);
  }
}

export const assistantService = new AssistantService();