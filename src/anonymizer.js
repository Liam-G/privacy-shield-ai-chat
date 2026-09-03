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
  addMatches(spans, text, /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/gi, "IBAN", "financial", settings, 0, validIban);
  addMatches(spans, text, /\b(?:\d[ -]*?){13,19}\b/g, "PAYMENT_CARD", "financial", settings, 0, validLuhn);
  addMatches(spans, text, /\b756(?:[.\s-]?\d){10}\b/g, "NATIONAL_ID", "identity", settings, 0, validAhv);
  addMatches(spans, text, /\b(?:passport|pass(?:port)? no\.?|national id|identity no\.?|avs|ahv|ssn|social security)\s*[:#-]?\s*([A-Z0-9][A-Z0-9.-]{4,24})/gi, "IDENTITY", "identity", settings, 1);
  addMatches(spans, text, /\b(?:date of birth|birth date|dob|geboren(?: am)?|geburtsdatum|date de naissance|nato(?: il)?|data di nascita)\s*[:#-]?\s*((?:\d{1,2}[./-]){2}\d{2,4}|\d{4}-\d{2}-\d{2})/gi, "DATE_OF_BIRTH", "identity", settings, 1);
  addMatches(spans, text, /\b(?:password|passwort|mot de passe|password|api[_ -]?key|access[_ -]?token|secret|recovery[_ -]?code|bearer)\s*[:=]\s*["']?([^\s,"']{6,})/gi, "SECRET", "credentials", settings, 1);
  addMatches(spans, text, /\bBearer\s+([A-Za-z0-9._~+/=-]{12,})/gi, "ACCESS_TOKEN", "credentials", settings, 1);
  addMatches(spans, text, /\b(?:sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, "API_KEY", "credentials", settings);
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

export async function anonymizeJsonBody(body, aliasFor, rawSettings = DEFAULT_SETTINGS) {
  const settings = cloneSettings(rawSettings);
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return { ok: false, reason: "The chat request was not valid JSON." };
  }

  let inspected = 0;
  const aliases = new Set();
  async function visit(value) {
    if (typeof value === "string") {
      inspected += 1;
      const result = await anonymizeText(value, aliasFor, settings);
      result.aliases.forEach((alias) => aliases.add(alias));
      return result.text;
    }
    if (Array.isArray(value)) {
      return Promise.all(value.map((item) => visit(item)));
    }
    if (value && typeof value === "object") {
      const entries = await Promise.all(
        Object.entries(value).map(async ([childKey, child]) => [childKey, await visit(child)])
      );
      return Object.fromEntries(entries);
    }
    return value;
  }

  const sanitized = await visit(payload);
  return {
    ok: true,
    body: JSON.stringify(sanitized),
    aliases: [...aliases],
    inspected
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
