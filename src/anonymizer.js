export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  failClosed: true,
  retention: "session",
  customTerms: [],
  categories: {
    names: true,
    contact: true,
    financial: true,
    identity: true,
    addresses: true,
    network: true,
    credentials: true,
    companies: true
  }
});

const CF_ODD = Object.freeze({
  "0": 1, "1": 0, "2": 5, "3": 7, "4": 9, "5": 13, "6": 15, "7": 17, "8": 19, "9": 21,
  A: 1, B: 0, C: 5, D: 7, E: 9, F: 13, G: 15, H: 17, I: 19, J: 21,
  K: 2, L: 4, M: 18, N: 20, O: 11, P: 3, Q: 6, R: 8, S: 12, T: 14,
  U: 16, V: 10, W: 22, X: 25, Y: 24, Z: 23
});

const CF_OMOCODIA = Object.freeze({
  L: "0", M: "1", N: "2", P: "3", Q: "4", R: "5", S: "6", T: "7", U: "8", V: "9"
});

const SWISS_UID_WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4];

const SKIP_FORM_KEYS = new Set([
  "at",
  "bl",
  "rt",
  "_reqid",
  "f.sid",
  "hl",
  "soc-app",
  "soc-platform",
  "soc-device",
  "source-path"
]);

function cloneSettings(settings = {}) {
  return {
    ...DEFAULT_SETTINGS,
    ...settings,
    customTerms: Array.isArray(settings.customTerms) ? settings.customTerms : [],
    categories: { ...DEFAULT_SETTINGS.categories, ...(settings.categories || {}) }
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function addMatches(spans, text, regex, label, category, settings, capture = 0, validator) {
  if (!settings.categories[category]) return;
  regex.lastIndex = 0;
  for (const match of text.matchAll(regex)) {
    const value = match[capture];
    if (!value || (validator && !validator(value))) continue;
    const relative = capture === 0 ? 0 : match[0].indexOf(value);
    spans.push({
      start: match.index + relative,
      end: match.index + relative + value.length,
      label
    });
  }
}

function addIbanMatches(spans, text, settings) {
  if (!settings.categories.financial) return;
  const regex = /\b[A-Z]{2}\d{2}(?:\s{0,4}[A-Z0-9]){11,30}\b/gi;
  for (const match of text.matchAll(regex)) {
    let candidate = match[0];
    while (candidate.length >= 15) {
      if (validIban(candidate)) {
        spans.push({
          start: match.index,
          end: match.index + candidate.length,
          label: "IBAN"
        });
        break;
      }
      const trimmed = candidate.replace(/\s+[A-Z0-9]+$/i, "");
      if (trimmed === candidate) break;
      candidate = trimmed;
    }
  }
}

function digits(value) {
  return value.replace(/\D/g, "");
}

export function validLuhn(value) {
  const number = digits(value);
  if (number.length < 13 || number.length > 19 || /^(\d)\1+$/.test(number)) return false;
  let sum = 0;
  let double = false;
  for (let index = number.length - 1; index >= 0; index -= 1) {
    let digit = Number(number[index]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

export function validIban(value) {
  const compact = value.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const character of rearranged) {
    const expanded = /[A-Z]/.test(character) ? String(character.charCodeAt(0) - 55) : character;
    for (const digit of expanded) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

export function validAhv(value) {
  const number = digits(value);
  if (!/^756\d{10}$/.test(number)) return false;
  const weights = [1, 3];
  let sum = 0;
  for (let index = 0; index < 12; index += 1) {
    sum += Number(number[index]) * weights[index % 2];
  }
  return (10 - (sum % 10)) % 10 === Number(number[12]);
}

export function validCodiceFiscale(value) {
  if (typeof value !== "string") return false;
  const code = value.replace(/[\s-]/g, "").toUpperCase();
  if (!/^[A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]$/.test(code)) {
    return false;
  }
  const dayDigits = (CF_OMOCODIA[code[9]] ?? code[9]) + (CF_OMOCODIA[code[10]] ?? code[10]);
  const day = Number(dayDigits);
  if (!((day >= 1 && day <= 31) || (day >= 41 && day <= 71))) return false;

  let sum = 0;
  for (let index = 0; index < 15; index += 1) {
    const ch = code[index];
    if (index % 2 === 0) {
      sum += CF_ODD[ch];
    } else {
      sum += ch >= "0" && ch <= "9" ? Number(ch) : ch.charCodeAt(0) - 65;
    }
  }
  const expected = String.fromCharCode(65 + (sum % 26));
  return code[15] === expected;
}

export function validGermanSteuerId(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!/^[\d\s/-]+$/.test(trimmed)) return false;
  const number = digits(trimmed);
  if (!/^[1-9]\d{10}$/.test(number)) return false;

  const firstTen = number.slice(0, 10);
  if (/(\d)\1\1/.test(firstTen)) return false;

  const counts = new Array(10).fill(0);
  for (const ch of firstTen) counts[Number(ch)] += 1;
  const nonZero = counts.filter((count) => count > 0).sort((a, b) => b - a);
  const validDistribution =
    (nonZero.length === 9 && nonZero[0] === 2) ||
    (nonZero.length === 8 && nonZero[0] === 3 && nonZero[1] === 1);
  if (!validDistribution) return false;

  let product = 10;
  for (let index = 0; index < 10; index += 1) {
    let sum = (Number(firstTen[index]) + product) % 10;
    if (sum === 0) sum = 10;
    product = (2 * sum) % 11;
  }
  let check = 11 - product;
  if (check === 10) check = 0;
  return check === Number(number[10]);
}

export function validSwissUid(value) {
  if (typeof value !== "string") return false;
  const match = value.trim().toUpperCase().match(/^CHE[\s-]?(\d{3})[.\s]?(\d{3})[.\s]?(\d{3})(?:\s*(?:MWST|TVA|IVA|HR))?$/);
  if (!match) return false;
  const number = `${match[1]}${match[2]}${match[3]}`;
  let sum = 0;
  for (let index = 0; index < 8; index += 1) {
    sum += Number(number[index]) * SWISS_UID_WEIGHTS[index];
  }
  const remainder = sum % 11;
  if (remainder === 1) return false;
  const check = remainder === 0 ? 0 : 11 - remainder;
  return check === Number(number[8]);
}

function validPhone(value) {
  const number = digits(value);
  if (number.length < 8 || number.length > 15) return false;
  return value.trim().startsWith("+") || /[().\s-]/.test(value.trim().slice(2));
}

function validIpv4(value) {
  const parts = value.split(".");
  return parts.length === 4 && parts.every((part) => Number(part) <= 255 && String(Number(part)) === part);
}

function mergeSpans(spans) {
  const sorted = spans
    .filter((span) => span.end > span.start)
    .sort((left, right) => left.start - right.start || right.end - left.end);
  const merged = [];
  for (const span of sorted) {
    const previous = merged.at(-1);
    if (!previous || span.start >= previous.end) {
      merged.push(span);
    } else if (span.start === previous.start && span.end > previous.end) {
      merged[merged.length - 1] = span;
    }
  }
  return merged;
}

export function detectSensitiveSpans(text, rawSettings = DEFAULT_SETTINGS) {
  const settings = cloneSettings(rawSettings);
  if (!text) return [];
  const spans = [];
  const reservedSpans = [];
  const reservedPattern = /⟦PSH_[A-Z0-9_]+_[A-Za-z0-9_-]{16}⟧/g;
  for (const match of text.matchAll(reservedPattern)) {
    reservedSpans.push({ start: match.index, end: match.index + match[0].length });
  }

  addMatches(spans, text, /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,63}\b/gi, "EMAIL", "contact", settings);
  addMatches(spans, text, /(?:\+|00)\d[\d ().-]{6,}\d|\b0\d{1,3}[\s.-]\d{2,4}[\s.-]\d{2,4}(?:[\s.-]\d{2,4})?\b/g, "PHONE", "contact", settings, 0, validPhone);
  addIbanMatches(spans, text, settings);
  addMatches(spans, text, /\b(?:\d[ -]*?){13,19}\b/g, "PAYMENT_CARD", "financial", settings, 0, validLuhn);
  addMatches(spans, text, /\b756(?:[.\s-]?\d){10}\b/g, "NATIONAL_ID", "identity", settings, 0, validAhv);
  addMatches(spans, text, /\b[A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]\b/gi, "NATIONAL_ID", "identity", settings, 0, validCodiceFiscale);
  addMatches(spans, text, /(?<!\d)[1-9](?:[\s/-]?\d){10}(?!\d)/g, "NATIONAL_ID", "identity", settings, 0, validGermanSteuerId);
  addMatches(spans, text, /\bCHE[\s-]?\d{3}[.\s]?\d{3}[.\s]?\d{3}(?:\s*(?:MWST|TVA|IVA|HR))?\b/gi, "TAX_ID", "companies", settings, 0, validSwissUid);
  addMatches(spans, text, /\b(?:passport|pass(?:port)? no\.?|national id|identity no\.?|avs|ahv|ssn|social security)\s*[:#-]?\s*([A-Z0-9][A-Z0-9.-]{4,24})/gi, "IDENTITY", "identity", settings, 1);
  addMatches(spans, text, /\b(?:date of birth|birth date|dob|geboren(?: am)?|geburtsdatum|date de naissance|nato(?: il)?|data di nascita)\s*[:#-]?\s*((?:\d{1,2}[./-]){2}\d{2,4}|\d{4}-\d{2}-\d{2})/gi, "DATE_OF_BIRTH", "identity", settings, 1);
  addMatches(spans, text, /\b(?:password|passwort|mot de passe|api[_ -]?key|access[_ -]?token|secret|recovery[_ -]?code|bearer)\s*[:=]\s*["']?([^\s,"']{6,})/gi, "SECRET", "credentials", settings, 1);
  addMatches(spans, text, /\bBearer\s+([A-Za-z0-9._~+/=-]{12,})/gi, "ACCESS_TOKEN", "credentials", settings, 1);
  addMatches(spans, text, /\b(?:sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, "API_KEY", "credentials", settings);
  addMatches(spans, text, /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "ACCESS_TOKEN", "credentials", settings);
  addMatches(spans, text, /-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?-----END \1-----/g, "PRIVATE_KEY", "credentials", settings);
  addMatches(spans, text, /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "IP_ADDRESS", "network", settings, 0, validIpv4);
  addMatches(spans, text, /(^|\s)(@[A-Za-z0-9_][A-Za-z0-9_.-]{2,31})\b/g, "USERNAME", "network", settings, 2);
  addMatches(spans, text, /\b(?:Mr\.?|Mrs\.?|Ms\.?|Miss|Dr\.?|Prof\.?|Herr|Frau|Mme|M\.|Me|Avv\.?)\s+([A-ZÀ-ÖØ-Þ][\p{L}'’-]+(?:\s+[A-ZÀ-ÖØ-Þ][\p{L}'’-]+){0,3})/gu, "PERSON", "names", settings, 1);
  addMatches(spans, text, /\b(?:name|client|customer|patient|employee|mandant(?:in)?|klient(?:in)?|cliente|nom)\s*:\s*([A-ZÀ-ÖØ-Þ][\p{L}'’-]+(?:\s+[A-ZÀ-ÖØ-Þ][\p{L}'’-]+){0,3})/giu, "PERSON", "names", settings, 1);
  addMatches(spans, text, /\b([A-ZÀ-ÖØ-Þ][\p{L}&'’.-]*(?:\s+[A-ZÀ-ÖØ-Þ][\p{L}&'’.-]*){0,5}\s+(?:AG|GmbH|Sàrl|SA|Sagl|Ltd\.?|LLC|Inc\.?|Corp\.?|PLC))\b/gu, "COMPANY", "companies", settings, 1);
  addMatches(spans, text, /\b([\p{L}'’.-]{2,}(?:strasse|straße|weg|gasse)\s+\d{1,5}[A-Za-z]?)\b/giu, "ADDRESS", "addresses", settings, 1);
  addMatches(spans, text, /\b(\d{1,5}[A-Za-z]?[,.]?\s+[\p{L}][\p{L}'’.-]*(?:\s+[\p{L}][\p{L}'’.-]*){0,4}\s+(?:Street|St\.?|Road|Rd\.?|Avenue|Ave\.?|Lane|Ln\.?|Drive|Dr\.?|Way|Strasse|Straße|Weg|Gasse|Rue|Chemin|Via|Viale|Piazza)|[\p{L}][\p{L}'’.-]*(?:\s+[\p{L}][\p{L}'’.-]*){0,4}\s+(?:Street|St\.?|Road|Rd\.?|Avenue|Ave\.?|Lane|Ln\.?|Drive|Dr\.?|Way|Strasse|Straße|Weg|Gasse|Rue|Chemin|Via|Viale|Piazza)\s+\d{1,5}[A-Za-z]?)\b/giu, "ADDRESS", "addresses", settings, 1);

  for (const term of settings.customTerms) {
    const trimmed = typeof term === "string" ? term.trim() : "";
    if (!trimmed) continue;
    const pattern = new RegExp(escapeRegExp(trimmed), "giu");
    for (const match of text.matchAll(pattern)) {
      spans.push({ start: match.index, end: match.index + match[0].length, label: "CUSTOM" });
    }
  }

  return mergeSpans(spans).filter(
    (span) => !reservedSpans.some((reserved) => span.start < reserved.end && span.end > reserved.start)
  );
}

export async function anonymizeText(text, aliasFor, rawSettings = DEFAULT_SETTINGS) {
  const spans = detectSensitiveSpans(text, rawSettings);
  if (!spans.length) return { text, aliases: [] };

  const expanded = [...spans];
  for (const span of spans) {
    const value = text.slice(span.start, span.end);
    let offset = 0;
    while ((offset = text.indexOf(value, offset)) !== -1) {
      expanded.push({ start: offset, end: offset + value.length, label: span.label });
      offset += value.length;
    }
  }

  const replacements = [];
  for (const span of mergeSpans(expanded)) {
    const value = text.slice(span.start, span.end);
    replacements.push({ ...span, value, placeholder: await aliasFor(span.label, value) });
  }
  let output = text;
  for (const replacement of replacements.slice().reverse()) {
    output = output.slice(0, replacement.start) + replacement.placeholder + output.slice(replacement.end);
  }
  return {
    text: output,
    aliases: [...new Set(replacements.map((replacement) => replacement.placeholder))]
  };
}

async function visitJsonStrings(value, aliasFor, settings, state) {
  if (typeof value === "string") {
    state.inspected += 1;
    const result = await anonymizeText(value, aliasFor, settings);
    result.aliases.forEach((alias) => state.aliases.add(alias));
    return result.text;
  }
  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => visitJsonStrings(item, aliasFor, settings, state)));
  }
  if (value && typeof value === "object") {
    const entries = await Promise.all(
      Object.entries(value).map(async ([childKey, child]) => [childKey, await visitJsonStrings(child, aliasFor, settings, state)])
    );
    return Object.fromEntries(entries);
  }
  return value;
}

export async function anonymizeJsonBody(body, aliasFor, rawSettings = DEFAULT_SETTINGS) {
  const settings = cloneSettings(rawSettings);
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return { ok: false, reason: "The chat request was not valid JSON." };
  }

  const state = { inspected: 0, aliases: new Set() };
  const sanitized = await visitJsonStrings(payload, aliasFor, settings, state);
  return {
    ok: true,
    body: JSON.stringify(sanitized),
    aliases: [...state.aliases],
    inspected: state.inspected
  };
}

function decodeFormComponent(segment) {
  return decodeURIComponent(segment.replace(/\+/g, " "));
}

async function visitFreqEnvelope(value, aliasFor, settings, state, depth = 0) {
  if (typeof value === "string") {
    const trimmed = value.trimStart();
    if (depth > 0 && depth <= 3 && (trimmed.startsWith("[") || trimmed.startsWith("{"))) {
      let inner;
      try {
        inner = JSON.parse(value);
      } catch {
        throw new Error("The form request contained a malformed nested JSON payload.");
      }
      if (inner && typeof inner === "object") {
        const sanitizedInner = await visitJsonStrings(inner, aliasFor, settings, state);
        return JSON.stringify(sanitizedInner);
      }
    }
    state.inspected += 1;
    const result = await anonymizeText(value, aliasFor, settings);
    result.aliases.forEach((alias) => state.aliases.add(alias));
    return result.text;
  }
  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => visitFreqEnvelope(item, aliasFor, settings, state, depth + 1)));
  }
  if (value && typeof value === "object") {
    const entries = await Promise.all(
      Object.entries(value).map(async ([childKey, child]) => [childKey, await visitFreqEnvelope(child, aliasFor, settings, state, depth + 1)])
    );
    return Object.fromEntries(entries);
  }
  return value;
}

export async function anonymizeFormUrlEncodedBody(body, aliasFor, rawSettings = DEFAULT_SETTINGS) {
  if (typeof body !== "string" || !body.trim()) {
    return { ok: false, reason: "The form request body was empty." };
  }
  const settings = cloneSettings(rawSettings);
  const rawPairs = body.split("&").filter((segment) => segment.length > 0);
  if (!rawPairs.length || !rawPairs.some((segment) => segment.includes("="))) {
    return { ok: false, reason: "The chat request was not valid form-urlencoded data." };
  }

  const decodedPairs = [];
  for (const segment of rawPairs) {
    const eqIndex = segment.indexOf("=");
    const rawKey = eqIndex === -1 ? segment : segment.slice(0, eqIndex);
    const rawVal = eqIndex === -1 ? "" : segment.slice(eqIndex + 1);
    try {
      decodedPairs.push([decodeFormComponent(rawKey), decodeFormComponent(rawVal)]);
    } catch {
      return { ok: false, reason: "The form request contained malformed URL encoding." };
    }
  }

  const state = { inspected: 0, aliases: new Set() };
  const output = new URLSearchParams();
  for (const [key, value] of decodedPairs) {
    if (key === "f.req") {
      let outer;
      try {
        outer = JSON.parse(value);
      } catch {
        return { ok: false, reason: "The Gemini form request (f.req) was not valid JSON." };
      }
      try {
        const sanitizedOuter = await visitFreqEnvelope(outer, aliasFor, settings, state, 0);
        output.append(key, JSON.stringify(sanitizedOuter));
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    } else if (SKIP_FORM_KEYS.has(key)) {
      output.append(key, value);
    } else {
      state.inspected += 1;
      const result = await anonymizeText(value, aliasFor, settings);
      result.aliases.forEach((alias) => state.aliases.add(alias));
      output.append(key, result.text);
    }
  }

  return {
    ok: true,
    body: output.toString(),
    aliases: [...state.aliases],
    inspected: state.inspected
  };
}

export function normalizeValue(value) {
  return value.normalize("NFKC").toLocaleLowerCase().trim();
}

export function placeholder(label, randomBytes = crypto.getRandomValues(new Uint8Array(12))) {
  const encoded = btoa(String.fromCharCode(...randomBytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  return `⟦PSH_${label.replace(/[^A-Z0-9_]/gi, "_").toUpperCase()}_${encoded}⟧`;
}

export const TOKEN_PATTERN_SOURCE = "⟦PSH_[A-Z0-9_]+_[A-Za-z0-9_-]{16}⟧";
