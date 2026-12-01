import express from 'express';
import { requireRole } from '../middleware/authMiddleware.js';
import { getStats, getActivity } from '../controllers/adminController.js';

const router = express.Router();

router.use(requireRole(['admin']));

router.get('/stats', getStats);
router.get('/activity', getActivity);

// Diagnostics: shows how the server identifies the caller's IP behind Render's proxy.
// Use after deploying to confirm `ip` is your own public IP, not a Render-internal address.
router.get('/client-ip', (req, res) => {
  res.status(200).json({
    ip: req.ip,
    ips: req.ips,
    socketAddress: req.socket?.remoteAddress || null,
    xForwardedFor: req.headers['x-forwarded-for'] || null,
    trustProxy: req.app.get('trust proxy'),
  });
});

export default router;
