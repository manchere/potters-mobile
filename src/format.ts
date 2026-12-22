const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "YYYY-MM-DD" from the server, read as a local date (not UTC midnight,
// which would show the day before in some time zones).
export function parseDate(iso: string): Date {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function toIsoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

// Day first, like the desktop app: "Sun 4 Oct 2026".
export function formatDate(iso: string): string {
  const date = parseDate(iso);
  return `${DAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

// "Sun 4 Oct" -- for lists where the year is obvious.
export function formatShortDate(iso: string): string {
  const date = parseDate(iso);
  return `${DAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

// "Today", "This Sunday", "Next Sunday", "In 3 weeks", "In 2 months".
export function relativeSunday(iso: string, today = new Date()): string {
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.round((parseDate(iso).getTime() - start.getTime()) / 86400000);
  if (days <= 0) return "Today";
  if (days < 7) return "This Sunday";
  if (days < 14) return "Next Sunday";
  if (days < 56) return `In ${Math.floor(days / 7)} weeks`;
  return `In ${Math.round(days / 30)} months`;
}

export function greeting(now = new Date()): string {
  const hour = now.getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

export const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// Today if it's Sunday, else the coming Sunday -- the one the schedule
// opens on.
export function upcomingSunday(today = new Date()): Date {
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  date.setDate(date.getDate() + ((7 - date.getDay()) % 7));
  return date;
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + days);
  return next;
}

// Every Sunday in a month (month is 0-11), as "YYYY-MM-DD".
export function sundaysInMonth(year: number, month: number): string[] {
  const first = new Date(year, month, 1);
  const sundays: string[] = [];
  for (let date = addDays(first, (7 - first.getDay()) % 7); date.getMonth() === month; date = addDays(date, 7)) {
    sundays.push(toIsoDate(date));
  }
  return sundays;
}

// "YYYY-MM-DD" a number of months before today, for report ranges.
export function monthsAgo(months: number, today = new Date()): string {
  return toIsoDate(new Date(today.getFullYear(), today.getMonth() - months, today.getDate()));
}

// Today if it's Sunday, else the Sunday just gone -- the one an usher
// records.
export function latestSunday(today = new Date()): Date {
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  date.setDate(date.getDate() - date.getDay());
  return date;
}

// Euro cents as "€1,250.50" (null: "—").
export function formatEuros(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "—";
  const whole = Math.floor(cents / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `€${whole}.${String(cents % 100).padStart(2, "0")}`;
}

// Euro cents as typed into a field: "1250.5" (empty for null).
export function eurosForInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "";
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

// What someone typed as an amount -> cents. Takes "1250", "1 250,50",
// "1,250.50" or "€12.5": the last "." or "," followed by one or two digits
// is the decimal point; other spaces and separators are ignored. Empty is
// null; anything else unreadable is NaN.
export function parseEuros(text: string): number | null {
  const cleaned = text.replace(/[€\s\u00a0\u202f]/g, "");
  if (cleaned === "") return null;
  const match = cleaned.match(/^([\d.,]*?)(?:[.,](\d{1,2}))?$/);
  if (!match) return NaN;
  const whole = match[1].replace(/[.,]/g, "");
  if (whole === "" && !match[2]) return NaN;
  if (!/^\d*$/.test(whole)) return NaN;
  const fraction = (match[2] ?? "").padEnd(2, "0");
  return Number(whole || "0") * 100 + Number(fraction || "0");
}
