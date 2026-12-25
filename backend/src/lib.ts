// Shared constants, errors and validation helpers.
// Parts adapted from the anki-fly friends backend (MIT, same author): token/code generation,
// constant-time compare, ISO week keys and the strict body parser.
import catalog from "../shared/catalog.json";

/** An error that becomes a JSON reply `{ ok: false, error, message }` with the given HTTP status. */
export class HttpError extends Error {
  constructor(
    public status: number,
    public error: string,
    message: string,
    public headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export const SERVICE = "tabbi-friends";
export const CATALOG = catalog;
export const SPECIES = catalog.species as readonly string[];
export const STATUSES = catalog.statuses as readonly string[];
export const STUDY_METHODS = catalog.studyMethods as readonly string[];
export const COSTUMES = catalog.costumes as readonly string[];
export const ACCESSORIES = catalog.accessories as readonly string[];
export const BREEDS = catalog.breeds as Record<string, readonly string[]>;
/** Costume and accessory ids that can be upgraded to Radiant, and the intensities their effect can play at. */
export const RADIANT_ITEMS = catalog.radiantItems as readonly string[];
export const RADIANT_INTENSITIES = catalog.radiantIntensities as readonly string[];
/** Nameplate color ids a profile may name (protocol 3); plain is the default. */
export const NAMEPLATES = catalog.nameplates as readonly string[];

export const MAX_NAME = catalog.limits.nameMaxLength;
export const MAX_PET_NAME = catalog.limits.petNameMaxLength;
/** The highest Study Level kept: a sent level is clamped to 0...this, since it is only ever displayed. */
export const MAX_STUDY_LEVEL = catalog.limits.maxStudyLevel;
export const MAX_COLORS = catalog.limits.maxColors;
export const MAX_ACCESSORIES = catalog.limits.maxAccessories;
export const MAX_RADIANT = catalog.limits.maxRadiant;
export const MAX_FRIENDS = catalog.limits.maxFriends;
export const MAX_PARTY_MEMBERS = catalog.limits.maxPartyMembers;
export const PARTY_IDLE_EXPIRY_S = catalog.limits.partyIdleExpirySeconds;
/** Recommended heartbeat interval per status; statuses without one (offline) send no heartbeats. */
export const HEARTBEAT_SECONDS = catalog.heartbeatSeconds as Record<string, number | undefined>;

/** Requests per minute per token. */
export const RATE_LIMIT_PER_MIN = 60;
/** Registrations per minute per client IP (unauthenticated). */
export const REGISTER_PER_MIN = 10;
/**
 * Failed authentications (a missing, malformed or unknown token) per minute per client IP. Counted
 * per IP rather than per token, since a guesser sends a different token every time.
 */
export const AUTH_FAILURES_PER_MIN = 60;
/**
 * The Party protocol this server speaks, and the oldest it still serves. A client names its own in the
 * PROTOCOL_HEADER of every request; a request without one is protocol 1 (the apps up to 1.0.0). See
 * docs/party-compatibility.md: the server never drops what an older protocol sends or expects.
 * Protocol 2 added friend requests; protocol 3 adds the optional `studyLevel` and `nameplate` profile
 * fields (the Study Level, shown to friends and never trusted for anything but display); protocol 4 adds
 * Study Crews.
 */
export const PROTOCOL_VERSION = 4;
export const MIN_PROTOCOL_VERSION = 1;
export const PROTOCOL_HEADER = "Tabbi-Protocol";
/** The first protocol whose apps show friend requests. Users on an older one get instant friendships. */
export const FRIEND_REQUESTS_PROTOCOL = 2;

/**
 * The protocol a request says its client speaks: the header's integer, or 1 without one. A value this
 * server does not know yet is capped at PROTOCOL_VERSION; anything unreadable counts as 1.
 */
export function clientProtocol(req: Request): number {
  const raw = req.headers.get(PROTOCOL_HEADER)?.trim() ?? "";
  if (!/^[0-9]{1,4}$/.test(raw)) return MIN_PROTOCOL_VERSION;
  return Math.min(Math.max(Number(raw), MIN_PROTOCOL_VERSION), PROTOCOL_VERSION);
}

/** New friend requests per minute per user, on top of the general limit; one takes a typed or pasted code. */
export const FRIEND_REQUESTS_PER_MIN = 10;
/** New friend requests one user can send per UTC day. Stops one user from requesting everyone whose code leaked. */
export const FRIEND_REQUESTS_PER_DAY = 50;
/** Requests one user can have waiting at once (declined ones included, which still read as sent). */
export const MAX_PENDING_REQUESTS = 50;
/** A request nobody answered (or that was declined) goes away after this many days. */
export const FRIEND_REQUEST_EXPIRY_DAYS = 30;
export const MAX_BODY_BYTES = 4096;
/**
 * Mac tokens kept per account besides the first Mac's. Each sign-in to an existing account adds one,
 * so the oldest goes once there are more: a Mac that was wiped never signs out, and an account signing
 * in over and over must not grow storage without bound.
 */
export const MAX_DEVICE_TOKENS = 20;

export const DEFAULT_NAME = "student";
export const DEFAULT_PET_NAME = "buddy";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no I, O, 0, 1: easy to read aloud
export const FRIEND_CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;
export const PARTY_CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
export const TOKEN_RE = /^[0-9a-f]{64}$/;

export const nowS = (): number => Math.floor(Date.now() / 1000);

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return hex(new Uint8Array(digest));
}

/** 256-bit secret token, 64 hex chars. Only its SHA-256 is stored server side. */
export function newToken(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

/** Unbiased CSPRNG code from a 32-symbol alphabet (256 is a multiple of 32, so `b % 32` has no bias). */
export function newCode(length: number): string {
  const buf = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(buf, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

/** ISO-8601 week key (e.g. `2026-W40`) of a `YYYY-MM-DD` calendar day. Weeks start on Monday. */
export function isoWeekKeyOfDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  const dayNum = t.getUTCDay() || 7; // Mon=1 .. Sun=7
  t.setUTCDate(t.getUTCDate() + 4 - dayNum); // the Thursday of this ISO week decides the year
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((t.getTime() - yearStart) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export function utcDay(unixS: number): string {
  return new Date(unixS * 1000).toISOString().slice(0, 10);
}

/** The seven `YYYY-MM-DD` days (Monday to Sunday) of the ISO week that contains `day`. */
export function isoWeekDays(day: string): string[] {
  const start = Date.parse(day + "T00:00:00Z") / 1000;
  const weekday = new Date(start * 1000).getUTCDay() || 7; // Mon=1 .. Sun=7
  return Array.from({ length: 7 }, (_, i) => utcDay(start + (i + 1 - weekday) * 86_400));
}

/** Earliest and latest UTC offsets in use (UTC-12 to UTC+14), in seconds. */
const MIN_UTC_OFFSET_S = -12 * 3600;
const MAX_UTC_OFFSET_S = 14 * 3600;

/**
 * A client's local calendar day (`YYYY-MM-DD`). It must be a real date that is "today" somewhere on
 * Earth right now, which rejects bad clocks and backdating while allowing every time zone.
 */
export function parseDay(v: unknown, now: number): string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw invalid("day");
  const start = Date.parse(v + "T00:00:00Z") / 1000;
  if (!Number.isFinite(start) || utcDay(start) !== v) throw invalid("day");
  if (start > now + MAX_UTC_OFFSET_S || start + 86_400 <= now + MIN_UTC_OFFSET_S) throw invalid("day");
  return v;
}

// ---------- validation ----------

export type Obj = Record<string, unknown>;

const invalid = (field: string) => new HttpError(400, "invalid_field", `invalid ${field}`);

/** Parses a JSON object body and rejects any key outside `allowed`. An empty body is `{}`. */
export function parseBodyObject(raw: string, allowed: readonly string[], maxBytes = MAX_BODY_BYTES): Obj {
  if (new TextEncoder().encode(raw).byteLength > maxBytes) throw new HttpError(413, "body_too_large", "body too large");
  let body: unknown;
  try {
    body = raw.trim() === "" ? {} : JSON.parse(raw);
  } catch {
    throw new HttpError(400, "invalid_json", "invalid JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "invalid_json", "body must be a JSON object");
  }
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) throw new HttpError(400, "unknown_field", `unknown field: ${k}`);
  }
  return body as Obj;
}

export async function readBody(req: Request, allowed: readonly string[], maxBytes = MAX_BODY_BYTES): Promise<Obj> {
  return parseBodyObject(await readText(req, maxBytes), allowed, maxBytes);
}

/**
 * The body as text, read no further than `maxBytes`. `Content-Length` is only a hint (a chunked body
 * has none), so the stream itself is counted and cancelled once it runs over, instead of buffering
 * whatever a client sends before checking its size.
 */
export async function readText(req: Request, maxBytes: number): Promise<string> {
  const tooLarge = () => new HttpError(413, "body_too_large", "body too large");
  const len = req.headers.get("content-length");
  if (len && Number(len) > maxBytes) throw tooLarge();
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/**
 * The client a per-IP rate limit counts: the IPv4 address, or the /64 prefix of an IPv6 address
 * (one subscriber usually gets a whole /64, so counting single addresses would let one client rotate
 * through billions of them). `unknown` when Cloudflare sent no address.
 */
export function clientKey(req: Request): string {
  const ip = (req.headers.get("CF-Connecting-IP") ?? "").trim().toLowerCase();
  if (ip === "") return "unknown";
  if (!ip.includes(":")) return ip.slice(0, 45);
  const [head, tail = ""] = ip.split("::", 2);
  const headGroups = head === "" ? [] : head.split(":");
  const tailGroups = tail === "" ? [] : tail.split(":");
  const last = tailGroups.at(-1) ?? headGroups.at(-1) ?? "";
  if (last.includes(".")) return last.slice(0, 45); // IPv4-mapped (::ffff:a.b.c.d)
  const groups = ip.includes("::")
    ? [...headGroups, ...Array<string>(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill("0"), ...tailGroups]
    : headGroups;
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return ip.slice(0, 45);
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":") + "::/64";
}

/** Strips control and invisible characters, trims, caps the length. Empty becomes `undefined`. */
export function cleanText(v: unknown, field: string, max: number): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw invalid(field);
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2066-\u2069\ufeff]/g, "").trim();
  if ([...s].length > max) throw new HttpError(400, "invalid_field", `${field} must be at most ${max} characters`);
  return s === "" ? undefined : s;
}

export function oneOf(v: unknown, list: readonly string[], field: string): string {
  if (typeof v !== "string" || !list.includes(v)) throw invalid(field);
  return v;
}

export function int(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw invalid(field);
  return v;
}

/**
 * An integer clamped to min...max: a whole JSON number out of range is pulled in rather than refused
 * (for display-only values such as the Study Level), while anything that is not a whole number is.
 */
export function clampedInt(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isInteger(v)) throw invalid(field);
  return Math.min(Math.max(v, min), max);
}

/** Up to `MAX_COLORS` `#RRGGBB` strings, normalized to upper case. */
export function parseColors(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > MAX_COLORS) throw invalid("colors");
  return v.map((c) => {
    if (typeof c !== "string" || !/^#[0-9a-fA-F]{6}$/.test(c)) throw invalid("colors");
    return c.toUpperCase();
  });
}

/** Up to `MAX_ACCESSORIES` distinct accessory ids from the catalog. */
export function parseAccessories(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > MAX_ACCESSORIES) throw invalid("accessories");
  const out: string[] = [];
  for (const a of v) {
    const id = oneOf(a, ACCESSORIES, "accessories");
    if (out.includes(id)) throw invalid("accessories");
    out.push(id);
  }
  return out;
}

/**
 * The Radiant items a pet wears, each `<item id>:<intensity>`. Only a non-array is refused: a newer app
 * may know Radiant items or intensities this server does not, so an entry that is not a string, not of
 * that form, or names an item or intensity outside the catalog is dropped instead. The first entry per
 * item wins, at most `MAX_RADIANT` are kept (in the order sent), and the result is sorted.
 */
export function parseRadiant(v: unknown): string[] {
  if (!Array.isArray(v)) throw invalid("radiant");
  const byItem = new Map<string, string>();
  for (const entry of v) {
    if (byItem.size >= MAX_RADIANT) break;
    if (typeof entry !== "string") continue;
    const parts = entry.split(":");
    if (parts.length !== 2) continue;
    const [item, intensity] = parts;
    if (!RADIANT_ITEMS.includes(item) || !RADIANT_INTENSITIES.includes(intensity) || byItem.has(item)) continue;
    byItem.set(item, entry);
  }
  return [...byItem.values()].sort();
}

export function parseFriendCode(v: unknown): string {
  if (typeof v !== "string") throw invalid("code");
  const c = v.trim().toUpperCase();
  if (!FRIEND_CODE_RE.test(c)) throw invalid("code");
  return c;
}

export function parsePartyCode(v: unknown): string {
  if (typeof v !== "string") throw invalid("party code");
  const c = v.trim().toUpperCase();
  if (!PARTY_CODE_RE.test(c)) throw invalid("party code");
  return c;
}
