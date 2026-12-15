// ==============================================================================
// BlinkFarms — deterministic chat titles (no model, no network)
//
// A chat is named from its first meaningful user message, the moment that
// message is sent: greetings/fillers are stripped, links and markdown are
// removed, digits are normalized to Western numerals, and the result is cut
// at a word boundary. A greeting-only (or link-only / numbers-only) message
// yields null, so the chat keeps the localized "New chat" placeholder until
// a real question arrives — the placeholder itself is never stored, so it
// can never leak Arabic into English mode (or the reverse) after a switch.
//
// Manual rename always wins: applyAutoTitle never overwrites a manual title
// or an already-derived one. Pure module; tests run offline.
// ==============================================================================

export type TitleSource = 'auto' | 'manual';

export const CHAT_TITLE_MAX_CHARS = 42;
export const CHAT_TITLE_MAX_WORDS = 7;
export const MANUAL_TITLE_MAX_CHARS = 80;

const PLACEHOLDERS = new Set(['محادثة جديدة', 'new chat', 'المساعد', 'assistant']);

export function isPlaceholderTitle(title: unknown): boolean {
  return typeof title !== 'string' || PLACEHOLDERS.has(title.trim().toLowerCase());
}

/** Display title: the stored name, or the placeholder in the CURRENT language. */
export function displayChatTitle(title: unknown, lang: 'ar' | 'en'): string {
  if (typeof title === 'string' && title.trim() && !isPlaceholderTitle(title)) {
    return title.trim();
  }
  return lang === 'ar' ? 'محادثة جديدة' : 'New chat';
}

// Bidi controls / zero-width marks must never reach a title: they can flip
// the visual order of the header and the conversation list.
// Latin + Arabic letters (explicit ranges: tsconfig typechecks at ES5,
// so no /u flag or \p{...} classes anywhere in this module).
const HAS_LETTER = /[A-Za-z\u00C0-\u024F\u0621-\u064A\u066E-\u06D3]/;

const BIDI_AND_ZW = /[\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069\u200B-\u200D\uFEFF]/g;

function normalizeDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (d) => {
    const code = d.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

/** Comparison form for greeting matching only; never displayed. */
function normalizeToken(token: string): string {
  return token
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[إأآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/^[^\w\u00C0-\u024F\u0621-\u064A\u066E-\u06D3]+|[^\w\u00C0-\u024F\u0621-\u064A\u066E-\u06D3]+$/g, '');
}

// Leading greetings/fillers, as normalized token phrases (longest first so
// "السلام عليكم ورحمة الله وبركاته" is not cut after two words).
const LEADING_PHRASES: string[][] = [
  ['السلام', 'عليكم', 'ورحمه', 'الله', 'وبركاته'],
  ['السلام', 'عليكم', 'ورحمه', 'الله'],
  ['i', 'want', 'to', 'ask'],
  ['السلام', 'عليكم'],
  ['وعليكم', 'السلام'],
  ['اهلا', 'وسهلا'],
  ['اهلا', 'بك'],
  ['اهلا', 'بيك'],
  ['مرحبا', 'بك'],
  ['صباح', 'الخير'],
  ['صباح', 'النور'],
  ['مساء', 'الخير'],
  ['مساء', 'النور'],
  ['عامل', 'ايه'],
  ['عامله', 'ايه'],
  ['اخبارك', 'ايه'],
  ['لو', 'سمحت'],
  ['من', 'فضلك'],
  ['عايز', 'اسال'],
  ['عايزه', 'اسال'],
  ['حابب', 'اسال'],
  ['عندي', 'سوال'],
  ['good', 'morning'],
  ['good', 'afternoon'],
  ['good', 'evening'],
  ['can', 'you'],
  ['could', 'you'],
  ['اهلا'],
  ['مرحبا'],
  ['هلا'],
  ['ازيك'],
  ['اخبارك'],
  ['سوال'],
  ['hello'],
  ['hi'],
  ['hey'],
  ['greetings'],
  ['please'],
  ['question'],
];

function stripLeadingPhrases(text: string): string {
  let tokens = text.split(/\s+/).filter(Boolean);
  let changed = true;
  while (changed && tokens.length) {
    changed = false;
    const normalized = tokens.map(normalizeToken);
    for (const phrase of LEADING_PHRASES) {
      if (
        phrase.length <= tokens.length &&
        phrase.every((word, i) => normalized[i] === word)
      ) {
        tokens = tokens.slice(phrase.length);
        changed = true;
        break;
      }
    }
  }
  return tokens.join(' ');
}

function capTitle(text: string, maxChars: number, maxWords: number): string {
  const words = text.split(/\s+/).filter(Boolean).slice(0, maxWords);
  let out = '';
  for (const word of words) {
    const next = out ? `${out} ${word}` : word;
    if (Array.from(next).length > maxChars) break;
    out = next;
  }
  if (!out && words.length) {
    // One very long word: hard cut by code point, never mid-surrogate.
    out = Array.from(words[0]).slice(0, maxChars).join('');
  }
  return out.replace(/[؟?!.،,؛;:…\-–—\s]+$/, '').trim();
}

/**
 * Derive a chat title from one user message, or null when the message
 * carries no nameable content (empty, greeting-only, link-only,
 * numbers/punctuation only). Deterministic: same input, same title.
 */
export function deriveChatTitle(message: unknown): string | null {
  if (typeof message !== 'string') return null;
  let text = normalizeDigits(message.replace(BIDI_AND_ZW, ' '));
  text = text
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\bwww\.\S+/gi, ' ')
    .replace(/[\uD83C-\uD83E][\uDC00-\uDFFF]|[\u2600-\u27BF\uFE0F]/g, ' ')
    .replace(/[#>*_`~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\d+[.)-]\s*/, '')
    .replace(/^[«»"“”'‘’(\[]+|[»"”'’)\]]+$/g, '')
    .trim();
  if (!text) return null;

  text = stripLeadingPhrases(text)
    .replace(/^[،,؛;:.\-–—\s]+/, '')
    .trim();
  if (!text || !HAS_LETTER.test(text)) return null;

  // First sentence only, when it is substantial enough to stand as a name.
  const firstSentence = text.match(/^(.{12,}?)[؟?!.…](?:\s|$)/);
  if (firstSentence) text = firstSentence[1];

  text = text.replace(/[،,؛;]/g, ' ').replace(/\s+/g, ' ').trim();
  const title = capTitle(text, CHAT_TITLE_MAX_CHARS, CHAT_TITLE_MAX_WORDS);
  if (!title || !HAS_LETTER.test(title)) return null;
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/** Clean a user-typed title; null when nothing usable remains. */
export function cleanManualTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = normalizeDigits(raw.replace(BIDI_AND_ZW, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || !/[0-9A-Za-z\u00C0-\u024F\u0621-\u064A\u066E-\u06D3]/.test(text)) return null;
  const capped = capTitle(text, MANUAL_TITLE_MAX_CHARS, Number.MAX_SAFE_INTEGER);
  return capped || null;
}

export interface TitledSessionLike {
  title?: unknown;
  titleSource?: unknown;
  messages?: unknown;
}

/**
 * Resolve the stored title of a loaded session. Sessions saved before
 * titleSource existed were all auto-titled by a crude 28-char cut (a
 * greeting often became the permanent name), so they are re-derived from
 * the first meaningful user message. Manual titles are trusted as-is.
 */
export function resolveSessionTitle(
  session: TitledSessionLike
): { title: string; titleSource: TitleSource } {
  if (session.titleSource === 'manual') {
    const manual = cleanManualTitle(session.title);
    if (manual) return { title: manual, titleSource: 'manual' };
  }
  if (
    session.titleSource === 'auto' &&
    typeof session.title === 'string' &&
    session.title.trim() &&
    !isPlaceholderTitle(session.title)
  ) {
    return { title: session.title.trim(), titleSource: 'auto' };
  }
  const messages = Array.isArray(session.messages) ? session.messages : [];
  for (const m of messages) {
    if (m && typeof m === 'object' && (m as { sender?: unknown }).sender === 'user') {
      const derived = deriveChatTitle((m as { content?: unknown }).content);
      if (derived) return { title: derived, titleSource: 'auto' };
    }
  }
  return { title: '', titleSource: 'auto' };
}

/**
 * Name an unnamed chat from a just-sent user message. Never overwrites a
 * manual title or an existing derived title; a greeting-only message
 * leaves the chat unnamed so the next real question can name it.
 */
export function applyAutoTitle<T extends { title: string; titleSource?: TitleSource }>(
  session: T,
  userText: string
): T {
  if (session.titleSource === 'manual' || session.title.trim()) return session;
  const derived = deriveChatTitle(userText);
  return derived ? { ...session, title: derived, titleSource: 'auto' as TitleSource } : session;
}
