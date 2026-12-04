// Rule-based extraction from OCR text: record type, date, doctor, facility, lab, patient name,
// prescription medicines and lab result rows. Output is treated as editable suggestions only.

const CATEGORY_KEYWORDS = [
  ['Prescriptions', [/\brx\b/i, /\bprescription\b/i, /\btab\.?\s/i, /\bcap\.?\s/i, /\bsyp\.?\s/i, /\b(od|bd|tds|qid|hs|sos)\b/i, /\b\d-\d-\d\b/]],
  ['Lab reports', [/\bhaemoglobin|hemoglobin\b/i, /\breference (range|interval)\b/i, /\bpathology\b/i, /\bcbc\b/i, /\blipid profile\b/i, /\bspecimen\b/i, /\bmg\/dl\b/i, /\bg\/dl\b/i, /\bblood sugar\b/i, /\bthyroid\b/i]],
  ['Radiology & imaging', [/\bx-?ray\b/i, /\bmri\b/i, /\bct scan\b/i, /\bultrasound|usg|sonography\b/i, /\bimpression\b/i, /\bradiolog/i]],
  ['Discharge summaries', [/\bdischarge summary\b/i, /\bdate of admission\b/i, /\bdate of discharge\b/i, /\badmitted\b/i]],
  ['Vaccinations', [/\bvaccin/i, /\bimmuni[sz]ation\b/i, /\bbooster\b/i, /\bdose \d\b/i]],
  ['Dental', [/\bdental\b/i, /\btooth|teeth\b/i, /\broot canal\b/i, /\bscaling\b/i, /\bdentist\b/i, /\bopg\b/i]],
  ['Bills & payments', [/\binvoice\b/i, /\bbill no\b/i, /\breceipt\b/i, /\bamount paid\b/i, /\bgst(in)?\b/i, /\btotal amount\b/i]],
  ['Insurance documents', [/\bpolicy (no|number)\b/i, /\bsum insured\b/i, /\binsurer\b/i, /\btpa\b/i, /\bclaim\b/i, /\bpremium\b/i]],
  ['Surgery & procedures', [/\boperation\b/i, /\bprocedure\b/i, /\bsurgeon\b/i, /\banaesthesia|anesthesia\b/i, /\bpost-?op\b/i]],
  ['Consultation notes', [/\bconsultation\b/i, /\bopd\b/i, /\bchief complaints?\b/i, /\bdiagnosis\b/i, /\bfollow[- ]?up\b/i]],
];

export function classify(text) {
  let best = { category: 'Other medical', score: 0 };
  for (const [category, patterns] of CATEGORY_KEYWORDS) {
    const score = patterns.reduce((s, p) => s + (p.test(text) ? 1 : 0), 0);
    if (score > best.score) best = { category, score };
  }
  return best.score > 0 ? best.category : 'Other medical';
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function validDate(y, m, d) {
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return dt.toISOString().slice(0, 10);
}

/** First plausible date in the text, as YYYY-MM-DD. Indian day-first order is assumed for dd/mm/yyyy. */
export function extractDate(text) {
  const candidates = [];
  const push = (index, value) => value && candidates.push({ index, value });
  let m;
  const iso = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
  while ((m = iso.exec(text))) push(m.index, validDate(+m[1], +m[2], +m[3]));
  const dmy = /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/g;
  while ((m = dmy.exec(text))) {
    let y = +m[3];
    if (y < 100) y += 2000;
    push(m.index, validDate(y, +m[2], +m[1]));
  }
  const named = /\b(\d{1,2})(?:st|nd|rd|th)?[\s\-/,]*(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?[\s\-/,]*(\d{4})\b/gi;
  while ((m = named.exec(text))) push(m.index, validDate(+m[3], MONTHS[m[2].toLowerCase()], +m[1]));
  const named2 = /\b(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/gi;
  while ((m = named2.exec(text))) push(m.index, validDate(+m[3], MONTHS[m[1].toLowerCase()], +m[2]));
  // Prefer a date on a line labelled as the report/visit date.
  const labelled = /(date|dated|report date|collected on|visit date)\s*[:\-]?\s*/i.exec(text);
  if (labelled) {
    const after = candidates.filter((c) => c.index >= labelled.index).sort((a, b) => a.index - b.index)[0];
    if (after) return after.value;
  }
  candidates.sort((a, b) => a.index - b.index);
  return candidates[0]?.value || '';
}

function cleanName(s) {
  return s.replace(/\s{2,}/g, ' ').replace(/[,;:|]+$/, '').trim();
}

export function extractDoctor(text) {
  const m = /\bDr\.?\s+([A-Z][A-Za-z.]+(?:\s+[A-Z][A-Za-z.]+){0,3})/.exec(text);
  return m ? cleanName(`Dr. ${m[1]}`) : '';
}

const FACILITY_RE = /^.*\b(hospital|clinic|nursing home|medical cent(er|re)|healthcare|health care|polyclinic|dental studio|institute)\b.*$/im;
const LAB_RE = /^.*\b(diagnostics?|laborator(y|ies)|labs?|pathology|imaging|scan cent(er|re))\b.*$/im;

export function extractFacility(text) {
  const m = FACILITY_RE.exec(text);
  return m ? cleanName(m[0]).slice(0, 120) : '';
}

export function extractLab(text) {
  const m = LAB_RE.exec(text);
  return m ? cleanName(m[0]).slice(0, 120) : '';
}

export function extractPatientName(text) {
  const m = /\b(?:patient(?:'s)?\s*name|name\s+of\s+(?:the\s+)?patient|pt\.?\s*name|name)\s*[:\-]\s*(?:mr\.?|mrs\.?|ms\.?|master|baby)?\s*([A-Za-z][A-Za-z .]{1,60})/i.exec(text);
  if (!m) return '';
  return cleanName(m[1].split(/\s{2,}|\b(age|sex|gender|dob|uhid|id)\b/i)[0]);
}

const FREQ_MAP = {
  od: 'once_daily',
  qd: 'once_daily',
  hs: 'once_daily',
  bd: 'twice_daily',
  bid: 'twice_daily',
  tds: 'thrice_daily',
  tid: 'thrice_daily',
  qid: 'four_times_daily',
  sos: 'as_needed',
  prn: 'as_needed',
};

/** Medicine lines such as "1. Tab Metformin 500mg - 1 Tab OD after food x 30 days". */
export function extractMedicines(text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  const lineRe = /^\s*(?:\d+[.)]\s*)?(tab(?:let)?|cap(?:sule)?|syp|syrup|inj(?:ection)?|drops?|oint(?:ment)?|cream|gel|susp(?:ension)?)\.?\s+([A-Za-z][A-Za-z0-9\-+ ]{1,40}?)\s*(\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu|%))?(?=\s|$|-|,)(.*)$/i;
  for (const line of lines) {
    const m = lineRe.exec(line);
    if (!m) continue;
    const rest = m[4] || '';
    const pattern = /\b([0-2](?:\.5)?)\s*-\s*([0-2](?:\.5)?)\s*-\s*([0-2](?:\.5)?)\b/.exec(rest);
    const abbr = /\b(od|qd|hs|bd|bid|tds|tid|qid|sos|prn)\b/i.exec(rest);
    let frequency = '';
    if (pattern) {
      const n = [pattern[1], pattern[2], pattern[3]].filter((x) => Number(x) > 0).length;
      frequency = ['as_needed', 'once_daily', 'twice_daily', 'thrice_daily'][n] || 'custom';
    } else if (abbr) {
      frequency = FREQ_MAP[abbr[1].toLowerCase()];
    }
    const timing = /\b(after|before|with)\s+(food|meals?|breakfast|lunch|dinner)\b|\bempty stomach\b/i.exec(rest);
    const duration = /\b(?:x|for)\s*(\d+)\s*(days?|weeks?|months?)\b/i.exec(rest);
    const dosage = /\b(\d+(?:\.\d+)?|half|one|two)\s*(tab(?:let)?s?|caps?(?:ules?)?|ml|drops?|puffs?)\b/i.exec(rest);
    out.push({
      name: cleanName(m[2]),
      strength: (m[3] || '').replace(/\s+/g, ' ').trim(),
      form: m[1].toLowerCase().replace(/\.$/, ''),
      dosage: dosage ? dosage[0] : '',
      frequency,
      timing: timing ? timing[0].toLowerCase() : '',
      duration: duration ? duration[0].replace(/^x\s*/i, '') : '',
      raw: line.trim().slice(0, 200),
    });
  }
  return out.slice(0, 30);
}

/** Lab rows such as "Hemoglobin 13.5 g/dL 13.0 - 17.0". */
export function extractLabResults(text) {
  const out = [];
  const rowRe = /^\s*([A-Za-z][A-Za-z0-9 ()/,.%-]{2,40}?)\s*[:\-]?\s+(\d+(?:\.\d+)?)\s*(H|L|High|Low)?\s*([a-zA-Z%/µ0-9^.]+(?:\/[a-zA-Z]+)?)?\s+(\d+(?:\.\d+)?\s*[-–]\s*\d+(?:\.\d+)?|[<>]\s*\d+(?:\.\d+)?)/;
  for (const line of text.split(/\r?\n/)) {
    const m = rowRe.exec(line);
    if (!m) continue;
    const value = Number(m[2]);
    let flag = m[3] ? (m[3][0].toUpperCase() === 'H' ? 'high' : 'low') : '';
    const range = m[5].replace(/\s+/g, '');
    const r = /^(\d+(?:\.\d+)?)[-–](\d+(?:\.\d+)?)$/.exec(range);
    if (!flag && r) flag = value < +r[1] ? 'low' : value > +r[2] ? 'high' : 'normal';
    out.push({
      testName: cleanName(m[1]),
      value: m[2],
      numericValue: value,
      unit: m[4] || '',
      referenceRange: range,
      flag,
    });
  }
  return out.slice(0, 100);
}

export function extractAll(text) {
  const category = classify(text);
  return {
    category,
    recordDate: extractDate(text),
    doctor: extractDoctor(text),
    facility: extractFacility(text),
    lab: extractLab(text),
    patientName: extractPatientName(text),
    medicines: category === 'Prescriptions' ? extractMedicines(text) : [],
    labResults: category === 'Lab reports' ? extractLabResults(text) : [],
  };
}

/** Suggested title, e.g. "Prescription - Dr. Ananya Roy" or "Lab report - City Diagnostics". */
export function suggestTitle(ex) {
  const base = {
    Prescriptions: 'Prescription',
    'Lab reports': 'Lab report',
    'Radiology & imaging': 'Imaging report',
    'Discharge summaries': 'Discharge summary',
    Vaccinations: 'Vaccination record',
    Dental: 'Dental record',
    'Bills & payments': 'Medical bill',
    'Insurance documents': 'Insurance document',
    'Surgery & procedures': 'Procedure record',
    'Consultation notes': 'Consultation notes',
  }[ex.category] || 'Medical record';
  const who = ex.doctor || ex.lab || ex.facility;
  return who ? `${base} - ${who}`.slice(0, 120) : base;
}
