import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import path from 'path';
import dotenv from 'dotenv';
import { createAnalysisRoutes } from './routes/analysis.routes';
import fs from 'fs';

dotenv.config();

const app = express();
const httpServer = createServer(app);

// Ensure required directories exist
if (!fs.existsSync('uploads')) {
  fs.mkdirSync('uploads');
}

// Ensure temp directory exists for campaign reports
if (!fs.existsSync('temp')) {
  fs.mkdirSync('temp');
}

// Ensure data directory exists for database
if (!fs.existsSync('data')) {
  fs.mkdirSync('data');
}

// Middleware
app.use(cors());

// Disable compression for SSE routes
app.use((req, res, next) => {
  if (req.path.includes('/stream')) {
    res.setHeader('X-Accel-Buffering', 'no'); // Disable nginx buffering
    res.setHeader('Cache-Control', 'no-cache');
  }
  next();
});

app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

// Routes
app.use('/api', createAnalysisRoutes());

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'healthy', timestamp: new Date().toISOString() });
});

// SSE test endpoint
app.get('/api/test-sse', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  
  if (res.flushHeaders) {
    res.flushHeaders();
  }
  
  let count = 0;
  const interval = setInterval(() => {
    count++;
    res.write(`event: test\ndata: ${JSON.stringify({ count, timestamp: Date.now() })}\n\n`);
    console.log(`📤 [TEST SSE] Sent event ${count}`);
    
    if (count >= 5) {
      res.write(`event: done\ndata: {}\n\n`);
      clearInterval(interval);
      res.end();
    }
  }, 1000);
  
  req.on('close', () => {
    clearInterval(interval);
    res.end();
  });
});

// Start server
const PORT = process.env.PORT || 3000;

httpServer.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
  console.log(`💚 Health check: http://localhost:${PORT}/health`);
  console.log(`📊 API endpoint: http://localhost:${PORT}/api`);
  console.log(`\n📁 Directories:`);
  console.log(`   - uploads: ${fs.existsSync('uploads') ? '✅' : '❌'}`);
  console.log(`   - temp: ${fs.existsSync('temp') ? '✅' : '❌'}`);
  console.log(`   - data: ${fs.existsSync('data') ? '✅' : '❌'}`);
  console.log(`\n🔐 Environment:`);
  console.log(`   - OPENAI_API_KEY: ${process.env.OPENAI_API_KEY ? '✅ Set' : '❌ Missing'}`);
  console.log(`   - UNAME (RCS/WA): ${process.env.UNAME ? '✅ Set' : '❌ Missing'}`);
  console.log(`   - PASSWORD (RCS/WA): ${process.env.PASSWORD ? '✅ Set' : '❌ Missing'}`);
  console.log(`   - DB_PATH: ${process.env.DB_PATH || './data/sessions.db'}`);
  console.log(`\n✨ Ready to analyze RCS and WhatsApp campaigns!\n`);
});