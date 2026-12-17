import { jsPDF } from 'jspdf';
import type { Product } from '../types.ts';
import { formatPakistanShortDate, getPakistanDateParts } from './pakistanTime.ts';

export interface RateListEntry {
  index: number;
  id: string;
  name: string;
  englishName: string;
  urduName: string;
  rateLabel: string;
  price: number;
  unit: 'KG' | 'Item';
}

export interface RateListMeasuredRow {
  entry: RateListEntry;
  englishLines: string[];
  urduLines: string[];
  heightMm: number;
}

export interface RateListPageLayout {
  pageNumber: number;
  totalPages: number;
  leftColumn: RateListEntry[];
  rightColumn: RateListEntry[];
  leftRows: RateListMeasuredRow[];
  rightRows: RateListMeasuredRow[];
  rowHeightMm: number;
  fontSizePt: number;
}

export interface RateListLayoutPlan {
  shopName: string;
  effectiveDateLabel: string;
  totalProducts: number;
  exceedsSinglePage: boolean;
  singlePageMaxItems: number;
  fontSizePt: number;
  urduFontSizePt: number;
  pages: RateListPageLayout[];
}

const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;
const MARGIN_X_MM = 7.5;
const HEADER_BOTTOM_MM = 24;
const TABLE_HEADER_H_MM = 9.5;
const FOOTER_TOP_MM = 287;
const BODY_TOP_MM = HEADER_BOTTOM_MM + TABLE_HEADER_H_MM;
const BODY_AVAILABLE_H_MM = FOOTER_TOP_MM - BODY_TOP_MM - 2; // 251.5 mm usable height per page

const GROUP_GAP_MM = 5;
const GROUP_WIDTH_MM = (A4_WIDTH_MM - MARGIN_X_MM * 2 - GROUP_GAP_MM) / 2; // 95 mm per group
const RATE_COL_W_MM = 35; // Fits Rs. XX,XXX at >=18pt cleanly inside bordered box
const NAME_COL_W_MM = GROUP_WIDTH_MM - RATE_COL_W_MM; // 60 mm for English & Urdu names
const NAME_PAD_X_MM = 2.4;
const RATE_PAD_X_MM = 2.0;
const NAME_TEXT_MAX_W_MM = NAME_COL_W_MM - NAME_PAD_X_MM * 2; // 58.2 mm

// Strict >= 18pt typography requirement (1pt = 0.352778mm)
const PT_TO_MM = 25.4 / 72;
export const MIN_RATE_LIST_FONT_PT = 18;
export const RATE_LIST_URDU_FONT_PT = 18.5;
const RATE_LIST_PRICE_PT = 18;
const RATE_LIST_UNIT_PT = 13;

const EN_LINE_HEIGHT_MM = 7.2; // Comfortable leading for 18pt bold sans
const UR_LINE_HEIGHT_MM = 8.8; // Generous leading for 18.5pt Nastaliq/Naskh ascenders & descenders
const ROW_PAD_TOP_MM = 2.3;
const ROW_PAD_BOTTOM_MM = 2.4;
const BILINGUAL_GAP_MM = 1.6;
const PRICE_BLOCK_HEIGHT_MM = 11.8; // Rs. X,XXX (18pt) + / Unit (13pt)
const MIN_ROW_HEIGHT_MM = Math.ceil((ROW_PAD_TOP_MM + PRICE_BLOCK_HEIGHT_MM + ROW_PAD_BOTTOM_MM) * 10) / 10; // 16.5 mm

const LEGIBLE_MAX_ROWS_PER_COL = Math.floor(BODY_AVAILABLE_H_MM / MIN_ROW_HEIGHT_MM); // 15 rows/col
export const SINGLE_PAGE_LEGIBLE_CAPACITY = LEGIBLE_MAX_ROWS_PER_COL * 2; // 30 single-language items on 1 A4 page

const RTL_SCRIPT_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LATIN_LETTER_RE = /[A-Za-z]/;
const NON_LATIN1_RE = /[^\u0000-\u00FF]/;
const URDU_UNIT_HINT_RE = /^(?:کلو|گرام|لیٹر|پاؤ|عدد|پیک|ڈبہ|درجن|بوری)/;

// Pure black & white monochrome palette
const BW_BLACK_HEX = '#000000';
const BW_WHITE_HEX = '#ffffff';

function containsRtlText(text: string): boolean {
  return RTL_SCRIPT_RE.test(String(text || ''));
}

function hasNonLatin1Characters(plan: RateListLayoutPlan): boolean {
  if (NON_LATIN1_RE.test(plan.shopName)) return true;
  for (const page of plan.pages) {
    for (const entry of [...page.leftColumn, ...page.rightColumn]) {
      if (
        NON_LATIN1_RE.test(entry.name) ||
        NON_LATIN1_RE.test(entry.englishName) ||
        NON_LATIN1_RE.test(entry.urduName) ||
        NON_LATIN1_RE.test(entry.rateLabel)
      ) {
        return true;
      }
    }
  }
  return false;
}

function cleanBilingualSegment(segment: string): string {
  let s = String(segment || '').trim();
  s = s.replace(/^[\s\-–—|/·:]+|[\s\-–—|/·:]+$/g, '').trim();
  if (
    (s.startsWith('(') && s.endsWith(')')) ||
    (s.startsWith('[') && s.endsWith(']'))
  ) {
    const inner = s.slice(1, -1).trim();
    if (inner) s = inner;
  }
  return s.trim();
}

/**
 * Separates mixed English + Urdu product names cleanly without dropping or truncating words.
 * Supports newlines, punctuation separators (/, -, |, —, brackets), and space-separated bilingual names.
 */
export function splitEnglishAndUrduName(
  rawName: string,
  explicitUrdu?: string
): { englishName: string; urduName: string } {
  const cleanName = String(rawName || '').trim();
  const extraUrdu = String(explicitUrdu || '').trim();
  if (!cleanName && !extraUrdu) {
    return { englishName: '', urduName: '' };
  }

  const hasLatin = LATIN_LETTER_RE.test(cleanName);
  const hasRtl = RTL_SCRIPT_RE.test(cleanName);

  if (extraUrdu && !hasRtl) {
    return { englishName: cleanName, urduName: extraUrdu };
  }

  if (!hasRtl) {
    return { englishName: cleanName, urduName: '' };
  }
  if (!hasLatin) {
    return { englishName: '', urduName: cleanName };
  }

  // 1. Check newline or explicit delimiter split where one half is English and the other is Urdu
  const delimiterPatterns = [
    /\r?\n+/,
    /\s*[|—–]\s*/,
    /\s+\/\s+/,
    /\s+-\s+/,
  ];
  for (const pattern of delimiterPatterns) {
    const parts = cleanName
      .split(pattern)
      .map((part) => cleanBilingualSegment(part))
      .filter(Boolean);
    if (parts.length >= 2) {
      const enParts = parts.filter((p) => LATIN_LETTER_RE.test(p) && !RTL_SCRIPT_RE.test(p));
      const urParts = parts.filter((p) => RTL_SCRIPT_RE.test(p) && !LATIN_LETTER_RE.test(p));
      if (enParts.length > 0 && urParts.length > 0 && enParts.length + urParts.length === parts.length) {
        return {
          englishName: enParts.join(' · '),
          urduName: urParts.join(' · '),
        };
      }
    }
  }

  // 2. Check trailing/leading parenthetical bilingual form: "English (اردو)" or "اردو (English)"
  const parenMatch = cleanName.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
  if (parenMatch) {
    const main = cleanBilingualSegment(parenMatch[1]);
    const inside = cleanBilingualSegment(parenMatch[2]);
    if (LATIN_LETTER_RE.test(main) && !RTL_SCRIPT_RE.test(main) && RTL_SCRIPT_RE.test(inside) && !LATIN_LETTER_RE.test(inside)) {
      return { englishName: main, urduName: inside };
    }
    if (RTL_SCRIPT_RE.test(main) && !LATIN_LETTER_RE.test(main) && LATIN_LETTER_RE.test(inside) && !RTL_SCRIPT_RE.test(inside)) {
      return { englishName: inside, urduName: main };
    }
  }

  // 3. Token-level split for space-separated mixed script strings (e.g. "Basmati Rice 5KG باسمتی چاول 5 کلو")
  const tokens = cleanName.split(/\s+/).filter(Boolean);
  const scripts: ('en' | 'ur' | 'sep' | 'neutral')[] = tokens.map((tok) => {
    if (RTL_SCRIPT_RE.test(tok)) return 'ur';
    if (LATIN_LETTER_RE.test(tok)) return 'en';
    if (/^[-–—/|·:]+$/.test(tok)) return 'sep';
    return 'neutral';
  });

  const enTokens: string[] = [];
  const urTokens: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const kind = scripts[i];
    if (kind === 'sep') continue;
    if (kind === 'en') {
      enTokens.push(tok);
      continue;
    }
    if (kind === 'ur') {
      urTokens.push(tok);
      continue;
    }

    // Assign neutral token (numbers/parenthetical numbers/punctuation) to the matching script run
    let leftKind: 'en' | 'ur' | null = null;
    for (let l = i - 1; l >= 0; l -= 1) {
      if (scripts[l] === 'en' || scripts[l] === 'ur') {
        leftKind = scripts[l] as 'en' | 'ur';
        break;
      }
      if (scripts[l] === 'sep') break;
    }

    let rightKind: 'en' | 'ur' | null = null;
    let rightTok = '';
    for (let r = i + 1; r < tokens.length; r += 1) {
      if (scripts[r] === 'en' || scripts[r] === 'ur') {
        rightKind = scripts[r] as 'en' | 'ur';
        rightTok = tokens[r];
        break;
      }
      if (scripts[r] === 'sep') break;
    }

    if (leftKind && leftKind === rightKind) {
      if (leftKind === 'ur') urTokens.push(tok);
      else enTokens.push(tok);
    } else if (!leftKind && rightKind) {
      if (rightKind === 'ur') urTokens.push(tok);
      else enTokens.push(tok);
    } else if (leftKind && !rightKind) {
      if (leftKind === 'ur') urTokens.push(tok);
      else enTokens.push(tok);
    } else if (rightKind === 'ur' && URDU_UNIT_HINT_RE.test(rightTok)) {
      urTokens.push(tok);
    } else if (leftKind === 'ur') {
      urTokens.push(tok);
    } else {
      enTokens.push(tok);
    }
  }

  return {
    englishName: cleanBilingualSegment(enTokens.join(' ')),
    urduName: cleanBilingualSegment(urTokens.join(' ')),
  };
}

/**
 * Extracts customer-facing selling prices ONLY. Never exposes purchase costs, profit margins,
 * or stock quantities. Preserves all active product names, scripts, and prices verbatim.
 */
export function buildCustomerRateListEntries(products: Product[]): RateListEntry[] {
  const active = (Array.isArray(products) ? products : [])
    .filter(
      (p) =>
        p &&
        typeof p === 'object' &&
        String(p.name || '').trim().length > 0 &&
        Number(p.price) > 0
    )
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
        a.id.localeCompare(b.id)
    );

  return active.map((p, idx) => {
    const unit: 'KG' | 'Item' = p.type === 'loose' ? 'KG' : 'Item';
    const price = Math.round(Number(p.price));
    const rawName = String(p.name).trim();
    const rawExtraUrdu = (p as Product & { urduName?: string; nameUr?: string }).urduName
      || (p as Product & { nameUr?: string }).nameUr;
    const { englishName, urduName } = splitEnglishAndUrduName(rawName, rawExtraUrdu);

    return {
      index: idx + 1,
      id: p.id,
      name: rawName,
      englishName,
      urduName,
      price,
      unit,
      rateLabel: `Rs. ${price.toLocaleString('en-US')} / ${unit}`,
    };
  });
}

/**
 * Wraps text at word boundaries (or character boundaries for single unbroken words)
 * WITHOUT ever truncating or inserting "..." ellipses.
 */
function wrapTextPreservingAll(
  text: string,
  maxWidth: number,
  measureWidth: (candidate: string) => number
): string[] {
  const clean = String(text || '').trim();
  if (!clean) return [];

  if (measureWidth(clean) <= maxWidth) {
    return [clean];
  }

  const words = clean.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (measureWidth(candidate) <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
      }
      if (measureWidth(word) <= maxWidth) {
        current = word;
      } else {
        // Hard-break an extra-long unbroken token cleanly across lines without dropping characters
        let chunk = '';
        for (const ch of Array.from(word)) {
          if (measureWidth(chunk + ch) <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      }
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines;
}

interface TextMeasurer {
  measureEnglishWidthMm: (text: string) => number;
  measureUrduWidthMm: (text: string) => number;
}

function createTextMeasurer(): TextMeasurer {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const pxPerMm = 10;
      const enPx = Math.round(MIN_RATE_LIST_FONT_PT * PT_TO_MM * pxPerMm);
      const urPx = Math.round(RATE_LIST_URDU_FONT_PT * PT_TO_MM * pxPerMm);
      return {
        measureEnglishWidthMm: (text: string) => {
          ctx.font = `700 ${enPx}px "Plus Jakarta Sans", Arial, sans-serif`;
          return ctx.measureText(text).width / pxPerMm;
        },
        measureUrduWidthMm: (text: string) => {
          ctx.font = `600 ${urPx}px "Noto Naskh Arabic", "Noto Nastaliq Urdu", "Noto Sans Arabic", Tahoma, Arial, sans-serif`;
          return ctx.measureText(text).width / pxPerMm;
        },
      };
    }
  }

  // Headless / Node deterministic measurement using jsPDF Type1 width + conservative RTL heuristic
  const probeDoc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  probeDoc.setFont('helvetica', 'bold');
  probeDoc.setFontSize(MIN_RATE_LIST_FONT_PT);

  return {
    measureEnglishWidthMm: (text: string) => probeDoc.getTextWidth(text),
    measureUrduWidthMm: (text: string) => {
      let widthMm = 0;
      const basePtMm = RATE_LIST_URDU_FONT_PT * PT_TO_MM;
      for (const ch of Array.from(text)) {
        widthMm += ch === ' ' ? basePtMm * 0.28 : basePtMm * 0.44;
      }
      return widthMm;
    },
  };
}

function measureEntryRow(entry: RateListEntry, measurer: TextMeasurer): RateListMeasuredRow {
  const englishLines = entry.englishName
    ? wrapTextPreservingAll(entry.englishName, NAME_TEXT_MAX_W_MM, measurer.measureEnglishWidthMm)
    : [];
  const urduLines = entry.urduName
    ? wrapTextPreservingAll(entry.urduName, NAME_TEXT_MAX_W_MM, measurer.measureUrduWidthMm)
    : [];

  let nameContentH = 0;
  if (englishLines.length > 0) {
    nameContentH += englishLines.length * EN_LINE_HEIGHT_MM;
  }
  if (englishLines.length > 0 && urduLines.length > 0) {
    nameContentH += BILINGUAL_GAP_MM;
  }
  if (urduLines.length > 0) {
    nameContentH += urduLines.length * UR_LINE_HEIGHT_MM;
  }

  const contentH = Math.max(nameContentH, PRICE_BLOCK_HEIGHT_MM);
  const heightMm = Math.max(
    MIN_ROW_HEIGHT_MM,
    Math.ceil((ROW_PAD_TOP_MM + contentH + ROW_PAD_BOTTOM_MM) * 10) / 10
  );

  return {
    entry,
    englishLines,
    urduLines,
    heightMm,
  };
}

/**
 * Builds a strict black-and-white A4 portrait layout (>=18pt fonts, 2 side-by-side groups per page)
 * that wraps English (top) + Urdu (bottom, RTL) without truncation and paginates automatically across
 * as many A4 pages as needed.
 */
export function buildRateListLayoutPlan(params: {
  products: Product[];
  shopName?: string;
  nowMs?: number;
}): RateListLayoutPlan {
  const entries = buildCustomerRateListEntries(params.products);
  const displayShop = String(params.shopName || '').trim() || 'KHATAPOS STORE';
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
  const effectiveDateLabel =
    formatPakistanShortDate(nowIso) || getPakistanDateParts(params.nowMs ?? Date.now()).dateKey;

  if (entries.length === 0) {
    return {
      shopName: displayShop,
      effectiveDateLabel,
      totalProducts: 0,
      exceedsSinglePage: false,
      singlePageMaxItems: SINGLE_PAGE_LEGIBLE_CAPACITY,
      fontSizePt: MIN_RATE_LIST_FONT_PT,
      urduFontSizePt: RATE_LIST_URDU_FONT_PT,
      pages: [
        {
          pageNumber: 1,
          totalPages: 1,
          leftColumn: [],
          rightColumn: [],
          leftRows: [],
          rightRows: [],
          rowHeightMm: MIN_ROW_HEIGHT_MM,
          fontSizePt: MIN_RATE_LIST_FONT_PT,
        },
      ],
    };
  }

  const measurer = createTextMeasurer();
  const measuredRows = entries.map((entry) => measureEntryRow(entry, measurer));

  // Prefix sum for O(1) height checks during balanced two-column pagination
  const prefixHeights: number[] = [0];
  for (let i = 0; i < measuredRows.length; i += 1) {
    prefixHeights.push(prefixHeights[i] + measuredRows[i].heightMm);
  }
  const rangeHeight = (start: number, endExclusive: number): number =>
    prefixHeights[endExclusive] - prefixHeights[start];

  const rawPages: { leftRows: RateListMeasuredRow[]; rightRows: RateListMeasuredRow[] }[] = [];
  let cursor = 0;

  while (cursor < measuredRows.length) {
    const remaining = measuredRows.length - cursor;

    if (remaining === 1) {
      rawPages.push({
        leftRows: [measuredRows[cursor]],
        rightRows: [],
      });
      cursor += 1;
      continue;
    }

    let bestK = 1;
    for (let k = 2; k <= remaining; k += 1) {
      const mid = Math.ceil(k / 2);
      const leftH = rangeHeight(cursor, cursor + mid);
      const rightH = rangeHeight(cursor + mid, cursor + k);
      if (leftH <= BODY_AVAILABLE_H_MM && rightH <= BODY_AVAILABLE_H_MM) {
        bestK = k;
      }
    }

    const slice = measuredRows.slice(cursor, cursor + bestK);
    const mid = bestK === 1 ? 1 : Math.ceil(bestK / 2);
    rawPages.push({
      leftRows: slice.slice(0, mid),
      rightRows: slice.slice(mid),
    });
    cursor += bestK;
  }

  const totalPages = rawPages.length;
  const pages: RateListPageLayout[] = rawPages.map((pg, idx) => ({
    pageNumber: idx + 1,
    totalPages,
    leftColumn: pg.leftRows.map((r) => r.entry),
    rightColumn: pg.rightRows.map((r) => r.entry),
    leftRows: pg.leftRows,
    rightRows: pg.rightRows,
    rowHeightMm: MIN_ROW_HEIGHT_MM,
    fontSizePt: MIN_RATE_LIST_FONT_PT,
  }));

  return {
    shopName: displayShop,
    effectiveDateLabel,
    totalProducts: entries.length,
    exceedsSinglePage: totalPages > 1,
    singlePageMaxItems: SINGLE_PAGE_LEGIBLE_CAPACITY,
    fontSizePt: MIN_RATE_LIST_FONT_PT,
    urduFontSizePt: RATE_LIST_URDU_FONT_PT,
    pages,
  };
}

function renderRateListCanvases(
  plan: RateListLayoutPlan,
  pxPerMm: number
): HTMLCanvasElement[] {
  const w = Math.round(A4_WIDTH_MM * pxPerMm);
  const h = Math.round(A4_HEIGHT_MM * pxPerMm);

  const enFontPx = Math.round(MIN_RATE_LIST_FONT_PT * PT_TO_MM * pxPerMm);
  const urFontPx = Math.round(RATE_LIST_URDU_FONT_PT * PT_TO_MM * pxPerMm);
  const priceFontPx = Math.round(RATE_LIST_PRICE_PT * PT_TO_MM * pxPerMm);
  const unitFontPx = Math.round(RATE_LIST_UNIT_PT * PT_TO_MM * pxPerMm);

  return plan.pages.map((page) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;

    // Pure white page background
    ctx.direction = 'ltr';
    ctx.fillStyle = BW_WHITE_HEX;
    ctx.fillRect(0, 0, w, h);

    // Top crisp monochrome bar / rule
    ctx.fillStyle = BW_BLACK_HEX;
    ctx.fillRect(0, 0, w, 1.8 * pxPerMm);

    // Header text (Pure black #000000 on white #ffffff)
    ctx.fillStyle = BW_BLACK_HEX;
    ctx.font = `800 ${Math.round(5.8 * pxPerMm)}px "Plus Jakarta Sans", "Noto Naskh Arabic", "Noto Nastaliq Urdu", Arial, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(plan.shopName.toUpperCase(), MARGIN_X_MM * pxPerMm, 11.2 * pxPerMm);

    ctx.font = `800 ${Math.round(4.4 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textAlign = 'right';
    ctx.fillText('CUSTOMER RATE LIST', (A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm, 11.2 * pxPerMm);

    ctx.font = `600 ${Math.round(3.1 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(
      `${plan.totalProducts} Active Items · Selling Prices (PKR)`,
      MARGIN_X_MM * pxPerMm,
      17.2 * pxPerMm
    );
    ctx.textAlign = 'right';
    ctx.fillText(
      `Effective: ${plan.effectiveDateLabel}`,
      (A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm,
      17.2 * pxPerMm
    );

    ctx.strokeStyle = BW_BLACK_HEX;
    ctx.lineWidth = Math.max(1.5, 0.5 * pxPerMm);
    ctx.beginPath();
    ctx.moveTo(MARGIN_X_MM * pxPerMm, 20.5 * pxPerMm);
    ctx.lineTo((A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm, 20.5 * pxPerMm);
    ctx.stroke();

    const groups = [
      { xMm: MARGIN_X_MM, rows: page.leftRows },
      { xMm: MARGIN_X_MM + GROUP_WIDTH_MM + GROUP_GAP_MM, rows: page.rightRows },
    ].filter((g) => g.rows.length > 0 || page.leftRows.length === 0);

    const tableTopPx = HEADER_BOTTOM_MM * pxPerMm;
    const headerHPx = TABLE_HEADER_H_MM * pxPerMm;
    const grpWPx = GROUP_WIDTH_MM * pxPerMm;
    const nameColWPx = NAME_COL_W_MM * pxPerMm;
    const namePadPx = NAME_PAD_X_MM * pxPerMm;
    const ratePadPx = RATE_PAD_X_MM * pxPerMm;

    for (const grp of groups) {
      if (grp.rows.length === 0 && groups.length > 1) continue;
      const gx = grp.xMm * pxPerMm;
      const bodyHeightPx = grp.rows.reduce((sum, r) => sum + r.heightMm * pxPerMm, 0);
      const totalTableH = headerHPx + bodyHeightPx;

      // White table header box with solid black text
      ctx.fillStyle = BW_WHITE_HEX;
      ctx.fillRect(gx, tableTopPx, grpWPx, headerHPx);

      ctx.fillStyle = BW_BLACK_HEX;
      ctx.font = `800 ${Math.round(3.8 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
      ctx.textAlign = 'left';
      ctx.fillText('PRODUCT', gx + namePadPx, tableTopPx + headerHPx * 0.66);
      ctx.textAlign = 'right';
      ctx.fillText('RATE', gx + grpWPx - ratePadPx, tableTopPx + headerHPx * 0.66);

      let ry = tableTopPx + headerHPx;
      for (let idx = 0; idx < grp.rows.length; idx += 1) {
        const row = grp.rows[idx];
        const rowHPx = row.heightMm * pxPerMm;

        // Pure white cell background (no gray stripes)
        ctx.fillStyle = BW_WHITE_HEX;
        ctx.fillRect(gx, ry, grpWPx, rowHPx);

        // Crisp black horizontal row divider
        ctx.strokeStyle = BW_BLACK_HEX;
        ctx.lineWidth = Math.max(1, 0.3 * pxPerMm);
        ctx.beginPath();
        ctx.moveTo(gx, ry + rowHPx);
        ctx.lineTo(gx + grpWPx, ry + rowHPx);
        ctx.stroke();

        // Draw English product name lines on top (bold black sans-serif, LTR)
        let textCursorY = ry + ROW_PAD_TOP_MM * pxPerMm;
        ctx.fillStyle = BW_BLACK_HEX;

        if (row.englishLines.length > 0) {
          ctx.save();
          ctx.direction = 'ltr';
          ctx.textAlign = 'left';
          ctx.font = `700 ${enFontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
          const leftEdge = gx + namePadPx;
          for (const line of row.englishLines) {
            const baseline = textCursorY + EN_LINE_HEIGHT_MM * pxPerMm * 0.78;
            ctx.fillText(line, leftEdge, baseline);
            textCursorY += EN_LINE_HEIGHT_MM * pxPerMm;
          }
          ctx.restore();
        }

        if (row.englishLines.length > 0 && row.urduLines.length > 0) {
          textCursorY += BILINGUAL_GAP_MM * pxPerMm;
        }

        // Draw Urdu product name directly underneath in proper RTL Urdu script
        if (row.urduLines.length > 0) {
          ctx.save();
          ctx.direction = 'rtl';
          ctx.textAlign = 'right';
          ctx.fillStyle = BW_BLACK_HEX;
          ctx.font = `600 ${urFontPx}px "Noto Naskh Arabic", "Noto Nastaliq Urdu", "Noto Sans Arabic", Tahoma, Arial, sans-serif`;
          const rightEdge = gx + nameColWPx - namePadPx;
          for (const line of row.urduLines) {
            const baseline = textCursorY + UR_LINE_HEIGHT_MM * pxPerMm * 0.74;
            ctx.fillText(line, rightEdge, baseline);
            textCursorY += UR_LINE_HEIGHT_MM * pxPerMm;
          }
          ctx.restore();
        }

        // Draw Price + Unit vertically balanced inside bordered right Price cell
        const priceBlockPx = PRICE_BLOCK_HEIGHT_MM * pxPerMm;
        const priceTopY = ry + Math.max(ROW_PAD_TOP_MM * pxPerMm, (rowHPx - priceBlockPx) / 2);
        const rateRightEdge = gx + grpWPx - ratePadPx;

        ctx.save();
        ctx.direction = 'ltr';
        ctx.textAlign = 'right';
        ctx.fillStyle = BW_BLACK_HEX;
        ctx.font = `800 ${priceFontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
        const rateMaxW = (RATE_COL_W_MM - RATE_PAD_X_MM * 2) * pxPerMm;
        ctx.fillText(
          `Rs. ${row.entry.price.toLocaleString('en-US')}`,
          rateRightEdge,
          priceTopY + priceFontPx * 0.92,
          rateMaxW
        );

        ctx.font = `700 ${unitFontPx}px "Plus Jakarta Sans", Arial, sans-serif`;
        ctx.fillText(
          `/ ${row.entry.unit}`,
          rateRightEdge,
          priceTopY + priceFontPx * 0.92 + 5.2 * pxPerMm,
          rateMaxW
        );
        ctx.restore();

        ry += rowHPx;
      }

      // Crisp black rectangular border around table, thicker header separator & column divider
      ctx.strokeStyle = BW_BLACK_HEX;
      ctx.lineWidth = Math.max(1.5, 0.42 * pxPerMm);
      ctx.strokeRect(gx, tableTopPx, grpWPx, totalTableH);

      ctx.beginPath();
      ctx.moveTo(gx, tableTopPx + headerHPx);
      ctx.lineTo(gx + grpWPx, tableTopPx + headerHPx);
      ctx.moveTo(gx + nameColWPx, tableTopPx);
      ctx.lineTo(gx + nameColWPx, tableTopPx + totalTableH);
      ctx.stroke();
    }

    // Strict Black & White Footer
    ctx.strokeStyle = BW_BLACK_HEX;
    ctx.lineWidth = Math.max(1, 0.35 * pxPerMm);
    ctx.beginPath();
    ctx.moveTo(MARGIN_X_MM * pxPerMm, FOOTER_TOP_MM * pxPerMm);
    ctx.lineTo((A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm, FOOTER_TOP_MM * pxPerMm);
    ctx.stroke();

    ctx.fillStyle = BW_BLACK_HEX;
    ctx.font = `600 ${Math.round(2.8 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(
      'Rates subject to daily market changes · Thank you!',
      MARGIN_X_MM * pxPerMm,
      292.2 * pxPerMm
    );
    ctx.font = `700 ${Math.round(3.0 * pxPerMm)}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textAlign = 'right';
    ctx.fillText(
      `Page ${page.pageNumber} of ${page.totalPages}`,
      (A4_WIDTH_MM - MARGIN_X_MM) * pxPerMm,
      292.2 * pxPerMm
    );

    return canvas;
  });
}

export function createRateListPdfBlob(plan: RateListLayoutPlan): {
  blob: Blob;
  doc: jsPDF;
} {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  // In Browser / Android WebView, render 203-254 DPI crisp HarfBuzz-shaped A4 canvas pages
  // when catalog contains Urdu / non-Latin1 script so RTL Urdu shapes & joins cleanly.
  if (typeof document !== 'undefined' && hasNonLatin1Characters(plan)) {
    const canvases = renderRateListCanvases(plan, 9);
    canvases.forEach((canvas, pageIdx) => {
      if (pageIdx > 0) doc.addPage('a4', 'portrait');
      const imgData = canvas.toDataURL('image/png');
      doc.addImage(imgData, 'PNG', 0, 0, A4_WIDTH_MM, A4_HEIGHT_MM, undefined, 'FAST');
      canvas.width = 0;
      canvas.height = 0;
    });
    return {
      blob: doc.output('blob'),
      doc,
    };
  }

  // Vector strict Black & White PDF path (pure Latin-1 or headless tests)
  plan.pages.forEach((page, pageIdx) => {
    if (pageIdx > 0) doc.addPage('a4', 'portrait');

    // Monochrome top bar
    doc.setFillColor(0, 0, 0);
    doc.rect(0, 0, A4_WIDTH_MM, 1.8, 'F');

    // Page header (#000000 on #ffffff)
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(17);
    doc.text(plan.shopName.toUpperCase(), MARGIN_X_MM, 11.2);

    doc.setFontSize(12.5);
    doc.text('CUSTOMER RATE LIST', A4_WIDTH_MM - MARGIN_X_MM, 11.2, { align: 'right' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.text(
      `${plan.totalProducts} Active Items · Selling Prices (PKR)`,
      MARGIN_X_MM,
      17.2
    );
    doc.text(
      `Effective: ${plan.effectiveDateLabel}`,
      A4_WIDTH_MM - MARGIN_X_MM,
      17.2,
      { align: 'right' }
    );

    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.5);
    doc.line(MARGIN_X_MM, 20.5, A4_WIDTH_MM - MARGIN_X_MM, 20.5);

    const groups = [
      { x: MARGIN_X_MM, rows: page.leftRows },
      { x: MARGIN_X_MM + GROUP_WIDTH_MM + GROUP_GAP_MM, rows: page.rightRows },
    ].filter((g) => g.rows.length > 0 || page.leftRows.length === 0);

    const tableTopY = HEADER_BOTTOM_MM;
    const rateColXOffset = GROUP_WIDTH_MM - RATE_PAD_X_MM;

    for (const grp of groups) {
      if (grp.rows.length === 0 && groups.length > 1) continue;
      const bodyHeightMm = grp.rows.reduce((sum, r) => sum + r.heightMm, 0);
      const totalTableH = TABLE_HEADER_H_MM + bodyHeightMm;

      // White table header with crisp black text
      doc.setFillColor(255, 255, 255);
      doc.rect(grp.x, tableTopY, GROUP_WIDTH_MM, TABLE_HEADER_H_MM, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.setTextColor(0, 0, 0);
      doc.text('PRODUCT', grp.x + NAME_PAD_X_MM, tableTopY + 6.3);
      doc.text('RATE', grp.x + rateColXOffset, tableTopY + 6.3, { align: 'right' });

      let rowY = tableTopY + TABLE_HEADER_H_MM;
      for (let idx = 0; idx < grp.rows.length; idx += 1) {
        const row = grp.rows[idx];

        doc.setFillColor(255, 255, 255);
        doc.rect(grp.x, rowY, GROUP_WIDTH_MM, row.heightMm, 'F');

        doc.setDrawColor(0, 0, 0);
        doc.setLineWidth(0.3);
        doc.line(grp.x, rowY + row.heightMm, grp.x + GROUP_WIDTH_MM, rowY + row.heightMm);

        let textY = rowY + ROW_PAD_TOP_MM;
        doc.setTextColor(0, 0, 0);

        if (row.englishLines.length > 0) {
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(MIN_RATE_LIST_FONT_PT);
          for (const line of row.englishLines) {
            doc.text(line, grp.x + NAME_PAD_X_MM, textY + EN_LINE_HEIGHT_MM * 0.78);
            textY += EN_LINE_HEIGHT_MM;
          }
        }

        if (row.englishLines.length > 0 && row.urduLines.length > 0) {
          textY += BILINGUAL_GAP_MM;
        }

        if (row.urduLines.length > 0) {
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(RATE_LIST_URDU_FONT_PT);
          for (const line of row.urduLines) {
            if (!containsRtlText(line)) {
              doc.text(line, grp.x + NAME_COL_W_MM - NAME_PAD_X_MM, textY + UR_LINE_HEIGHT_MM * 0.74, {
                align: 'right',
              });
            }
            textY += UR_LINE_HEIGHT_MM;
          }
        }

        // Price & Unit aligned inside bordered right column
        const priceTopY = rowY + Math.max(ROW_PAD_TOP_MM, (row.heightMm - PRICE_BLOCK_HEIGHT_MM) / 2);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(RATE_LIST_PRICE_PT);
        doc.text(
          `Rs. ${row.entry.price.toLocaleString('en-US')}`,
          grp.x + rateColXOffset,
          priceTopY + 5.8,
          { align: 'right' }
        );

        doc.setFontSize(RATE_LIST_UNIT_PT);
        doc.text(
          `/ ${row.entry.unit}`,
          grp.x + rateColXOffset,
          priceTopY + 10.8,
          { align: 'right' }
        );

        rowY += row.heightMm;
      }

      // Outer box, header separator & vertical divider in pure black
      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.42);
      doc.rect(grp.x, tableTopY, GROUP_WIDTH_MM, totalTableH, 'S');
      doc.line(grp.x, tableTopY + TABLE_HEADER_H_MM, grp.x + GROUP_WIDTH_MM, tableTopY + TABLE_HEADER_H_MM);
      doc.line(grp.x + NAME_COL_W_MM, tableTopY, grp.x + NAME_COL_W_MM, tableTopY + totalTableH);
    }

    // Monochrome Footer
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.35);
    doc.line(MARGIN_X_MM, FOOTER_TOP_MM, A4_WIDTH_MM - MARGIN_X_MM, FOOTER_TOP_MM);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(0, 0, 0);
    doc.text('Rates subject to daily market changes · Thank you!', MARGIN_X_MM, 292.2);
    doc.setFont('helvetica', 'bold');
    doc.text(
      `Page ${page.pageNumber} of ${page.totalPages}`,
      A4_WIDTH_MM - MARGIN_X_MM,
      292.2,
      { align: 'right' }
    );
  });

  return {
    blob: doc.output('blob'),
    doc,
  };
}

/**
 * Renders crisp high-DPI A4 canvas preview images (one per page) matching the exact PDF layout
 * so previews and browser printing work uniformly on mobile WebView and desktop browsers.
 */
export function renderRateListPreviewImages(plan: RateListLayoutPlan): string[] {
  return renderRateListCanvases(plan, 6).map((canvas) => {
    const url = canvas.toDataURL('image/png');
    canvas.width = 0;
    canvas.height = 0;
    return url;
  });
}
