import type { Availability, ApptType } from "./types";

export interface Slot {
  start: string; // ISO
  end: string; // ISO
  type: ApptType;
  label: string; // "10:20 AM"
}

export interface DaySlots {
  dateISO: string; // yyyy-mm-dd
  label: string; // "Mon 2 Dec"
  slots: Slot[];
}

/**
 * Builds bookable slots for the next `days` days from a doctor's weekly
 * availability, skipping any slot that's already booked or in the past.
 */
export function buildSlots(
  availability: Availability[],
  bookedStartISO: string[],
  opts: { days?: number; type?: ApptType } = {}
): DaySlots[] {
  const days = opts.days ?? 7;
  const booked = new Set(bookedStartISO.map((s) => new Date(s).toISOString()));
  const now = new Date();
  const out: DaySlots[] = [];

  for (let d = 0; d < days; d++) {
    const date = new Date(now);
    date.setDate(now.getDate() + d);
    const weekday = date.getDay();
    const dateISO = date.toISOString().slice(0, 10);

    const windows = availability.filter(
      (a) => a.active && a.weekday === weekday && (!opts.type || a.type === opts.type)
    );

    const slots: Slot[] = [];
    for (const w of windows) {
      const [sh, sm] = w.start_time.split(":").map(Number);
      const [eh, em] = w.end_time.split(":").map(Number);
      const cursor = new Date(date);
      cursor.setHours(sh, sm, 0, 0);
      const end = new Date(date);
      end.setHours(eh, em, 0, 0);

      while (cursor < end) {
        const slotStart = new Date(cursor);
        const slotEnd = new Date(cursor.getTime() + w.slot_minutes * 60000);
        if (slotEnd > end) break;
        const iso = slotStart.toISOString();
        if (slotStart > now && !booked.has(iso)) {
          slots.push({
            start: iso,
            end: slotEnd.toISOString(),
            type: w.type,
            label: slotStart.toLocaleTimeString("en-PK", {
              hour: "numeric",
              minute: "2-digit",
              hour12: true,
            }),
          });
        }
        cursor.setTime(cursor.getTime() + w.slot_minutes * 60000);
      }
    }

    slots.sort((a, b) => a.start.localeCompare(b.start));
    if (slots.length) {
      out.push({
        dateISO,
        label: date.toLocaleDateString("en-PK", {
          weekday: "short",
          day: "numeric",
          month: "short",
        }),
        slots,
      });
    }
  }
  return out;
}
