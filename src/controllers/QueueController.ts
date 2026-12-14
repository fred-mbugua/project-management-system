// ══════════════════════════════════════════════════════════════════════
// Background Queue Monitoring (Super Admin, JSON)
//   GET  /admin/queue         queue depth per status + latest failed jobs
//   POST /admin/queue/retry   re-run failed jobs (body.jobId for one job)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response } from 'express';
import { JobQueue } from '../queue/jobQueue';
import logger from '../utils/logger';

const queueCtlLogger = logger.child('QueueController');

export const queueController = {
  stats: async (_req: Request, res: Response): Promise<void> => {
    try {
      const [stats, failed] = await Promise.all([JobQueue.stats(), JobQueue.listFailed(50)]);
      res.json({ success: true, stats, failed });
    } catch (err: any) {
      queueCtlLogger.error('Failed to load queue stats', { error: err?.message });
      res.status(500).json({ success: false, message: 'Could not load queue statistics.' });
    }
  },

  retry: async (req: Request, res: Response): Promise<void> => {
    try {
      const rawId = req.body?.jobId;
      const jobId = rawId !== undefined && rawId !== null && rawId !== '' ? String(rawId) : undefined;
      if (jobId !== undefined && !/^\d{1,19}$/.test(jobId)) {
        res.status(400).json({ success: false, message: 'Invalid job id.' });
        return;
      }
      const retried = await JobQueue.retryFailed(jobId);
      queueCtlLogger.info('Failed jobs re-queued by super admin', { userId: req.user?.id, jobId, retried });
      res.json({ success: true, retried });
    } catch (err: any) {
      queueCtlLogger.error('Failed to retry jobs', { error: err?.message });
      res.status(500).json({ success: false, message: 'Could not retry jobs.' });
    }
  },
};

export default queueController;
