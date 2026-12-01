import express from 'express';
import { getPrescriptions, createPrescription, updatePrescriptionStatus, getDispensePreview, dispensePrescription } from '../controllers/prescriptionController.js';
import { requireRole } from '../middleware/authMiddleware.js';

const router = express.Router();

router.get('/', getPrescriptions);
router.post('/', requireRole(['admin', 'doctor']), createPrescription);
router.put('/:id/status', requireRole(['admin', 'pharmacist', 'doctor', 'receptionist']), updatePrescriptionStatus);

// Dispensing (reception runs the pharmacy counter): deducts medicine stock by dosage × days.
const DISPENSING_ROLES = ['admin', 'pharmacist', 'receptionist'];
router.get('/:id/dispense-preview', requireRole(DISPENSING_ROLES), getDispensePreview);
router.post('/:id/dispense', requireRole(DISPENSING_ROLES), dispensePrescription);

export default router;
