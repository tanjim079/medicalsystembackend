import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { toTime24, appointmentInstant, isAppointmentInPast } from '../src/services/appointmentTime.js';

// 1 Dec 2026, 10:10 AM in Dhaka (UTC+6) = 04:10 UTC
const NOW = Date.parse('2026-12-01T04:10:00Z');

describe('Appointment time rules (clinic time, UTC+6)', () => {
  test('parses 12-hour and 24-hour times', () => {
    assert.equal(toTime24('09:30 AM'), '09:30');
    assert.equal(toTime24('9:05 pm'), '21:05');
    assert.equal(toTime24('12:00 AM'), '00:00');
    assert.equal(toTime24('12:15 PM'), '12:15');
    assert.equal(toTime24('14:30'), '14:30');
    assert.equal(toTime24('14:30:00'), '14:30');
    assert.equal(toTime24('25:00'), null);
    assert.equal(toTime24('13:00 PM'), null);
    assert.equal(toTime24('soon'), null);
  });

  test('rejects malformed dates', () => {
    assert.equal(appointmentInstant('01/12/2026', '10:00 AM'), null);
    assert.equal(appointmentInstant('2026-12-01', ''), null);
  });

  test('scenario: 1 Dec at 10:10 AM — earlier slots today are past, later ones are not', () => {
    assert.equal(isAppointmentInPast('2026-12-01', '08:00 AM', NOW), true);
    assert.equal(isAppointmentInPast('2026-12-01', '10:00 AM', NOW), true);
    assert.equal(isAppointmentInPast('2026-12-01', '10:10 AM', NOW), true, 'a slot starting right now is no longer bookable');
    assert.equal(isAppointmentInPast('2026-12-01', '10:15 AM', NOW), false);
    assert.equal(isAppointmentInPast('2026-12-01', '03:00 PM', NOW), false);
    assert.equal(isAppointmentInPast('2026-12-02', '08:00 AM', NOW), false);
    assert.equal(isAppointmentInPast('2026-11-30', '08:30 PM', NOW), true);
  });

  test('uses clinic time even when the server clock is UTC', () => {
    // 10:00 AM Dhaka = 04:00 UTC, which is before 04:10 UTC.
    assert.equal(appointmentInstant('2026-12-01', '10:00 AM').toISOString(), '2026-12-01T04:00:00.000Z');
  });
});
