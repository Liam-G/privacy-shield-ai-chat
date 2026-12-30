export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  failClosed: true,
  blockUploads: true,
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

// `capture` needs the `d` flag so the span is the captured group itself, not the
// first place in the match where the same text happens to appear.
function addMatches(spans, text, regex, label, category, settings, capture = 0, validator) {
  if (!settings.categories[category]) return;
  for (const match of text.matchAll(regex)) {
    const value = match[capture];
    if (!value || (validator && !validator(value, match))) continue;
    const [start, end] = capture === 0 ? [match.index, match.index + value.length] : match.indices[capture];
    spans.push({ start, end, label });
  }
}

// A card number is often followed by its expiry date and CVV, so every run of
// digits is searched for a valid number instead of being tested as a whole.
function addCardMatches(spans, text, settings) {
  if (!settings.categories.financial) return;
  for (const match of text.matchAll(/\d(?:[ -]{0,3}\d){12,}/g)) {
    const run = match[0];
    const at = [];
    for (let index = 0; index < run.length; index += 1) if (/\d/.test(run[index])) at.push(index);
    for (let first = 0; first + 13 <= at.length; first += 1) {
      if (first > 0 && at[first] === at[first - 1] + 1) continue;
      for (let length = Math.min(19, at.length - first); length >= 13; length -= 1) {
        const last = first + length - 1;
        if (last + 1 < at.length && at[last + 1] === at[last] + 1) continue;
        const start = match.index + at[first];
        const end = match.index + at[last] + 1;
        if (!validCard(text.slice(start, end)) || /\w/.test(text[start - 1] ?? "") || /\w/.test(text[end] ?? "")) continue;
        spans.push({ start, end, label: "PAYMENT_CARD" });
        first = last;
        break;
      }
    }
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

// Issuer ranges and lengths of the card networks. Luhn alone accepts one in ten
// numbers, including millisecond timestamps.
const CARD_NETWORKS = /^(?:4\d{12}(?:\d{3}){0,2}|5[1-5]\d{14}|2(?:22[1-9]|2[3-9]\d|[3-6]\d{2}|7[01]\d|720)\d{12}|3[47]\d{13}|3(?:0[0-5]|[689]\d)\d{11,16}|35\d{14}|6\d{15,18}|5[06-9]\d{11,17})$/;

export function validCard(value) {
  return CARD_NETWORKS.test(digits(value)) && validLuhn(value);
}

const DATE_LIKE = /^(?:0?[1-9]|[12]\d|3[01])[\s.-](?:0?[1-9]|1[0-2])[\s.-](?:19|20)\d{2}$/;
const TIME_RANGE_LIKE = /^(?:[01]\d|2[0-4])[.\s][0-5]\d[\s-]{1,3}(?:[01]\d|2[0-4])[.\s][0-5]\d$/;

function validPhone(value) {
  const number = digits(value);
  const trimmed = value.trim();
  if (number.length < 8 || number.length > 15) return false;
  if (DATE_LIKE.test(trimmed) || TIME_RANGE_LIKE.test(trimmed)) return false;
  return trimmed.startsWith("+") || /[().\s-]/.test(trimmed.slice(2));
}

function validIpv6(value) {
  if ((value.match(/:/g) || []).length < 3 || !/\d/.test(value)) return false;
  try {
    return new URL(`http://[${value}]/`).hostname.length > 2;
  } catch {
    return false;
  }
}

// Placeholders are recognised only as a whole: a real password may start with
// the same characters.
const TYPE_NAMES = /^(?:any|array|bool|boolean|date|double|false|float|int|integer|list|long|map|none|null|number|object|optional|str|string|text|true|undefined|unknown|varchar)$/i;
const CODE_REFERENCE = /^(?:(?:process\.env|import\.meta\.env)[.[][\w"'\]]*|(?:env|secrets)\.[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|os\.(?:environ|getenv)[.([][\w"'\])]*|\$[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|\$?\{\{?[A-Za-z][\w.:-]*\}\}?|<[A-Za-z][A-Za-z_-]*>|%[A-Z][A-Z0-9_]*%)[;)]*$/;
const CODE_ANNOTATIONS = /^@(?:abstract|autowired|author|bean|charset|classmethod|component|container|controller|dataclass|deprecated|entity|extend|font-face|import|include|injectable|input|keyframes|layer|media|mixin|module|output|override|page|param|private|property|public|return|returns|see|service|since|staticmethod|supports|tailwind|test|throws|todo|type|use)$/i;
// Words that end the sentence before an address rather than belong to a street.
const BEFORE_STREET = /\s(?:a|an|at|by|from|in|my|on|our|per|sent|single|that|the|their|this|to|your)(?=\s)/gi;
const NOT_A_STREET = /\b(?:(?:backup|disk|external|flash|google|hard|internal|network|shared|ssd|test|thumb|usb)\s+(?:drive|dr)|(?:all|another|any|best|better|different|each|easy|either|every|good|long|new|no|only|other|possible|right|same|some|which|wrong)\s+way)\b/i;
const CAPITALISED_STREET = /^(?:\d+[A-Za-z]?[,.]?\s+\p{Lu}.*\s\p{Lu}\S*|\p{Lu}.*\s\p{Lu}\S*\s+\d+[A-Za-z]?)$/u;
const NUMBER_WITH_UNIT = /^\d+\s+(?:[ap]m\s+dr\.?|[gmt]b\s+(?:\S+\s+){0,3}drive)$/i;

function validIpv4(value) {
  const parts = value.split(".");
  return parts.length === 4 && parts.every((part) => Number(part) <= 255 && String(Number(part)) === part);
}

// "I live on Baker Street 12" holds an address, "10 is the only way" does not. A
// number followed by a capitalised name is one even with such words inside.
function addStreetMatches(spans, text, pattern, settings) {
  if (!settings.categories.addresses) return;
  const whole = new RegExp(`^(?:${pattern.source})$`, "u");
  for (const match of text.matchAll(pattern)) {
    let value = match[0];
    let start = match.index;
    const last = /^\d+[A-Za-z]?[,.]?\s+\p{Lu}/u.test(value) ? undefined : [...value.matchAll(BEFORE_STREET)].at(-1);
    if (last) {
      const cut = last.index + last[0].length;
      const skipped = cut + value.slice(cut).search(/\S/);
      start += skipped;
      value = value.slice(skipped);
      if (!whole.test(value)) continue;
    }
    if (NUMBER_WITH_UNIT.test(value) || (NOT_A_STREET.test(value) && !CAPITALISED_STREET.test(value))) continue;
    spans.push({ start, end: start + value.length, label: "ADDRESS" });
  }
}

// Overlapping matches become one span. Keeping only one of them would leave the
// rest of the other in cleartext.
function mergeSpans(spans) {
  const sorted = spans
    .filter((span) => span.end > span.start)
    .sort((left, right) => left.start - right.start || right.end - left.end);
  const merged = [];
  for (const span of sorted) {
    const previous = merged.at(-1);
    if (!previous || span.start >= previous.end) merged.push({ ...span });
    else if (span.end > previous.end) previous.end = span.end;
  }
  return merged;
}

function rangesOf(text, regex) {
  return [...text.matchAll(regex)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
}

// Both lists are sorted by start and internally disjoint, or nearly so.
function overlapping(span, ranges) {
  return ranges.filter((range) => span.start < range.end && span.end > range.start);
}

// Existing aliases must survive as they are, but what surrounds them must not
// escape because of them.
function outsideAliases(spans, text, reserved) {
  if (!reserved.length) return spans;
  return spans.flatMap((span) => {
    const hits = overlapping(span, reserved);
    if (!hits.length) return [span];
    const pieces = [];
    let start = span.start;
    for (const hit of hits) {
      pieces.push({ ...span, start, end: hit.start });
      start = hit.end;
    }
    pieces.push({ ...span, start, end: span.end });
    return pieces.filter((piece) => piece.end > piece.start
      && (text.slice(piece.start, piece.end).match(/[\p{L}\p{N}]/gu) || []).length >= 3);
  });
}

const W = "[\\p{L}'’.-]{0,60}";
const S = "\\s{1,3}";
const PARTICLES = `(?:(?:al|alla|alle|dei|del|della|delle|dello|degli|di|da|de|des|du|la|le|les|san|santa|sur|aux|au)${S}){0,3}`;
const PROPER = `(?:\\p{Ll}{1,5}['’])?\\p{Lu}${W}`;
const NAMED = `${PARTICLES}(?:\\d{1,2}${S})?${PROPER}(?:${S}${PARTICLES}${PROPER}){0,4}`;
const either = (words) => words.flatMap((word) => [word, word[0].toUpperCase() + word.slice(1), word.toUpperCase()]).join("|");
const ROMANCE_TYPES = `(?:${either(["viale", "piazza", "piazzetta", "corso", "vicolo", "strada", "salita", "contrada", "lungolago", "rue", "chemin", "avenue", "boulevard", "quai", "route", "impasse"])})`;
// Lowercase "via" is also an English preposition: only take it after an Italian one.
const VIA = `(?:Via|VIA|(?<=(?:^|[,;:]\\s{0,3}|\\n|\\b(?:in|di|da|presso|sede|indirizzo)\\s{1,3}))via)`;
const HOUSE = "\\d{1,5}[A-Za-z]?";
const STREET_TYPES = `(?:${either(["street", "st\\.?", "road", "rd\\.?", "avenue", "ave\\.?", "lane", "ln\\.?", "drive", "dr\\.?", "way", "strasse", "straße", "weg", "gasse", "boulevard", "blvd\\.?"])})`;
const ROMANCE_PATTERNS = [
  `\\b(?:${VIA}|${ROMANCE_TYPES})${S}${NAMED},?${S}(?:n\\.?${S})?${HOUSE}\\b`,
  `\\b\\d{1,5}(?:${S}(?:bis|ter)|[A-Za-z])?,?${S}${ROMANCE_TYPES}${S}${NAMED}`
].map((source) => new RegExp(source, "gu"));
const STREET_PATTERNS = [
  `\\b${HOUSE}[,.]?${S}\\p{L}${W}(?:${S}\\p{L}${W}){0,4}${S}${STREET_TYPES}(?![\\p{L}])`,
  `\\b(?:\\p{Lu}${W}(?:${S}\\p{L}${W}){0,4}|\\p{L}${W})${S}${STREET_TYPES}${S}${HOUSE}\\b`
].map((source) => new RegExp(source, "gu"));

const NAME_LABELS = either([
  "name", "full name", "first name", "last name", "surname", "client", "customer", "patient", "employee",
  "vorname", "nachname", "mandant", "mandantin", "klient", "klientin", "patientin", "kunde", "kundin",
  "nome", "cognome", "nome e cognome", "cliente", "paziente", "nom", "prénom"
]);
const NAME_TITLES = "Mr\\.?|Mrs\\.?|Ms\\.?|Miss|Dr\\.?|Prof\\.?|Herr|Frau|Mme|M\\.|Me|Monsieur|Madame|Avv\\.?|Sig\\.?|Sig\\.ra|Sig\\.na|Signor|Signora|Dott\\.?|Dott\\.ssa|Ing\\.?|Arch\\.?";
const FULL_NAME = `\\p{Lu}[\\p{L}'’-]{1,60}(?:${S}\\p{Lu}[\\p{L}'’-]{1,60}){0,3}`;
const TITLED_NAME = new RegExp(`(?<![\\p{L}\\p{N}])(?:${NAME_TITLES})${S}(${FULL_NAME})`, "dgu");
const LABELED_NAME = new RegExp(`(?<![\\p{L}\\p{N}])(?:${NAME_LABELS})\\s{0,3}:\\s{0,5}(${FULL_NAME})`, "dgu");
// Written in lowercase, a value is a name when it is two or three words that fill
// the field, or one word after a label that only people have.
const PERSONAL_LABELS = either([
  "full name", "first name", "last name", "surname", "patient", "vorname", "nachname", "patientin",
  "nome", "cognome", "nome e cognome", "paziente", "prénom"
]);
const LOWER_WORD = "\\p{Ll}[\\p{L}'’-]{1,60}";
const FIELD_END = "(?=[ \\t]{0,5}(?:[,;.)\\]\"'\\d\\r\\n]|$)|[ \\t](?:and|et|und|or|is|was|has)[ \\t])";
const LOWERCASE_NAMES = [
  `(?<![\\p{L}\\p{N}])(?:${NAME_LABELS})[ \\t]{0,3}:[ \\t]{0,5}(${LOWER_WORD}(?:[ \\t]${LOWER_WORD}){1,2})${FIELD_END}`,
  `(?<![\\p{L}\\p{N}])(?:${PERSONAL_LABELS})[ \\t]{0,3}:[ \\t]{0,5}(${LOWER_WORD})${FIELD_END}`
].map((source) => new RegExp(source, "dgu"));
const NOT_A_NAME = /(?:^|\s)(?:and|are|for|is|not|of|or|the|to|with|your)(?:\s|$)/;
const COMPANY = new RegExp(
  `(?<![\\p{L}\\p{N}])\\p{Lu}[\\p{L}&'’.-]{0,60}(?:${S}\\p{Lu}[\\p{L}&'’.-]{0,60}){0,5}${S}(?:AG|GmbH|Sàrl|SA|SNC|Sagl|Ltd\\.?|LLC|Inc\\.?|Corp\\.?|PLC)(?![\\p{L}\\p{N}])`,
  "gu"
);
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ALIAS = /⟦PSH_[A-Z0-9_]+_[A-Za-z0-9_-]{16}⟧/g;

export function detectSensitiveSpans(text, rawSettings = DEFAULT_SETTINGS) {
  const settings = cloneSettings(rawSettings);
  if (!text) return [];
  const reserved = rangesOf(text, ALIAS);
  const spans = [];

  // Rules that only look at digits would otherwise hit message and conversation
  // IDs, or run into one that follows the number.
  const outsideUuids = text.replace(UUID, (id) => "\u0001".repeat(id.length));
  addMatches(spans, outsideUuids, /\+\d[\d ().-]{6,24}\d|(?<![\d.,])00\d[\d ().-]{6,24}\d|\b0\d{1,3}[\s.-]\d{2,4}[\s.-]\d{2,4}(?:[\s.-]\d{2,4})?\b/g, "PHONE", "contact", settings, 0, validPhone);
  addCardMatches(spans, outsideUuids, settings);
  addMatches(spans, outsideUuids, /\b756(?:[.\s-]?\d){10}\b/g, "NATIONAL_ID", "identity", settings, 0, validAhv);
  addMatches(spans, outsideUuids, /(?<!\d)[1-9](?:[\s/-]?\d){10}(?!\d)/g, "NATIONAL_ID", "identity", settings, 0, validGermanSteuerId);

  const urlPasswords = [];
  addMatches(urlPasswords, text, /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:@/]{0,64}:([^\s@/]{3,128})@/dgi, "SECRET", "credentials", settings, 1);
  spans.push(...urlPasswords);
  const passwordStarts = new Set(urlPasswords.map((span) => span.start));

  addMatches(spans, text, /(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,63}\b/gi, "EMAIL", "contact", settings, 0, (value, match) => !passwordStarts.has(match.index));
  addIbanMatches(spans, text, settings);
  addMatches(spans, text, /\b[A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]\b/gi, "NATIONAL_ID", "identity", settings, 0, validCodiceFiscale);
  addMatches(spans, text, /\bCHE[\s-]?\d{3}[.\s]?\d{3}[.\s]?\d{3}(?:\s*(?:MWST|TVA|IVA|HR))?\b/gi, "TAX_ID", "companies", settings, 0, validSwissUid);
  addMatches(spans, text, /\b(?:passport|pass(?:port)? no\.?|national id|identity no\.?|avs|ahv|ssn|social security)\s{0,5}[:#-]?\s{0,5}([A-Z0-9][A-Z0-9.-]{4,24})/dgi, "IDENTITY", "identity", settings, 1, (value) => /\d/.test(value));
  addMatches(spans, text, /\b(?:date of birth|birth date|dob|geboren(?: am)?|geburtsdatum|date de naissance|né(?:e)? le|nat[oa](?: il)?|data di nascita)\s{0,5}[:#-]?\s{0,5}((?:\d{1,2}[./-]){2}\d{2,4}|\d{4}-\d{2}-\d{2})/dgi, "DATE_OF_BIRTH", "identity", settings, 1);
  addMatches(spans, text, /\b(?:password|passwort|mot de passe|api[_ -]?key|access[_ -]?token|secret|recovery[_ -]?code|bearer)\s{0,5}[:=]\s{0,5}["']?([^\s,"']{6,})/dgi, "SECRET", "credentials", settings, 1, (value) => !CODE_REFERENCE.test(value));
  addMatches(spans, text, /\bBearer\s{1,5}([A-Za-z0-9._~+/=-]{12,})/dgi, "ACCESS_TOKEN", "credentials", settings, 1);
  addMatches(spans, text, /\b(?:sk-[A-Za-z0-9_-]{16,}|[rs]k_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/=]{20,}|AIza[A-Za-z0-9_-]{20,}|GOCSPX-[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9_-]{20,}|A(?:KIA|SIA)[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36}|pypi-[A-Za-z0-9_-]{40,}|hf_[A-Za-z0-9]{20,}|xox[abeprs]-[A-Za-z0-9-]{10,})/g, "API_KEY", "credentials", settings);
  addMatches(spans, text, /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "ACCESS_TOKEN", "credentials", settings);
  addMatches(spans, text, /-----BEGIN ([A-Z ]{0,30}PRIVATE KEY)-----[\s\S]{1,20000}?-----END \1-----/g, "PRIVATE_KEY", "credentials", settings);
  addMatches(spans, text, /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "IP_ADDRESS", "network", settings, 0, validIpv4);
  addMatches(spans, text, /(?<![\w:.])[0-9a-f:]{6,39}(?![\w:])/gi, "IP_ADDRESS", "network", settings, 0, validIpv6);
  addMatches(spans, text, /(?:^|\s)(@[A-Za-z0-9_][A-Za-z0-9_.-]{2,31})\b(?![\w.-]*\/)/dg, "USERNAME", "network", settings, 1, (value) => !CODE_ANNOTATIONS.test(value));
  addMatches(spans, text, TITLED_NAME, "PERSON", "names", settings, 1);
  addMatches(spans, text, LABELED_NAME, "PERSON", "names", settings, 1, (value) => !TYPE_NAMES.test(value));
  for (const pattern of LOWERCASE_NAMES) {
    addMatches(spans, text, pattern, "PERSON", "names", settings, 1, (value) => !TYPE_NAMES.test(value) && !NOT_A_NAME.test(value));
  }
  addMatches(spans, text, COMPANY, "COMPANY", "companies", settings);
  addMatches(spans, text, /\b[\p{L}'’.-]{2,60}(?:strasse|straße|weg|gasse)\s{1,3}\d{1,5}[A-Za-z]?\b/giu, "ADDRESS", "addresses", settings);
  for (const pattern of ROMANCE_PATTERNS) addMatches(spans, text, pattern, "ADDRESS", "addresses", settings);
  for (const pattern of STREET_PATTERNS) addStreetMatches(spans, text, pattern, settings);

  for (const term of settings.customTerms) {
    const trimmed = typeof term === "string" ? term.trim() : "";
    if (!trimmed) continue;
    const pattern = new RegExp(escapeRegExp(trimmed), "giu");
    for (const match of text.matchAll(pattern)) {
      spans.push({ start: match.index, end: match.index + match[0].length, label: "CUSTOM" });
    }
  }

  return mergeSpans(outsideAliases(spans, text, reserved));
}

const WORD_CHARACTER = /[\p{L}\p{N}]/u;

// Every place where one of the values appears. A pasted list can hold thousands of
// different values, and searching the text once for each would take seconds.
function* occurrences(text, values) {
  if (values.size <= 50) {
    for (const value of values.keys()) {
      for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + value.length)) yield [at, value];
    }
    return;
  }
  const lengthsByStart = new Map();
  for (const value of values.keys()) {
    const start = value.slice(0, 2);
    if (!lengthsByStart.has(start)) lengthsByStart.set(start, new Set());
    lengthsByStart.get(start).add(value.length);
  }
  for (let at = 0; at < text.length; at += 1) {
    for (const length of lengthsByStart.get(text.slice(at, at + 2)) ?? []) {
      const value = text.slice(at, at + length);
      if (values.has(value)) yield [at, value];
    }
  }
}

export async function anonymizeText(text, aliasFor, rawSettings = DEFAULT_SETTINGS) {
  const spans = detectSensitiveSpans(text, rawSettings);
  if (!spans.length) return { text, aliases: [] };

  // A value found once is replaced everywhere, also where no rule matches it.
  const values = new Map();
  for (const span of spans) {
    const value = text.slice(span.start, span.end);
    if (!values.has(value)) values.set(value, span.label);
  }
  const repeated = [];
  for (const [offset, value] of occurrences(text, values)) {
    const end = offset + value.length;
    // "Li" must not rewrite "Limits"; "Müller" must still cover "Müllers".
    if (value.length < 4
      && (WORD_CHARACTER.test(text[offset - 1] ?? "") || WORD_CHARACTER.test(text[end] ?? ""))) continue;
    repeated.push({ start: offset, end, label: values.get(value) });
  }

  const aliases = new Set();
  const output = [];
  let position = 0;
  for (const span of mergeSpans([...spans, ...outsideAliases(repeated, text, rangesOf(text, ALIAS))])) {
    const alias = await aliasFor(span.label, text.slice(span.start, span.end));
    aliases.add(alias);
    output.push(text.slice(position, span.start), alias);
    position = span.end;
  }
  output.push(text.slice(position));
  return { text: output.join(""), aliases: [...aliases] };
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
