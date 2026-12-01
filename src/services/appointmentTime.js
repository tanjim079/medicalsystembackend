/**
 * Appointment date/time helpers evaluated in the clinic's local time zone.
 * The server may run in any zone (Render uses UTC), so "now" must be compared
 * against the appointment time as it is on the clinic's wall clock.
 */

// Bangladesh Standard Time has no daylight saving, so a fixed offset is exact.
export const CLINIC_UTC_OFFSET = process.env.CLINIC_UTC_OFFSET || '+06:00';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_12_RE = /^(\d{1,2}):(\d{2})\s*(am|pm)$/i;
const TIME_24_RE = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;

/** Converts "09:30 AM", "9:30 pm", "14:30" or "14:30:00" to "HH:mm", or null if invalid. */
export const toTime24 = (time) => {
  if (typeof time !== 'string') return null;
  const t = time.trim();
  let h;
  let m;
  const m12 = t.match(TIME_12_RE);
  if (m12) {
    h = parseInt(m12[1], 10);
    m = parseInt(m12[2], 10);
    if (h < 1 || h > 12) return null;
    const pm = m12[3].toLowerCase() === 'pm';
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  } else {
    const m24 = t.match(TIME_24_RE);
    if (!m24) return null;
    h = parseInt(m24[1], 10);
    m = parseInt(m24[2], 10);
  }
  if (h > 23 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

/** Returns the absolute instant of an appointment, or null if date/time are malformed. */
export const appointmentInstant = (date, time) => {
  if (typeof date !== 'string' || !DATE_RE.test(date.trim())) return null;
  const t = toTime24(time);
  if (!t) return null;
  const instant = new Date(`${date.trim()}T${t}:00${CLINIC_UTC_OFFSET}`);
  return Number.isNaN(instant.getTime()) ? null : instant;
};

/** True when the appointment start time is at or before `now`. */
export const isAppointmentInPast = (date, time, now = Date.now()) => {
  const instant = appointmentInstant(date, time);
  return instant ? instant.getTime() <= now : false;
};
