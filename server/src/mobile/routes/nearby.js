// M15 Nearby healthcare discovery (Google Places) + admin-curated providers.
import express from 'express';
import { z } from 'zod';
import { Provider } from '../../models/Provider.js';
import { SupportTicket } from '../../models/SupportTicket.js';
import { ah, parse, badRequest, notFound, shortCode, ciRegex } from '../../lib/http.js';
import { searchNearby, placeDetails, geocode, NEARBY_CATEGORIES, PLACES_DISCLAIMER } from '../../services/places.js';
import { getPlatformConfig, visibleNearbyCategories } from '../../services/platformConfig.js';

const router = express.Router();

// Admin provider categories -> app nearby categories.
const CURATED_MAP = {
  hospitals: ['Hospital', '24/7 Emergency'],
  emergency: ['24/7 Emergency', 'Hospital'],
  doctors: ['General Clinic'],
  pharmacies: ['Pharmacy'],
  labs: ['Diagnostic Centre'],
  dental: ['Dental Clinic'],
};

const querySchema = z.object({
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  address: z.string().max(200).optional(),
  category: z.enum(['all', ...Object.keys(NEARBY_CATEGORIES)]).optional().default('all'),
  q: z.string().max(100).optional().default(''),
  radius: z.coerce.number().int().min(200).max(50000).optional(),
});

router.get(
  '/categories',
  ah(async (req, res) => res.json({ categories: await visibleNearbyCategories(), disclaimer: PLACES_DISCLAIMER }))
);

/** GET /nearby?lat=&lng=&category=&q=&radius=  (or ?address= for a manually typed location) */
router.get(
  '/',
  ah(async (req, res) => {
    const q = parse(querySchema, req.query);
    let { lat, lng } = q;
    let resolvedLocation = null;
    if ((lat == null || lng == null) && q.address) {
      resolvedLocation = await geocode(q.address);
      lat = resolvedLocation.lat;
      lng = resolvedLocation.lng;
    }
    if ((lat == null || lng == null) && !q.q) throw badRequest('Send lat/lng, an address, or a search keyword.');
    const cfg = (await getPlatformConfig()).nearby;
    const results = await searchNearby({ lat, lng, category: q.category, q: q.q, radiusM: q.radius || cfg.defaultRadiusKm * 1000 });

    const curatedFilter = { verified: true };
    if (q.category !== 'all' && CURATED_MAP[q.category]) curatedFilter.category = { $in: CURATED_MAP[q.category] };
    if (q.q) curatedFilter.name = ciRegex(q.q);
    const curated = cfg.showCurated && cfg.curatedLimit > 0 ? await Provider.find(curatedFilter).limit(cfg.curatedLimit).lean() : [];

    res.json({
      location: lat != null ? { lat, lng, ...(resolvedLocation ? { formattedAddress: resolvedLocation.formattedAddress } : {}) } : null,
      category: q.category,
      results,
      curated: curated.map((p) => ({
        id: String(p._id),
        name: p.name,
        type: p.category,
        address: p.address,
        phone: p.phone,
        hours: p.hours,
        verified: p.verified,
        callUri: `tel:${p.phone.replace(/[^\d+]/g, '')}`,
        source: 'medivault_curated',
      })),
      disclaimer: PLACES_DISCLAIMER,
    });
  })
);

router.get(
  '/geocode',
  ah(async (req, res) => {
    const { address } = parse(z.object({ address: z.string().min(2).max(200) }), req.query);
    res.json({ location: await geocode(address) });
  })
);

router.get(
  '/places/:placeId',
  ah(async (req, res) => {
    if (!/^[\w-]{3,300}$/.test(req.params.placeId)) throw notFound('Place');
    const lat = req.query.lat != null ? Number(req.query.lat) : null;
    const lng = req.query.lng != null ? Number(req.query.lng) : null;
    const place = await placeDetails(req.params.placeId, lat != null && lng != null ? { lat, lng } : null);
    res.json({ place, disclaimer: PLACES_DISCLAIMER });
  })
);

/** POST /nearby/report — report wrong details (phone, hours, closed) for a listing. */
router.post(
  '/report',
  ah(async (req, res) => {
    const body = parse(
      z
        .object({
          providerId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
          placeId: z.string().max(300).optional(),
          placeName: z.string().max(160).optional(),
          message: z.string().trim().min(3).max(1000),
          suggestedPhone: z.string().max(30).optional(),
        })
        .refine((b) => b.providerId || b.placeId, 'providerId or placeId is required'),
      req.body
    );
    if (body.providerId) {
      const p = await Provider.findById(body.providerId);
      if (!p) throw notFound('Provider');
      p.reportedUpdate = { hasReport: true, message: body.message, suggestedPhone: body.suggestedPhone || '' };
      await p.save();
    } else {
      await SupportTicket.create({
        caseCode: shortCode('CASE'),
        userId: req.user._id,
        source: 'app',
        customerName: req.user.name,
        subject: `Listing correction: ${body.placeName || body.placeId}`,
        description: `${body.message}${body.suggestedPhone ? `\nSuggested phone: ${body.suggestedPhone}` : ''}\nGoogle place id: ${body.placeId}`,
        category: 'Provider Info',
        priority: 'Low',
      });
    }
    res.status(201).json({ ok: true, message: 'Thanks. Our team will review the listing.' });
  })
);

export default router;
