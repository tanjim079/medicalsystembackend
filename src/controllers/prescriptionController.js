import supabase from '../config/supabase.js';
import { logger } from '../config/logger.js';
import { calculateQuantity } from '../services/dosage.js';
import { getUserPatientIdentifiers, resolveTargetPatientIdentifiers } from '../services/recordAuthorization.js';

const unpackPrescription = (record) => {
  if (!record) return record;
  let medicines = record.medicines;
  let tests = [];

  if (medicines && !Array.isArray(medicines) && medicines.items) {
    tests = medicines.tests || [];
    medicines = medicines.items;
  }

  return {
    ...record,
    problem: record.diagnosis,
    medicines,
    tests,
    dispensed: record.medicines && !Array.isArray(record.medicines) ? record.medicines.dispensed || null : null
  };
};

// @desc    Get prescriptions with role scoping, filtering, and safe pagination
// @route   GET /api/prescriptions
export const getPrescriptions = async (req, res) => {
  try {
    const callerRole = req.user?.appRole || req.user?.user_metadata?.role || 'student';
    const limit = req.query.limit ? Math.min(Math.max(parseInt(req.query.limit, 10), 1), 500) : null;
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const { patientId, doctorId, status } = req.query;

    let query = supabase
      .from('prescriptions')
      .select('id, "patientId", "patientName", "doctorId", "doctorName", date, diagnosis, medicines, advice, status, "createdAt"');

    // Scoping for students/teachers/patients: restrict to own records only
    if (['student', 'patient', 'teacher'].includes(callerRole)) {
      const userIds = await getUserPatientIdentifiers(req.user);
      if (userIds.canonicalIds.length === 1 && typeof query.eq === 'function') {
        query = query.eq('patientId', userIds.canonicalIds[0]);
      } else if (typeof query.in === 'function') {
        query = query.in('patientId', userIds.canonicalIds);
      }
    } else {
      // Staff / Doctor / Pharmacist filtering
      if (patientId) {
        const target = await resolveTargetPatientIdentifiers(patientId);
        const pIds = target.canonicalIds.length > 0 ? target.canonicalIds : [patientId];
        if (pIds.length === 1 && typeof query.eq === 'function') {
          query = query.eq('patientId', pIds[0]);
        } else if (typeof query.in === 'function') {
          query = query.in('patientId', pIds);
        }
      }
      if (doctorId && typeof query.eq === 'function') {
        query = query.eq('doctorId', doctorId);
      }
    }

    if (status && typeof query.eq === 'function') {
      query = query.eq('status', status);
    }

    if (typeof query.order === 'function') {
      query = query.order('createdAt', { ascending: false });
      if (typeof query.order === 'function') {
        query = query.order('id', { ascending: false });
      }
    }
    if (limit && typeof query.range === 'function') {
      query = query.range(offset, offset + limit - 1);
    } else if (limit && typeof query.limit === 'function') {
      query = query.limit(limit);
    }

    const { data, error } = await query;
    if (error) throw error;

    res.status(200).json((data || []).map(unpackPrescription));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// @desc    Create new prescription
// @route   POST /api/prescriptions
export const createPrescription = async (req, res) => {
  try {
    const payload = { ...req.body };
    delete payload.id;

    const testsToSave = payload.tests || [];
    delete payload.tests;

    if (payload.problem) {
      payload.diagnosis = payload.problem;
      delete payload.problem;
    }

    if (!payload.date) payload.date = new Date().toISOString();
    if (!payload.status) payload.status = 'pending';

    // Optimize patient identity & name resolution concurrently
    if (!payload.patientName || payload.patientName === 'Unknown Patient') {
      try {
        const patientIdStr = String(payload.patientId || '').trim();
        const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(patientIdStr);

        if (isUUID) {
          const { data: prof } = await supabase
            .from('profiles')
            .select('name')
            .eq('id', patientIdStr)
            .maybeSingle();

          if (prof?.name) payload.patientName = prof.name;
        } else {
          // Concurrently search patients table and teachers table
          const [ptRes, tchRes] = await Promise.all([
            supabase.from('patients').select('id, roll_number').eq('roll_number', patientIdStr).maybeSingle(),
            supabase.from('teachers').select('id, name').eq('employee_id', patientIdStr).maybeSingle()
          ]);

          if (tchRes?.data?.name) {
            payload.patientName = tchRes.data.name;
          } else if (ptRes?.data?.id) {
            const { data: prof2 } = await supabase
              .from('profiles')
              .select('name')
              .eq('id', ptRes.data.id)
              .maybeSingle();

            if (prof2?.name) payload.patientName = prof2.name;
          }
        }
      } catch (e) {
        console.warn('Error resolving patient name in prescription creation:', e.message);
      }

      if (!payload.patientName) {
        payload.patientName = 'Unknown Patient';
      }
    }

    // Pack tests inside medicines JSONB
    payload.medicines = {
      items: payload.medicines || [],
      tests: testsToSave
    };

    const { data, error } = await supabase
      .from('prescriptions')
      .insert([payload])
      .select('id, "patientId", "patientName", "doctorId", "doctorName", date, diagnosis, medicines, advice, status, "createdAt"');

    if (error) throw error;

    res.status(201).json(unpackPrescription(data[0]));
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
};

// @desc    Update prescription status
// @route   PUT /api/prescriptions/:id/status
export const updatePrescriptionStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body || {};

    // Dispensing must go through POST /:id/dispense so medicine stock is deducted exactly once.
    if (status === 'dispensed') {
      return res.status(400).json({ error: 'Use POST /api/prescriptions/:id/dispense to dispense a prescription.' });
    }
    if (status !== 'pending') {
      return res.status(400).json({ error: "Status must be 'pending'" });
    }

    const { data, error } = await supabase
      .from('prescriptions')
      .update({ status })
      .eq('id', id)
      .select('id, "patientId", "patientName", "doctorId", "doctorName", date, diagnosis, medicines, advice, status, "createdAt"');

    if (error) throw error;
    if (!data || data.length === 0) {
      return res.status(404).json({ error: 'Prescription not found' });
    }

    res.status(200).json(unpackPrescription(data[0]));
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
};

/* ───────────────────────── Dispensing with stock deduction ───────────────────────── */

const PRESCRIPTION_COLUMNS = 'id, "patientId", "patientName", "doctorId", "doctorName", date, diagnosis, medicines, advice, status, "createdAt"';
const MAX_QUANTITY = 10000;

const loadPrescription = async (id) => {
  const { data, error } = await supabase.from('prescriptions').select(PRESCRIPTION_COLUMNS).eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
};

/**
 * Matches each prescription line to an inventory medicine (by id, falling back to exact name for
 * older prescriptions) and calculates the quantity from dosage × days.
 */
const buildDispensePlan = async (record) => {
  const items = unpackPrescription(record).medicines || [];
  const { data: inventory, error } = await supabase.from('medicines').select('id, name, stock');
  if (error) throw error;
  const byId = new Map((inventory || []).map((m) => [String(m.id), m]));
  const byName = new Map((inventory || []).map((m) => [String(m.name).trim().toLowerCase(), m]));

  return items.map((item, index) => {
    const med = (item.medicineId && byId.get(String(item.medicineId))) || byName.get(String(item.name || '').trim().toLowerCase()) || null;
    return {
      line: index,
      name: item.name,
      dosage: item.dosage,
      days: item.days,
      medicineId: med ? String(med.id) : null,
      inventoryName: med ? med.name : null,
      stock: med ? Number(med.stock) || 0 : null,
      calculatedQuantity: calculateQuantity(item.dosage, item.days),
    };
  });
};

const callerName = (req) => req.user?.user_metadata?.name || req.user?.email || 'Staff';

// @desc    Preview quantities and stock before dispensing
// @route   GET /api/prescriptions/:id/dispense-preview
export const getDispensePreview = async (req, res) => {
  try {
    const record = await loadPrescription(req.params.id);
    if (!record) return res.status(404).json({ error: 'Prescription not found' });
    const plan = await buildDispensePlan(record);
    res.status(200).json({ prescriptionId: record.id, status: record.status, items: plan });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// @desc    Dispense a prescription and deduct medicine stock
// @route   POST /api/prescriptions/:id/dispense   { items?: [{ line, quantity }] }
// Quantities default to the calculated amount; the pharmacy may override any line (e.g. a full strip,
// or what is available). Lines with no calculable amount must be given a quantity.
export const dispensePrescription = async (req, res) => {
  const { id } = req.params;
  const overrides = new Map();
  const bodyItems = Array.isArray(req.body?.items) ? req.body.items : [];
  for (const it of bodyItems) {
    const line = Number(it?.line);
    const qty = Number(it?.quantity);
    if (!Number.isInteger(line) || line < 0) return res.status(400).json({ error: 'Each item needs a valid line number' });
    if (!Number.isInteger(qty) || qty < 0 || qty > MAX_QUANTITY) {
      return res.status(400).json({ error: `Quantity for line ${line + 1} must be a whole number between 0 and ${MAX_QUANTITY}` });
    }
    overrides.set(line, qty);
  }

  let claimed = false;
  const applied = []; // { medicineId, quantity, previousStock }

  try {
    const record = await loadPrescription(id);
    if (!record) return res.status(404).json({ error: 'Prescription not found' });
    if (record.status === 'dispensed') {
      return res.status(409).json({ error: 'This prescription has already been dispensed.' });
    }

    const plan = await buildDispensePlan(record);
    for (const line of overrides.keys()) {
      if (line >= plan.length) return res.status(400).json({ error: `Line ${line + 1} does not exist on this prescription` });
    }

    const lines = plan.map((p) => ({ ...p, quantity: overrides.has(p.line) ? overrides.get(p.line) : p.calculatedQuantity }));

    const needsQuantity = lines.filter((l) => l.quantity === null);
    if (needsQuantity.length) {
      return res.status(400).json({
        error: `Enter a quantity for: ${needsQuantity.map((l) => l.name).join(', ')}`,
        code: 'QUANTITY_REQUIRED',
        lines: needsQuantity.map((l) => l.line),
      });
    }

    // Combine lines that use the same inventory item, then check stock.
    const totals = new Map();
    for (const l of lines) {
      if (!l.medicineId || l.quantity === 0) continue;
      totals.set(l.medicineId, (totals.get(l.medicineId) || 0) + l.quantity);
    }
    const shortages = [];
    for (const [medicineId, qty] of totals) {
      const l = lines.find((x) => x.medicineId === medicineId);
      if (qty > l.stock) shortages.push(`${l.inventoryName} (need ${qty}, ${l.stock} in stock)`);
    }
    if (shortages.length) {
      return res.status(409).json({ error: `Not enough stock: ${shortages.join('; ')}`, code: 'INSUFFICIENT_STOCK' });
    }

    // 1. Claim the prescription so two counters can't dispense it at the same time.
    const { data: claim, error: claimError } = await supabase
      .from('prescriptions')
      .update({ status: 'dispensed' })
      .eq('id', id)
      .neq('status', 'dispensed')
      .select('id');
    if (claimError) throw claimError;
    if (!claim || claim.length === 0) {
      return res.status(409).json({ error: 'This prescription has already been dispensed.' });
    }
    claimed = true;

    // 2. Deduct stock; each update only applies if the stock hasn't changed since it was read.
    for (const [medicineId, qty] of totals) {
      const l = lines.find((x) => x.medicineId === medicineId);
      const { data: updated, error } = await supabase
        .from('medicines')
        .update({ stock: l.stock - qty })
        .eq('id', medicineId)
        .eq('stock', l.stock)
        .select('id, stock');
      if (error) throw error;
      if (!updated || updated.length === 0) {
        const conflict = new Error(`Stock for ${l.inventoryName} changed while dispensing. Please try again.`);
        conflict.status = 409;
        throw conflict;
      }
      applied.push({ medicineId, quantity: qty, previousStock: l.stock });
    }

    // 3. Record what was given (kept inside the medicines JSON, so no schema change is needed).
    const packed = record.medicines && !Array.isArray(record.medicines)
      ? record.medicines
      : { items: record.medicines || [], tests: [] };
    const dispensed = {
      at: new Date().toISOString(),
      by: req.user?.id || null,
      byName: callerName(req),
      items: lines.map((l) => ({
        line: l.line,
        name: l.name,
        medicineId: l.medicineId,
        quantity: l.quantity,
        calculatedQuantity: l.calculatedQuantity,
        stockDeducted: Boolean(l.medicineId) && l.quantity > 0,
      })),
    };
    const { data: saved, error: saveError } = await supabase
      .from('prescriptions')
      .update({ medicines: { ...packed, dispensed } })
      .eq('id', id)
      .select(PRESCRIPTION_COLUMNS);
    if (saveError) logger.warn(`[Dispense] Stock deducted but record not saved for ${id}: ${saveError.message}`);

    const unmatched = lines.filter((l) => !l.medicineId).map((l) => l.name);
    res.status(200).json({
      prescription: unpackPrescription(saved?.[0] || { ...record, status: 'dispensed', medicines: { ...packed, dispensed } }),
      deducted: applied.map((a) => ({ medicineId: a.medicineId, quantity: a.quantity, stock: a.previousStock - a.quantity })),
      ...(unmatched.length ? { warning: `Not in inventory, stock not changed: ${unmatched.join(', ')}` } : {}),
    });
  } catch (error) {
    // Roll back anything already applied so stock and status stay consistent.
    for (const a of applied.reverse()) {
      await supabase.from('medicines').update({ stock: a.previousStock }).eq('id', a.medicineId)
        .then(({ error: e }) => e && logger.error(`[Dispense] Rollback failed for medicine ${a.medicineId}: ${e.message}`));
    }
    if (claimed) {
      await supabase.from('prescriptions').update({ status: 'pending' }).eq('id', id)
        .then(({ error: e }) => e && logger.error(`[Dispense] Could not reset status for ${id}: ${e.message}`));
    }
    res.status(error.status || 500).json({ error: error.message });
  }
};
