export const pkr = (n: number) =>
  "PKR " + Math.round(n || 0).toLocaleString("en-PK");

export const commissionPercent = () =>
  Number(process.env.PLATFORM_COMMISSION_PERCENT ?? process.env.NEXT_PUBLIC_COMMISSION ?? 10);

export function initials(name: string) {
  return name
    .replace(/^Dr\.?\s*/i, "")
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

export function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-PK", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

export function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString("en-PK", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
