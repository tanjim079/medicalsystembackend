import express from 'express';
import supabase from '../config/supabase.js';
import { requireAuth } from '../middleware/authMiddleware.js';

import authRoutes from './authRoutes.js';
import patientRoutes from './patientRoutes.js';
import appointmentRoutes from './appointmentRoutes.js';
import prescriptionRoutes from './prescriptionRoutes.js';
import laboratoryRoutes from './laboratoryRoutes.js';
import certificateRoutes from './certificateRoutes.js';
import billingRoutes from './billingRoutes.js';
import testRoutes from './testRoutes.js';
import userRoutes from './userRoutes.js';
import directoryRoutes from './directoryRoutes.js';
import medicineRoutes from './medicineRoutes.js';
import adminRoutes from './adminRoutes.js';
import doctorRoutes from './doctorRoutes.js';

const router = express.Router();

// Mount public routes
router.get('/health', (req, res) => {
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.status(200).json({
    status: 'ok',
    service: 'ruet-medical-backend'
  });
});
router.use('/auth', authRoutes);
router.use('/directory', directoryRoutes);
router.use('/medicines', medicineRoutes);
router.use('/tests', testRoutes);

// Apply authentication middleware for all subsequent routes
router.use(requireAuth);

// Mount protected routes (administrative routes enforce strict fresh session validation)
router.use('/users', requireAuth({ requireFreshSession: true }), userRoutes);
router.use('/admin', requireAuth({ requireFreshSession: true }), adminRoutes);
router.use('/doctors', doctorRoutes);
router.use('/patients', patientRoutes);
router.use('/appointments', appointmentRoutes);
router.use('/prescriptions', prescriptionRoutes);
router.use('/laboratory', laboratoryRoutes);
router.use('/certificates', certificateRoutes);
router.use('/billing', billingRoutes);

// Example route to test Supabase connection
router.get('/test-db', async (req, res) => {
  try {
    const { data, error } = await supabase.from('users').select('*').limit(1);
    
    if (error) throw error;
    
    res.json({ message: 'Supabase connection successful!', data });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
