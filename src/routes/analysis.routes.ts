import { Router } from 'express';
import multer from 'multer';
import { AnalysisController } from '../controllers/AnalysisController';

const upload = multer({ 
  dest: 'uploads/',
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB
  },
  fileFilter: (req, file, cb) => {
    // Allow CSV, JSON, Excel files
    const allowedTypes = ['text/csv', 'application/json', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel'];
    const allowedExtensions = ['.csv', '.json', '.xlsx', '.xls'];
    
    const hasValidType = allowedTypes.includes(file.mimetype);
    const hasValidExtension = allowedExtensions.some(ext => file.originalname.toLowerCase().endsWith(ext));
    
    if (hasValidType || hasValidExtension) {
      cb(null, true);
    } else {
      cb(new Error('Only CSV, JSON, and Excel files are allowed'));
    }
  }
});

export function createAnalysisRoutes(): Router {
  const router = Router();
  const controller = new AnalysisController();

  // Session management
  router.post('/session', controller.createSession.bind(controller));
  router.get('/sessions', controller.getSessions.bind(controller));
  router.get('/session/:sessionId', controller.getSession.bind(controller));
  router.put('/session/:sessionId/title', controller.renameSession.bind(controller));
  router.delete('/session/:sessionId', controller.deleteSession.bind(controller));

  // Campaign reports refresh (NEW)
  router.post('/session/:sessionId/refresh', controller.refreshCampaignReports.bind(controller));

  // File upload (optional, for custom files)
  router.post('/upload', upload.single('file'), controller.uploadFile.bind(controller));

  // Streaming
  router.get('/stream', controller.stream.bind(controller));

  // File downloads
  router.get('/image/:fileId', controller.getImage.bind(controller));
  router.get('/file/:fileId', controller.getFile.bind(controller));

  return router;
}