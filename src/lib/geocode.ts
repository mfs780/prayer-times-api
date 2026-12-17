/**
 * Address → coordinates for the local prayer-time fallback, for tenants that
 * don't send latitude/longitude in their config. Uses the free US Census
 * geocoder (no key; US addresses only). Results are cached per address for
 * the life of the function instance.
 */
const cache = new Map<string, { latitude: number; longitude: number } | null>();

export async function geocodeAddress(address: string): Promise<{ latitude: number; longitude: number } | null> {
  if (cache.has(address)) return cache.get(address) ?? null;
  try {
    const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(address)}&benchmark=Public_AR_Current&format=json`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null; // transient — don't cache
    const json = await res.json();
    const match = json?.result?.addressMatches?.[0]?.coordinates;
    const coords = match && typeof match.x === 'number' && typeof match.y === 'number'
      ? { latitude: match.y, longitude: match.x }
      : null;
    cache.set(address, coords);
    return coords;
  } catch (error) {
    console.error('[geocodeAddress] failed:', error);
    return null;
  }
}
