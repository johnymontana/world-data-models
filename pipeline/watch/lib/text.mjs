// Text from feeds, registries and indexes is written by strangers. Everything
// in this file turns such text into something safe to print in an issue.

const ZWSP = '\u200b';

/** Markdown-significant ASCII punctuation (CommonMark lets each be escaped). */
const PUNCTUATION = /[\\`*_{}[\]()#+\-.!|~$^=]/g;

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘' };

/** Decode the handful of entities registries and feeds use. One pass only. */
export function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (whole, name) => {
    if (name[0] === '#') {
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/**
 * One line of plain text: tags removed, entities decoded, white space collapsed,
 * length capped. Characters a reader cannot see (format and tag characters,
 * direction marks, variation selectors, private use, lone surrogates) are
 * removed, so a title cannot carry text that only a program would notice. Not
 * yet safe for Markdown: see `md`.
 */
export function plain(value, max = 300) {
  const text = decodeEntities(String(value ?? '').replace(/<\/?[a-z][^<>]{0,200}>/gi, ''))
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/[\p{Cf}\p{Co}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : text;
}

/** Stop GitHub turning plain text into mentions, references, links or emoji. */
function defuse(text) {
  return text
    .replace(/@/g, `@${ZWSP}`)
    .replace(/#(?=\d)/g, `#${ZWSP}`)
    .replace(/\b(GH-)(?=\d)/gi, `$1${ZWSP}`)
    .replace(/:\/\//g, `:${ZWSP}//`)
    .replace(/\b(www)\./gi, `$1${ZWSP}.`)
    .replace(/:(?=[a-z0-9_+-]+:)/gi, `:${ZWSP}`)
    .replace(/(^|\s)\/(?=[a-z])/gi, `$1/${ZWSP}`);
}

/** Untrusted text, ready to sit inside a line of GitHub Markdown. */
export function md(value, max = 300) {
  return defuse(plain(value, max))
    .replace(PUNCTUATION, '\\$&')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Untrusted text for an issue title, which GitHub does not render as Markdown. */
export function titleText(value, max = 120) {
  return defuse(plain(value, max)).replace(/[`<>]/g, '');
}

/** An https URL as a Markdown autolink, or null when it is not one. */
export function link(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const href = url.href.replace(/[<>\s`"|]/g, encodeURIComponent);
    return href.length <= 500 ? `<${href}>` : null;
  } catch {
    return null;
  }
}
