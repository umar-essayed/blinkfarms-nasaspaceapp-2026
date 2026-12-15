// Deep-link target validation (r12-states), pure and unit-tested.
//
// A `next` target is honored only when it is a same-site absolute path.
// Anything else (protocol-relative, absolute URL, backslash tricks,
// control chars) falls back — an open redirect on the login page would
// be worse than dropping the deep link.
export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw;
  try {
    value = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!value.startsWith('/') || value.startsWith('//')) return null;
  if (/[\s\\]/.test(value) || /[\u0000-\u001f\u007f]/.test(value)) return null;
  if (value === '/login' || value.startsWith('/login?')) return null;
  return value;
}
