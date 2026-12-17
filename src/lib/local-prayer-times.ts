/**
 * Local prayer-time calculation, used as a fallback when the Aladhan API is
 * unavailable (Dec 2026: every Aladhan calendar endpoint started returning
 * HTTP 500 while the single-day endpoint kept working but rate-limits hard).
 *
 * This is a port of PrayTimes.js 2.3 (praytimes.org, Hamid Zarrabi-Zadeh),
 * which is the same algorithm Aladhan's backend (islamic-network/prayer-times)
 * uses, so the output matches Aladhan to the minute on nearly every day.
 *
 * Hijri dates come from the Umm al-Qura calendar built into ICU (Intl), which
 * matches Aladhan's default HJCoSA calendar around the Ramadan boundaries.
 */
import type { DailyEntry } from '@/utils/prayer-times';

/** Fajr / Isha twilight angles (Isha may be a fixed minute offset after Maghrib). */
interface MethodParams {
  name: string;
  fajr: number;
  isha: number | { minutes: number };
  maghrib?: { minutes: number } | number;
  midnight?: 'Standard' | 'Jafari';
}

// Aladhan method ids → parameters. https://aladhan.com/calculation-methods
const METHODS: Record<number, MethodParams> = {
  1: { name: 'University of Islamic Sciences, Karachi', fajr: 18, isha: 18 },
  2: { name: 'Islamic Society of North America (ISNA)', fajr: 15, isha: 15 },
  3: { name: 'Muslim World League', fajr: 18, isha: 17 },
  4: { name: 'Umm Al-Qura University, Makkah', fajr: 18.5, isha: { minutes: 90 } },
  5: { name: 'Egyptian General Authority of Survey', fajr: 19.5, isha: 17.5 },
  7: { name: 'Institute of Geophysics, University of Tehran', fajr: 17.7, isha: 14, maghrib: 4.5, midnight: 'Jafari' },
  8: { name: 'Gulf Region', fajr: 19.5, isha: { minutes: 90 } },
  9: { name: 'Kuwait', fajr: 18, isha: 17.5 },
  10: { name: 'Qatar', fajr: 18, isha: { minutes: 90 } },
  11: { name: 'Majlis Ugama Islam Singapura, Singapore', fajr: 20, isha: 18 },
  12: { name: 'Union Organization islamic de France', fajr: 12, isha: 12 },
  13: { name: 'Diyanet İşleri Başkanlığı, Turkey', fajr: 18, isha: 17 },
  14: { name: 'Spiritual Administration of Muslims of Russia', fajr: 16, isha: 15 },
  16: { name: 'Dubai', fajr: 18.2, isha: 18.2 },
  17: { name: 'Jabatan Kemajuan Islam Malaysia (JAKIM)', fajr: 20, isha: 18 },
  18: { name: 'Tunisia', fajr: 18, isha: 18 },
  19: { name: 'Algeria', fajr: 18, isha: 17 },
  20: { name: 'KEMENAG - Kementerian Agama Republik Indonesia', fajr: 20, isha: 18 },
  21: { name: 'Morocco', fajr: 19, isha: 17 },
  22: { name: 'Comunidade Islamica de Lisboa', fajr: 18, isha: { minutes: 77 } },
  23: { name: 'Ministry of Awqaf, Islamic Affairs and Holy Places, Jordan', fajr: 18, isha: 18 },
};

export function isLocallySupportedMethod(methodId: number): boolean {
  return methodId in METHODS;
}

// ---- degree trig helpers ----
const dtr = (d: number) => (d * Math.PI) / 180;
const rtd = (r: number) => (r * 180) / Math.PI;
const sin = (d: number) => Math.sin(dtr(d));
const cos = (d: number) => Math.cos(dtr(d));
const tan = (d: number) => Math.tan(dtr(d));
const arcsin = (x: number) => rtd(Math.asin(x));
const arccos = (x: number) => rtd(Math.acos(x));
const arctan2 = (y: number, x: number) => rtd(Math.atan2(y, x));
const arccot = (x: number) => rtd(Math.atan(1 / x));
const fixAngle = (a: number) => fix(a, 360);
const fixHour = (a: number) => fix(a, 24);
function fix(a: number, b: number) {
  a = a - b * Math.floor(a / b);
  return a < 0 ? a + b : a;
}

function julian(year: number, month: number, day: number): number {
  if (month <= 2) {
    year -= 1;
    month += 12;
  }
  const A = Math.floor(year / 100);
  const B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (year + 4716)) + Math.floor(30.6001 * (month + 1)) + day + B - 1524.5;
}

function sunPosition(jd: number) {
  const D = jd - 2451545.0;
  const g = fixAngle(357.529 + 0.98560028 * D);
  const q = fixAngle(280.459 + 0.98564736 * D);
  const L = fixAngle(q + 1.915 * sin(g) + 0.020 * sin(2 * g));
  const e = 23.439 - 0.00000036 * D;
  const RA = arctan2(cos(e) * sin(L), cos(L)) / 15;
  const eqt = q / 15 - fixHour(RA);
  const decl = arcsin(sin(e) * sin(L));
  return { declination: decl, equation: eqt };
}

/** Offset in hours from UTC for `timeZone` at the given instant. */
function utcOffsetHours(timeZone: string, instant: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return (asUtc - instant) / 3600000;
}

export interface LocalTimesInput {
  year: number;
  month: number; // 1-12
  day: number;
  latitude: number;
  longitude: number;
  timeZone: string;
  methodId: number;
  /** 1 = Hanafi (shadow factor 2), anything else = Standard (1). */
  school?: number;
  iterations?: number;
}

// One pass, as PrayTimes/Aladhan do — extra passes drift away from Aladhan output.
const ITERATIONS = 1;

/** Times as fractional local hours (PrayTimes 2.3, one iteration, angle-based high-lat rule). */
export function computeLocalTimes(input: LocalTimesInput): Record<string, number> {
  const method = METHODS[input.methodId] ?? METHODS[2];
  const { latitude: lat, longitude: lng } = input;
  const jDate = julian(input.year, input.month, input.day) - lng / (15 * 24);
  // Use the zone's offset at local noon of the requested date
  const noonUtc = Date.UTC(input.year, input.month - 1, input.day, 12);
  const timeZone = utcOffsetHours(input.timeZone, noonUtc - utcOffsetHours(input.timeZone, noonUtc) * 3600000);
  const asrFactor = input.school === 1 ? 2 : 1;

  const midDay = (t: number) => fixHour(12 - sunPosition(jDate + t).equation);
  const sunAngleTime = (angle: number, t: number, ccw = false) => {
    const decl = sunPosition(jDate + t).declination;
    const noon = midDay(t);
    const T = (1 / 15) * arccos((-sin(angle) - sin(decl) * sin(lat)) / (cos(decl) * cos(lat)));
    return noon + (ccw ? -T : T);
  };
  const asrTime = (factor: number, t: number) => {
    const decl = sunPosition(jDate + t).declination;
    const angle = -arccot(factor + tan(Math.abs(lat - decl)));
    return sunAngleTime(angle, t);
  };
  const riseSetAngle = 0.833; // no elevation

  // Initial guesses in hours; each pass refines using the previous result
  let init: Record<string, number> = { fajr: 5, sunrise: 6, dhuhr: 12, asr: 13, sunset: 18, maghrib: 18, isha: 18 };
  const p = (h: number) => h / 24;
  const fajrAngle = method.fajr;
  const ishaIsMinutes = typeof method.isha === 'object';
  const maghribAngle = typeof method.maghrib === 'number' ? method.maghrib : null;

  let t: Record<string, number> = {};
  for (let i = 0; i < (input.iterations ?? ITERATIONS); i++) {
    t = {
      fajr: sunAngleTime(fajrAngle, p(init.fajr), true),
      sunrise: sunAngleTime(riseSetAngle, p(init.sunrise), true),
      dhuhr: midDay(p(init.dhuhr)),
      asr: asrTime(asrFactor, p(init.asr)),
      sunset: sunAngleTime(riseSetAngle, p(init.sunset)),
      maghrib: maghribAngle !== null ? sunAngleTime(maghribAngle, p(init.maghrib)) : sunAngleTime(riseSetAngle, p(init.maghrib)),
      isha: ishaIsMinutes ? 0 : sunAngleTime(method.isha as number, p(init.isha)),
    };
    init = { ...t };
  }

  // Adjust times: timezone + longitude
  for (const k of Object.keys(t)) t[k] += timeZone - lng / 15;

  // High latitude adjustment (AngleBased)
  const timeDiff = (a: number, b: number) => fixHour(b - a);
  const nightTime = timeDiff(t.sunset, t.sunrise);
  const adjustHL = (time: number, base: number, angle: number, night: number, ccw = false) => {
    const portion = (angle / 60) * night;
    const diff = ccw ? timeDiff(time, base) : timeDiff(base, time);
    if (isNaN(time) || diff > portion) time = base + (ccw ? -portion : portion);
    return time;
  };
  t.fajr = adjustHL(t.fajr, t.sunrise, fajrAngle, nightTime, true);
  if (!ishaIsMinutes) t.isha = adjustHL(t.isha, t.sunset, method.isha as number, nightTime);
  if (maghribAngle !== null) t.maghrib = adjustHL(t.maghrib, t.sunset, maghribAngle, nightTime);

  if (ishaIsMinutes) t.isha = t.maghrib + (method.isha as { minutes: number }).minutes / 60;
  if (typeof method.maghrib === 'object') t.maghrib = t.sunset + method.maghrib.minutes / 60;

  // Imsak = Fajr - 10 min (Aladhan default)
  t.imsak = t.fajr - 10 / 60;
  // Midnight
  t.midnight = method.midnight === 'Jafari'
    ? t.sunset + timeDiff(t.sunset, t.fajr + 24) / 2
    : t.sunset + timeDiff(t.sunset, t.sunrise) / 2;
  const night = timeDiff(t.sunset, t.sunrise);
  t.firstthird = t.sunset + night / 3;
  t.lastthird = t.sunset + (2 * night) / 3;
  return t;
}

function formatHM(time: number): string {
  if (isNaN(time)) return '-----';
  const rounded = fixHour(time + 0.5 / 60); // round to nearest minute
  const hours = Math.floor(rounded);
  const minutes = Math.floor((rounded - hours) * 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

const GREG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const HIJRI_MONTHS: Array<[string, string]> = [
  ['Muḥarram', 'مُحَرَّم'], ['Ṣafar', 'صَفَر'], ['Rabīʿ al-awwal', 'رَبيع الأوّل'], ['Rabīʿ al-thānī', 'رَبيع الثاني'],
  ['Jumādá al-ūlá', 'جُمادى الأولى'], ['Jumādá al-ākhirah', 'جُمادى الآخرة'], ['Rajab', 'رَجَب'], ['Shaʿbān', 'شَعْبان'],
  ['Ramaḍān', 'رَمَضان'], ['Shawwāl', 'شَوّال'], ['Dhū al-Qaʿdah', 'ذوالقعدة'], ['Dhū al-Ḥijjah', 'ذوالحجة'],
];

const hijriFormatter = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', {
  timeZone: 'UTC', day: 'numeric', month: 'numeric', year: 'numeric',
});

export function hijriFromGregorian(year: number, month: number, day: number) {
  const parts = hijriFormatter.formatToParts(new Date(Date.UTC(year, month - 1, day, 12)));
  const get = (t: string) => parseInt(parts.find((p) => p.type === t)?.value ?? '', 10);
  return { day: get('day'), month: get('month'), year: get('year') };
}

function hijriMonthLength(year: number, month: number, day: number, hDay: number): number {
  // Walk forward from the current day until the Hijri month rolls over.
  const start = Date.UTC(year, month - 1, day, 12);
  for (let i = 1; i <= 31; i++) {
    const d = new Date(start + i * 86400000);
    const h = hijriFromGregorian(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    if (h.day === 1) return hDay + i - 1;
  }
  return 30;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Build an Aladhan-shaped DailyEntry for one date, computed locally. */
export function buildLocalEntry(
  year: number,
  month: number,
  day: number,
  opts: { latitude: number; longitude: number; timeZone: string; methodId: number; school?: number },
): DailyEntry {
  const t = computeLocalTimes({ year, month, day, ...opts });
  const h = hijriFromGregorian(year, month, day);
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  const [hEn, hAr] = HIJRI_MONTHS[h.month - 1];
  const method = METHODS[opts.methodId] ?? METHODS[2];
  const gDate = `${pad2(day)}-${pad2(month)}-${year}`;

  const entry = {
    timings: {
      Fajr: formatHM(t.fajr),
      Sunrise: formatHM(t.sunrise),
      Dhuhr: formatHM(t.dhuhr),
      Asr: formatHM(t.asr),
      Sunset: formatHM(t.sunset),
      Maghrib: formatHM(t.maghrib),
      Isha: formatHM(t.isha),
      Imsak: formatHM(t.imsak),
      Midnight: formatHM(t.midnight),
      Firstthird: formatHM(t.firstthird),
      Lastthird: formatHM(t.lastthird),
    },
    date: {
      readable: `${pad2(day)} ${GREG_MONTHS[month - 1].slice(0, 3)} ${year}`,
      timestamp: String(Math.floor(Date.UTC(year, month - 1, day) / 1000)),
      gregorian: {
        date: gDate,
        format: 'DD-MM-YYYY',
        day: pad2(day),
        weekday: { en: weekday },
        month: { number: month, en: GREG_MONTHS[month - 1] },
        year: String(year),
        designation: { abbreviated: 'AD', expanded: 'Anno Domini' },
        lunarSighting: false,
      },
      hijri: {
        date: `${pad2(h.day)}-${pad2(h.month)}-${h.year}`,
        format: 'DD-MM-YYYY',
        day: String(h.day), // Aladhan sends this unpadded ("1"); callers compare against '1'
        weekday: { en: weekday, ar: '' },
        month: { number: h.month, en: hEn, ar: hAr, days: hijriMonthLength(year, month, day, h.day) },
        year: String(h.year),
        designation: { abbreviated: 'AH', expanded: 'Anno Hegirae' },
        holidays: [],
        adjustedHolidays: [],
        method: 'UMMALQURA_LOCAL',
      },
    },
    meta: {
      latitude: opts.latitude,
      longitude: opts.longitude,
      timezone: opts.timeZone,
      method: { id: opts.methodId, name: method.name },
      latitudeAdjustmentMethod: 'ANGLE_BASED',
      midnightMode: 'STANDARD',
      school: opts.school === 1 ? 'HANAFI' : 'STANDARD',
      source: 'local',
    },
  };
  return entry as unknown as DailyEntry;
}
