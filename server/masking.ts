/**
 * Control 5: DATA PROTECTION (C1.1). Replaces API keys, passwords, and Social
 * Security numbers in text.
 *
 * The server masks every typed message before Gemini and before storing it.
 * The page also uses this file, so the screen shows what was really sent, but
 * nothing relies on the page doing so.
 *
 * This is pattern matching. It misses secrets with no known shape or label, and
 * sometimes masks harmless text. Masking twice gives the same result as once.
 */
const API_KEY = '[API_KEY_MASKED]';
const PASSWORD = '[PASSWORD_MASKED]';
const SSN = '[SSN_MASKED]';

const PRIVATE_KEY_BLOCK =
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g;

/** Keys that are recognizable without a label. */
const KNOWN_KEYS = new RegExp(
  [
    'AIza[\\w-]{20,}', // Google
    '(?<!\\w)AQ\\.[\\w-]{20,}', // Google, newer format
    '(?<!\\w)ya29\\.[\\w-]{20,}', // Google OAuth
    '(?<!\\w)sk-[\\w-]{12,}', // OpenAI, Anthropic
    '(?<!\\w)[spr]k_(?:live|test)_\\w{8,}', // Stripe
    'gh[pousr]_\\w{20,}', // GitHub
    'github_pat_\\w{20,}',
    'glpat-[\\w-]{16,}', // GitLab
    'xox[a-z]-[\\w-]{10,}', // Slack
    '(?<!\\w)(?:AKIA|ASIA)[A-Z0-9]{16}(?!\\w)', // AWS
    '(?<!\\w)(?:hf|npm)_\\w{20,}', // Hugging Face, npm
    '(?<!\\w)eyJ[\\w-]{5,}\\.[\\w-]{5,}\\.[\\w-]*', // JSON Web Token
  ].join('|'),
  'g'
);

const BEARER_TOKEN = /(\bbearer[ \t]{1,5})(?=[a-z._~+/-]{0,200}\d)[\w.~+/-]{12,}=*/gi;

/** The password in "scheme://user:password@host". */
const URL_PASSWORD = /(:\/\/[^\s:/@]{0,100}:)[^\s@]{1,200}(?=@)/g;

const PASSWORD_LABEL = 'pass(?:word|wd|phrase|code)s?|pwd|(?<![a-z])pass';
const KEY_LABEL =
  '(?:api|access|secret|private|signing|encryption)[ _-]?key' +
  '|(?:api|access|auth|refresh|bearer|session)[ _-]?token|secret';

/** Allows "password for the admin account is ...". */
const LABEL_DETAIL = '(?:[ \\t]{1,5}(?:for|to|on|of)(?:[ \\t]{1,5}[\\w.@-]{1,40}){1,3}?)?';
const QUOTED = '"[^"\\n]+"|\'[^\'\\n]+\'|`[^`\\n]+`|\u201C[^\u201D\\n]+\u201D';
/** The next word has a digit or symbol, as most secrets do. */
const HAS_SYMBOL = '(?=\\S{0,200}?[\\d@#$%^&*_+=~])';
const NOT_MASKED = '(?![:=>\\s"\'`\u201C]{0,10}\\[(?:API_KEY|PASSWORD|SSN)_MASKED\\])';

/**
 * A label and then a value. After ":" or "=" any value counts. After "is", or
 * only a space, it must be quoted or look like a secret, so that "the password
 * is stored in plain text" can still be discussed.
 */
const LABELED = new RegExp(
  `((?:(${PASSWORD_LABEL})|${KEY_LABEL})["'\`]?)(?:` +
    `(${LABEL_DETAIL}\\s{0,5}(?:is|was)?\\s{0,5}[:=]{1,3}>?\\s{0,5})${NOT_MASKED}(?:${QUOTED}|\\S+)` +
    `|(${LABEL_DETAIL}[ \\t]{1,5}(?:is|was)[ \\t]{1,5})${NOT_MASKED}(?:${QUOTED}|${HAS_SYMBOL}\\S{4,})` +
    `|([ \\t]{1,5})${NOT_MASKED}${HAS_SYMBOL}\\S{6,}` +
    ')',
  'gi'
);

/** The same separator is required twice, so ZIP+4 "12345-6789" is left alone. */
const SSN_SEPARATED =
  /(?<!\d)\d{3}([ \t\u00A0]?[-.\u2010-\u2015][ \t\u00A0]?|[ \t\u00A0])\d{2}\1\d{4}(?!\d)/g;
const SSN_PLAIN = /(?<![\w.])\d{9}(?!\w)/g;
const SSN_LABELED =
  /((?:ssn|social security)[^\d\n]{0,30})\d(?:[ \t.-]?\d){8}(?!\d)/gi;

export function maskSensitiveText(text: string): string {
  return text
    .replace(PRIVATE_KEY_BLOCK, API_KEY)
    .replace(KNOWN_KEYS, API_KEY)
    .replace(BEARER_TOKEN, `$1${API_KEY}`)
    .replace(URL_PASSWORD, `$1${PASSWORD}`)
    .replace(LABELED, maskLabeled)
    .replace(SSN_LABELED, `$1${SSN}`)
    .replace(SSN_SEPARATED, SSN)
    .replace(SSN_PLAIN, SSN);
}

/**
 * The kinds of secret that were masked, for the audit log. The page usually
 * masks first, so this looks for the markers instead of comparing texts. A user
 * who types a marker is counted too.
 */
export function maskedKinds(maskedText: string) {
  const kinds = [
    ['api_key_masked', API_KEY],
    ['password_masked', PASSWORD],
    ['ssn_masked', SSN],
  ] as const;
  return kinds.filter(([, marker]) => maskedText.includes(marker)).map(([kind]) => kind);
}

/** Keeps the label and separator, whichever of the three forms matched. */
function maskLabeled(
  _match: string,
  label: string,
  passwordLabel: string | undefined,
  afterSign: string | undefined,
  afterIs: string | undefined,
  afterSpace: string | undefined
): string {
  const separator = afterSign ?? afterIs ?? afterSpace ?? '';
  return `${label}${separator}${passwordLabel ? PASSWORD : API_KEY}`;
}
