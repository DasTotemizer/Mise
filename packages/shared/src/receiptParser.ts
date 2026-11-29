/**
 * Turns plain OCR text from a UK supermarket receipt into draft lines.
 * Paperless-ngx returns text only, so the structure is recovered here.
 * Everything produced is a draft: the person reviews before stock changes.
 */

export interface ParsedReceiptLine {
  raw: string;
  name: string;
  quantity: number;
  price: number | null;
  discount: number | null;
  promotion: string | null;
  ocrUncertain: boolean;
}

export interface ParsedReceipt {
  retailerName: string | null;
  purchasedOn: string | null;
  total: number | null;
  lines: ParsedReceiptLine[];
}

const RETAILERS: [RegExp, string][] = [
  [/\baldi\b/i, 'Aldi'],
  [/\blidl\b/i, 'Lidl'],
  [/\btesco\b/i, 'Tesco'],
  [/\basda\b/i, 'Asda'],
  [/\bmorrisons\b/i, 'Morrisons'],
  [/\bsainsbury'?s?\b/i, "Sainsbury's"],
  [/\bwaitrose\b/i, 'Waitrose'],
  [/\bco-?op\b/i, 'Co-op'],
  [/\biceland\b/i, 'Iceland'],
  [/\bm\s?&\s?s\b|marks\s*(and|&)\s*spencer/i, 'M&S'],
];

const STOP_WORDS =
  /\b(sub-?total|total|balance|change|cash|card|visa|mastercard|debit|credit|contactless|vat|tax|auth|merchant|terminal|tel|www\.|thank|receipt|items?\s*sold|clubcard\s*points|points|aid:|pan seq|signature|refund|tender|due|amount)\b/i;
const DISCOUNT_WORDS = /\b(saving|discount|promo|offer|clubcard price|nectar price|price cut|reduced|multibuy|coupon|lidl plus|voucher|deal)\b/i;

const PRICE_AT_END = /(-?)\s*£?\s*(\d{1,4}[.,]\d{2})\s*(-)?\s*([A-Z*]{0,2})?\s*$/;

function toNumber(s: string): number {
  return Number(s.replace(',', '.'));
}

export function detectRetailer(text: string): string | null {
  const head = text.split('\n').slice(0, 15).join('\n');
  for (const [re, name] of RETAILERS) if (re.test(head)) return name;
  for (const [re, name] of RETAILERS) if (re.test(text)) return name;
  return null;
}

export function detectDate(text: string): string | null {
  const m = text.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/);
  if (!m) return null;
  let [, d, mo, y] = m;
  if (y.length === 2) y = '20' + y;
  const dd = Number(d);
  const mm = Number(mo);
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12) return null;
  return `${y}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

export function detectTotal(text: string): number | null {
  const lines = text.split('\n');
  for (const l of lines) {
    if (/\b(sub-?total)\b/i.test(l)) continue;
    if (/\b(total|balance due|to pay|amount due)\b/i.test(l)) {
      const m = l.match(/(\d{1,4}[.,]\d{2})/);
      if (m) return toNumber(m[1]);
    }
  }
  return null;
}

export function parseReceiptText(text: string): ParsedReceipt {
  const out: ParsedReceiptLine[] = [];
  const rawLines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  let pendingQty: number | null = null;
  let reachedTotal = false;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (reachedTotal) break;
    if (/^\s*(total|balance due|to pay)\b/i.test(line)) {
      reachedTotal = true;
      continue;
    }

    // "2 @ £0.45" or "2 x 0.45" on its own line applies to the next/previous item.
    const qtyOnly = line.match(/^(\d{1,3})\s*[@xX]\s*£?\s*(\d{1,4}[.,]\d{2})\s*$/);
    if (qtyOnly) {
      const q = Number(qtyOnly[1]);
      const prev = out[out.length - 1];
      if (prev && prev.quantity === 1 && prev.price !== null && Math.abs(prev.price - q * toNumber(qtyOnly[2])) < 0.02) {
        prev.quantity = q;
      } else {
        pendingQty = q;
      }
      continue;
    }

    const m = line.match(PRICE_AT_END);
    if (!m) continue;
    const negative = m[1] === '-' || m[3] === '-';
    const amount = toNumber(m[2]);
    let name = line.slice(0, m.index).trim();
    if (!name) continue;
    if (STOP_WORDS.test(name)) continue;

    if (negative || DISCOUNT_WORDS.test(name)) {
      const prev = out[out.length - 1];
      if (prev) {
        prev.discount = Math.round(((prev.discount ?? 0) + amount) * 100) / 100;
        prev.promotion = prev.promotion ?? name.slice(0, 120);
      }
      continue;
    }

    let quantity = 1;
    const leadingQty = name.match(/^(\d{1,3})\s*[xX@]?\s+(.+)$/);
    if (leadingQty && Number(leadingQty[1]) < 50) {
      quantity = Number(leadingQty[1]);
      name = leadingQty[2];
    }
    const inlineQty = name.match(/^(.*?)\s+(\d{1,3})\s*[@xX]\s*£?\s*\d{1,4}[.,]\d{2}$/);
    if (inlineQty) {
      name = inlineQty[1];
      quantity = Number(inlineQty[2]);
    }
    if (pendingQty) {
      quantity = pendingQty;
      pendingQty = null;
    }

    const letters = name.replace(/[^a-zA-Z]/g, '').length;
    const weird = name.replace(/[a-zA-Z0-9\s&'%.\-/]/g, '').length;
    const ocrUncertain = letters < 3 || weird > 2 || /\d{5,}/.test(name);

    out.push({
      raw: line,
      name: tidyName(name),
      quantity,
      price: amount,
      discount: null,
      promotion: null,
      ocrUncertain,
    });
  }

  return {
    retailerName: detectRetailer(text),
    purchasedOn: detectDate(text),
    total: detectTotal(text),
    lines: out,
  };
}

function tidyName(s: string): string {
  return s
    .replace(/\s{2,}/g, ' ')
    .replace(/^[*#]+/, '')
    .trim()
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Simple token-overlap similarity between a receipt name and a product name, 0..1. */
export function nameSimilarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  let hit = 0;
  for (const x of ta) {
    if (tb.some((y) => y === x || (x.length >= 3 && y.startsWith(x)) || (y.length >= 3 && x.startsWith(y)))) hit++;
  }
  return hit / Math.max(ta.length, tb.length);
}

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !/^\d+(g|kg|ml|l)?$/.test(t));
}
