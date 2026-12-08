export interface TimetableSlotComparable {
  slotId: string;
  branchId: string;
  batchId: string;
  classLevel?: string;
  subject: string;
  teacherUid?: string | null;
  teacherName: string;
  dayOfWeek: string;
  startTimeIst: string;
  endTimeIst: string;
  roomOrLink: string;
  active?: boolean;
}

export interface TimetableCandidate {
  branchId: string;
  batchId: string;
  teacherUid?: string | null;
  teacherName: string;
  dayOfWeek: string;
  startTimeIst: string;
  endTimeIst: string;
  roomOrLink?: string;
  excludeSlotId?: string;
}

export interface TimetableConflictResult {
  conflictType: 'teacher' | 'batch' | 'room';
  conflictingSlot: TimetableSlotComparable;
  message: string;
}

const ORDERED_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

function normalizeSingleDay(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/\./g, '');
  if (!s) return null;
  if (s.startsWith('mon') || s === 'mo') return 'mon';
  if (s.startsWith('tue') || s === 'tu') return 'tue';
  if (s.startsWith('wed') || s === 'we') return 'wed';
  if (s.startsWith('thu') || s === 'th') return 'thu';
  if (s.startsWith('fri') || s === 'fr') return 'fri';
  if (s.startsWith('sat') || s === 'sa') return 'sat';
  if (s.startsWith('sun') || s === 'su') return 'sun';
  return null;
}

export function expandDayTokens(dayOfWeek: string): string[] {
  const cleaned = String(dayOfWeek || '').trim().toLowerCase();
  if (!cleaned) return [];
  if (cleaned === 'daily' || cleaned === 'all days' || cleaned === 'everyday') {
    return [...ORDERED_DAYS];
  }
  if (cleaned === 'weekdays' || cleaned === 'mon-sat') {
    return ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  }
  if (cleaned === 'weekend' || cleaned === 'sat-sun') {
    return ['sat', 'sun'];
  }
  if (cleaned === 'mwf') {
    return ['mon', 'wed', 'fri'];
  }
  if (cleaned === 'tts') {
    return ['tue', 'thu', 'sat'];
  }

  const out = new Set<string>();
  const parts = cleaned
    .replace(/\band\b/g, ',')
    .split(/[/,&;+]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  for (const part of parts) {
    if (part.includes('-')) {
      const [startRaw, endRaw] = part.split('-').map((x) => x.trim());
      const startDay = normalizeSingleDay(startRaw);
      const endDay = normalizeSingleDay(endRaw);
      if (startDay && endDay) {
        const sIdx = ORDERED_DAYS.indexOf(startDay as (typeof ORDERED_DAYS)[number]);
        const eIdx = ORDERED_DAYS.indexOf(endDay as (typeof ORDERED_DAYS)[number]);
        if (sIdx >= 0 && eIdx >= 0) {
          let i = sIdx;
          for (let guard = 0; guard < 7; guard += 1) {
            out.add(ORDERED_DAYS[i]);
            if (i === eIdx) break;
            i = (i + 1) % 7;
          }
          continue;
        }
      }
    }
    const norm = normalizeSingleDay(part);
    if (norm) {
      out.add(norm);
    } else {
      for (const word of part.split(/\s+/)) {
        const w = normalizeSingleDay(word);
        if (w) out.add(w);
      }
    }
  }

  if (out.size === 0) {
    out.add(cleaned);
  }
  return Array.from(out);
}

export function parseTimeToMinutes(raw: string): number | null {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return null;

  const ampmMatch = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/);
  if (ampmMatch) {
    let hour = Number(ampmMatch[1]);
    const min = ampmMatch[2] !== undefined ? Number(ampmMatch[2]) : 0;
    const period = ampmMatch[3];
    if (!Number.isFinite(hour) || !Number.isFinite(min) || hour < 1 || hour > 12 || min < 0 || min > 59) {
      return null;
    }
    if (hour === 12) hour = 0;
    if (period === 'PM') hour += 12;
    return hour * 60 + min;
  }

  const twentyFourMatch = s.match(/^(\d{1,2}):(\d{2})$/);
  if (twentyFourMatch) {
    const hour = Number(twentyFourMatch[1]);
    const min = Number(twentyFourMatch[2]);
    if (!Number.isFinite(hour) || !Number.isFinite(min) || hour < 0 || hour > 23 || min < 0 || min > 59) {
      return null;
    }
    return hour * 60 + min;
  }

  return null;
}

export function validateTimetableTimes(
  startTimeIst: string,
  endTimeIst: string
): { ok: true; startMin: number; endMin: number } | { ok: false; error: string } {
  const startMin = parseTimeToMinutes(startTimeIst);
  const endMin = parseTimeToMinutes(endTimeIst);
  if (startMin === null || endMin === null) {
    return {
      ok: false,
      error: 'Start and end time must use valid HH:MM or HH:MM AM/PM format (e.g., 04:30 PM or 16:30).',
    };
  }
  if (startMin >= endMin) {
    return {
      ok: false,
      error: 'End time must be strictly after start time.',
    };
  }
  return { ok: true, startMin, endMin };
}

function norm(val: unknown): string {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function findTimetableConflict<T extends TimetableSlotComparable>(
  candidate: TimetableCandidate,
  existingSlots: T[]
): TimetableConflictResult | null {
  const startMin = parseTimeToMinutes(candidate.startTimeIst);
  const endMin = parseTimeToMinutes(candidate.endTimeIst);
  if (startMin === null || endMin === null || startMin >= endMin) {
    return null;
  }

  const candDays = new Set(expandDayTokens(candidate.dayOfWeek));
  const candBatch = norm(candidate.batchId);
  const candTeacherUid = norm(candidate.teacherUid);
  const candTeacherName = norm(candidate.teacherName);
  const candRoom = norm(candidate.roomOrLink);

  for (const slot of existingSlots) {
    if (slot.active === false) continue;
    if (candidate.excludeSlotId && slot.slotId === candidate.excludeSlotId) continue;

    const slotStart = parseTimeToMinutes(slot.startTimeIst);
    const slotEnd = parseTimeToMinutes(slot.endTimeIst);
    if (slotStart === null || slotEnd === null) continue;

    const timesOverlap = startMin < slotEnd && slotStart < endMin;
    if (!timesOverlap) continue;

    const slotDays = expandDayTokens(slot.dayOfWeek);
    const daysOverlap = slotDays.some((d) => candDays.has(d));
    if (!daysOverlap) continue;

    const branchOverlaps =
      candidate.branchId === 'all' || slot.branchId === 'all' || slot.branchId === candidate.branchId;

    const slotTeacherUid = norm(slot.teacherUid);
    const slotTeacherName = norm(slot.teacherName);
    const sameTeacherByUid = Boolean(candTeacherUid && slotTeacherUid && candTeacherUid === slotTeacherUid);
    const sameTeacherByName = Boolean(
      !candTeacherUid && !slotTeacherUid && candTeacherName && slotTeacherName && candTeacherName === slotTeacherName
    );
    const sameTeacherCrossName = Boolean(
      candTeacherName && slotTeacherName && candTeacherName === slotTeacherName && branchOverlaps
    );

    if (sameTeacherByUid || sameTeacherByName || sameTeacherCrossName) {
      return {
        conflictType: 'teacher',
        conflictingSlot: slot,
        message: `Teacher conflict: ${slot.teacherName} already has ${slot.subject} (${slot.batchId}) on ${slot.dayOfWeek} from ${slot.startTimeIst} to ${slot.endTimeIst}.`,
      };
    }

    if (branchOverlaps && candBatch && norm(slot.batchId) === candBatch) {
      return {
        conflictType: 'batch',
        conflictingSlot: slot,
        message: `Batch conflict: ${slot.batchId} is already scheduled for ${slot.subject} with ${slot.teacherName} on ${slot.dayOfWeek} (${slot.startTimeIst}–${slot.endTimeIst}).`,
      };
    }

    const slotRoom = norm(slot.roomOrLink);
    if (branchOverlaps && candRoom && slotRoom && candRoom === slotRoom) {
      return {
        conflictType: 'room',
        conflictingSlot: slot,
        message: `Room/Link conflict: "${slot.roomOrLink}" is already booked for ${slot.batchId} (${slot.subject}) on ${slot.dayOfWeek} (${slot.startTimeIst}–${slot.endTimeIst}).`,
      };
    }
  }

  return null;
}
