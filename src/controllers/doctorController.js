import supabase from '../config/supabase.js';
import { logger } from '../config/logger.js';
import { loadAuthUsers, isBanned } from './userController.js';

// @desc    Doctors a patient can book with (active accounts only, public fields only)
// @route   GET /api/doctors
// @access  Any authenticated user
export const getBookableDoctors = async (req, res) => {
  try {
    const [{ data: profiles, error }, authUsers, directoryRes] = await Promise.all([
      supabase.from('profiles').select('id, name, email').eq('role', 'doctor').order('name', { ascending: true }),
      loadAuthUsers(),
      supabase.from('staff_directory').select('email, designation').eq('category', 'doctor')
    ]);
    if (error) throw error;

    if (directoryRes?.error) {
      logger.warn(`[Doctors] Directory lookup failed: ${directoryRes.error.message}`);
    }
    const designations = new Map(
      (directoryRes?.data || [])
        .filter((d) => d.email)
        .map((d) => [String(d.email).toLowerCase(), d.designation])
    );

    const doctors = (profiles || [])
      .filter((p) => !isBanned(authUsers.get(p.id)))
      .map((p) => ({
        id: p.id,
        name: p.name,
        designation: designations.get(String(p.email || '').toLowerCase()) || null
      }));

    res.status(200).json(doctors);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
