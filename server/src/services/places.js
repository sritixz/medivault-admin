// Nearby healthcare discovery (doc M15) using Google Places API (New), or mock data for development.
// Results are third-party data and are labelled as such; they are not medically verified.
import { config } from '../config/env.js';
import { HttpError } from '../lib/http.js';

export const NEARBY_CATEGORIES = {
  hospitals: { label: 'Hospitals', types: ['hospital'], tone: 'mint', display: 'Hospital' },
  doctors: { label: 'Doctors', types: ['doctor'], tone: 'blue', display: 'Doctor / Clinic' },
  pharmacies: { label: 'Pharmacies', types: ['pharmacy', 'drugstore'], tone: 'cream', display: 'Pharmacy' },
  labs: { label: 'Labs', types: ['medical_lab'], tone: 'peach', display: 'Diagnostic Lab' },
  dental: { label: 'Dental clinics', types: ['dental_clinic', 'dentist'], tone: 'lilac', display: 'Dental Clinic' },
  emergency: { label: 'Emergency', types: ['hospital'], tone: 'pink', display: 'Emergency', textQuery: '24 hour emergency hospital' },
  physiotherapy: { label: 'Physiotherapy', types: ['physiotherapist'], tone: 'teal', display: 'Physiotherapy' },
};

export const PLACES_DISCLAIMER =
  'Listings come from Google Maps and partner data. They are third-party information, may change, and are not medically verified by MediVault.';

const FIELDS = [
  'id',
  'displayName',
  'formattedAddress',
  'shortFormattedAddress',
  'location',
  'nationalPhoneNumber',
  'internationalPhoneNumber',
  'rating',
  'userRatingCount',
  'currentOpeningHours.openNow',
  'googleMapsUri',
  'types',
  'primaryType',
  'primaryTypeDisplayName',
  'businessStatus',
];

function haversineM(a, b) {
  const R = 6371000;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

function categoryOf(types = []) {
  for (const [key, c] of Object.entries(NEARBY_CATEGORIES)) {
    if (key !== 'emergency' && c.types.some((t) => types.includes(t))) return key;
  }
  return 'doctors';
}

export function formatDistance(m) {
  if (m == null) return '';
  return m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`;
}

function shape(p, origin, forcedCategory) {
  const cat = forcedCategory && forcedCategory !== 'all' ? forcedCategory : categoryOf(p.types);
  const c = NEARBY_CATEGORIES[cat];
  const location = p.location ? { lat: p.location.latitude, lng: p.location.longitude } : null;
  const distanceMeters = origin && location ? haversineM(origin, location) : null;
  const openNow = p.currentOpeningHours?.openNow;
  const phone = p.internationalPhoneNumber || p.nationalPhoneNumber || '';
  return {
    id: p.id,
    placeId: p.id,
    name: p.displayName?.text || 'Unnamed place',
    category: cat,
    // App card subtitle, e.g. "Hospital · Open now"
    type: [p.primaryTypeDisplayName?.text || c.display, openNow === true ? 'Open now' : openNow === false ? 'Closed now' : '']
      .filter(Boolean)
      .join(' · '),
    distance: formatDistance(distanceMeters),
    distanceMeters,
    rating: p.rating ?? null,
    ratingCount: p.userRatingCount ?? 0,
    address: p.shortFormattedAddress || p.formattedAddress || '',
    phone,
    callUri: phone ? `tel:${phone.replace(/[^\d+]/g, '')}` : '',
    openNow: openNow ?? null,
    location,
    googleMapsUri: p.googleMapsUri || '',
    directionsUrl: location
      ? `https://www.google.com/maps/dir/?api=1&destination=${location.lat},${location.lng}&destination_place_id=${encodeURIComponent(p.id)}`
      : '',
    businessStatus: p.businessStatus || '',
    tone: c.tone,
    source: 'google_places',
  };
}

async function google(path, body, fieldPrefix = 'places.') {
  if (!config.places.apiKey) throw new HttpError(503, 'Nearby search is not configured (GOOGLE_MAPS_API_KEY).');
  const res = await fetch(`https://places.googleapis.com/v1/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': config.places.apiKey,
      'X-Goog-FieldMask': FIELDS.map((f) => fieldPrefix + f).join(','),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(502, `Places API error: ${json.error?.message || res.status}`);
  return json;
}

// ---- mock -------------------------------------------------------------------------

function mockPlaces(origin) {
  const o = origin || { lat: 12.9716, lng: 77.5946 };
  const mk = (id, name, types, primary, dLat, dLng, rating, address, phone, openNow = true) => ({
    id,
    displayName: { text: name },
    primaryTypeDisplayName: { text: primary },
    types,
    location: { latitude: o.lat + dLat, longitude: o.lng + dLng },
    rating,
    userRatingCount: 120,
    shortFormattedAddress: address,
    internationalPhoneNumber: phone,
    currentOpeningHours: { openNow },
    googleMapsUri: `https://maps.google.com/?cid=${id}`,
    businessStatus: 'OPERATIONAL',
  });
  return [
    mk('mock-hospital-1', 'City General Hospital', ['hospital'], 'Hospital · 24x7 Emergency', 0.006, 0.004, 4.5, 'MG Road, Indiranagar', '+91 80 4000 1000'),
    mk('mock-pharmacy-1', 'Apollo Pharmacy', ['pharmacy'], 'Pharmacy', 0.003, -0.002, 4.3, '100 Feet Road, Indiranagar', '+91 80 4000 2000'),
    mk('mock-doctor-1', 'Dr. Ananya Roy Clinic', ['doctor'], 'General Physician', -0.004, 0.006, 4.8, 'Greenview Medical Centre', '+91 80 4000 3000'),
    mk('mock-lab-1', 'City Imaging & Diagnostics', ['medical_lab'], 'Diagnostic Lab', 0.01, 0.009, 4.4, 'CMH Road, Indiranagar', '+91 80 4000 4000'),
    mk('mock-dental-1', 'Smile Dental Studio', ['dental_clinic', 'dentist'], 'Dental Clinic', -0.008, -0.005, 4.6, 'Double Road, Indiranagar', '+91 80 4000 5000', false),
  ];
}

// ---- public API -------------------------------------------------------------------

/**
 * Search near a point. category: key of NEARBY_CATEGORIES or "all"; q: optional keyword.
 * Returns shaped results sorted by distance.
 */
export async function searchNearby({ lat, lng, category = 'all', q = '', radiusM }) {
  const origin = lat != null && lng != null ? { lat, lng } : null;
  const radius = Math.min(radiusM || config.places.defaultRadiusM, 50000);
  const cat = NEARBY_CATEGORIES[category];

  let raw;
  if (config.places.driver !== 'google') {
    raw = mockPlaces(origin).filter((p) => {
      const inCat = category === 'all' || (cat && cat.types.some((t) => p.types.includes(t)));
      const kw = !q || p.displayName.text.toLowerCase().includes(q.toLowerCase());
      return inCat && kw;
    });
  } else if (q || cat?.textQuery || !origin) {
    const textQuery = [q, cat?.textQuery || (cat ? cat.label : 'hospital clinic pharmacy')].filter(Boolean).join(' ');
    const body = { textQuery, pageSize: 20, regionCode: config.places.region };
    if (cat && !cat.textQuery) body.includedType = cat.types[0];
    if (origin) body.locationBias = { circle: { center: { latitude: lat, longitude: lng }, radius } };
    raw = (await google('places:searchText', body)).places || [];
  } else {
    const includedTypes = category === 'all'
      ? [...new Set(Object.values(NEARBY_CATEGORIES).flatMap((c) => c.types))]
      : cat.types;
    raw = (
      await google('places:searchNearby', {
        includedTypes,
        maxResultCount: 20,
        rankPreference: 'DISTANCE',
        regionCode: config.places.region,
        locationRestriction: { circle: { center: { latitude: lat, longitude: lng }, radius } },
      })
    ).places || [];
  }
  const results = raw.map((p) => shape(p, origin, category === 'emergency' ? 'emergency' : undefined));
  results.sort((a, b) => (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity));
  return results;
}

export async function placeDetails(placeId, origin) {
  if (config.places.driver !== 'google') {
    const p = mockPlaces(origin).find((x) => x.id === placeId);
    if (!p) throw new HttpError(404, 'Place not found.');
    return shape(p, origin);
  }
  const p = await google(`places/${encodeURIComponent(placeId)}`, null, '');
  return shape(p, origin);
}

/** Turns a typed address/area into coordinates (manual location). */
export async function geocode(address) {
  if (config.places.driver !== 'google') {
    return { lat: 12.9716, lng: 77.5946, formattedAddress: `${address} (mock location)` };
  }
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&region=${config.places.region}&key=${encodeURIComponent(config.places.apiKey)}`;
  const json = await (await fetch(url)).json();
  const hit = json.results?.[0];
  if (!hit) throw new HttpError(404, 'Could not find that location.');
  return { lat: hit.geometry.location.lat, lng: hit.geometry.location.lng, formattedAddress: hit.formatted_address };
}
