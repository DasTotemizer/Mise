import { config } from '../config.js';

export interface BarcodeLookup {
  found: boolean;
  name?: string;
  brand?: string | null;
  imageUrl?: string | null;
  packSize?: number | null;
  packUnit?: string | null;
  category?: string | null;
  /** 0..1, how complete the record is. Below 0.6 the UI asks for review. */
  confidence: number;
  attribution: string;
  error?: string;
}

/**
 * Open Food Facts product lookup. Limits (checked 29 Nov 2026): 15 product
 * reads per minute per IP; a custom User-Agent is required. Data is ODbL,
 * images CC BY-SA, so cached products keep the attribution.
 */
let recent: number[] = [];
const USER_AGENT = `Mise/${config.appVersion} (self-hosted household kitchen app)`;

export async function lookupOpenFoodFacts(code: string, fetchImpl: typeof fetch = fetch): Promise<BarcodeLookup> {
  const attribution = 'Data from Open Food Facts (ODbL)';
  const now = Date.now();
  recent = recent.filter((t) => now - t < 60000);
  if (recent.length >= 12) return { found: false, confidence: 0, attribution, error: 'Lookup limit reached; try again in a minute or enter it manually' };
  recent.push(now);
  const url = `${config.offBaseUrl}/api/v2/product/${encodeURIComponent(code)}.json?fields=product_name,product_name_en,generic_name,brands,image_front_url,image_url,quantity,product_quantity,product_quantity_unit,categories_tags,countries_tags`;
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8000) });
  } catch {
    return { found: false, confidence: 0, attribution, error: 'Open Food Facts could not be reached' };
  }
  if (res.status === 404) return { found: false, confidence: 0, attribution };
  if (!res.ok) return { found: false, confidence: 0, attribution, error: `Open Food Facts returned ${res.status}` };
  const body = (await res.json()) as { status?: number; product?: Record<string, unknown> };
  const p = body.product;
  if (!p || body.status === 0) return { found: false, confidence: 0, attribution };
  const name = String(p.product_name_en || p.product_name || p.generic_name || '').trim();
  const brand = String(p.brands ?? '').split(',')[0].trim() || null;
  let packSize: number | null = p.product_quantity ? Number(p.product_quantity) : null;
  let packUnit: string | null = p.product_quantity_unit ? String(p.product_quantity_unit).toLowerCase() : null;
  if (!packSize && typeof p.quantity === 'string') {
    const m = p.quantity.match(/([\d.,]+)\s*(kg|g|ml|cl|l)\b/i);
    if (m) {
      packSize = Number(m[1].replace(',', '.'));
      packUnit = m[2].toLowerCase();
    }
  }
  if (packSize && !packUnit) packUnit = 'g';
  const cats = Array.isArray(p.categories_tags) ? (p.categories_tags as string[]) : [];
  const category = cats.length ? cats[cats.length - 1].replace(/^[a-z]{2}:/, '').replace(/-/g, ' ') : null;
  const countries = Array.isArray(p.countries_tags) ? (p.countries_tags as string[]) : [];
  let confidence = 0;
  if (name) confidence += 0.5;
  if (brand) confidence += 0.15;
  if (packSize) confidence += 0.15;
  if (p.image_front_url || p.image_url) confidence += 0.1;
  if (countries.includes('en:united-kingdom')) confidence += 0.1;
  return {
    found: !!name,
    name: name || undefined,
    brand,
    imageUrl: (p.image_front_url as string) || (p.image_url as string) || null,
    packSize,
    packUnit,
    category,
    confidence: Math.min(1, confidence),
    attribution,
  };
}
