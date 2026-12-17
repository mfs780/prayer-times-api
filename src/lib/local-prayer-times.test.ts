import { describe, test, expect, jest } from '@jest/globals';
import { buildLocalEntry } from '@/lib/local-prayer-times';
import { getPrayerTimesAPI, isRamadan } from '@/utils/prayer-times';

const ICCF = { latitude: 36.852003, longitude: -119.746416, timeZone: 'America/Los_Angeles', methodId: 2 };

describe('local prayer-time fallback', () => {
  test('matches Aladhan ISNA output for ICCF on 17 Dec 2026', () => {
    // Values from api.aladhan.com/v1/timingsByAddress/17-12-2026 (method=2)
    const e = buildLocalEntry(2026, 12, 17, ICCF);
    expect(e.timings).toMatchObject({
      Fajr: '05:49', Sunrise: '07:06', Dhuhr: '11:55', Asr: '14:27',
      Sunset: '16:45', Maghrib: '16:45', Isha: '18:02', Imsak: '05:39', Midnight: '23:55',
    });
    expect(e.date.gregorian.date).toBe('17-12-2026');
    expect(e.date.hijri.month.number).toBe(7);
    expect(e.date.hijri.day).toBe('8');
  });

  test('handles DST days (summer) and the Hijri Ramadan boundary', () => {
    // 1 Jul 2025 (PDT) per Aladhan: Fajr 04:14, Sunrise 05:44, Dhuhr 13:03, Maghrib 20:22, Isha 21:51
    const summer = buildLocalEntry(2025, 7, 1, ICCF);
    expect(summer.timings).toMatchObject({
      Fajr: '04:14', Sunrise: '05:44', Dhuhr: '13:03', Maghrib: '20:22', Isha: '21:51',
    });

    expect(isRamadan(buildLocalEntry(2026, 2, 17, ICCF).date.hijri)).toBe(false);
    const first = buildLocalEntry(2026, 2, 18, ICCF);
    expect(isRamadan(first.date.hijri)).toBe(true);
    expect(first.date.hijri.day).toBe('1');
    expect(isRamadan(buildLocalEntry(2026, 3, 20, ICCF).date.hijri)).toBe(false);
  });

  test('getPrayerTimesAPI falls back to local calculation when Aladhan returns 500', async () => {
    const original = global.fetch;
    global.fetch = jest.fn(async () => ({ ok: false, status: 500, statusText: 'Server Error' })) as unknown as typeof fetch;
    try {
      const result = await getPrayerTimesAPI('01-12-2026', '31-12-2026', {
        address: '2111 E Nees Ave, Fresno, CA 93720',
        methodId: 2,
        timezone: 'America/Los_Angeles',
        latitude: ICCF.latitude,
        longitude: ICCF.longitude,
      });
      expect(result?.code).toBe(200);
      expect(result?.data).toHaveLength(31);
      expect(result?.data[0].date.gregorian.date).toBe('01-12-2026');
      expect(result?.data[16].timings.Fajr).toBe('05:49');
    } finally {
      global.fetch = original;
    }
  });
});
