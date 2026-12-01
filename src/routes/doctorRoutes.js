import express from 'express';
import { getBookableDoctors } from '../controllers/doctorController.js';

const router = express.Router();

router.get('/', getBookableDoctors);

export default router;
