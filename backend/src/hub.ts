/**
 * The Hub: one SQLite-backed Durable Object that owns all state (users, friends, presence, parties,
 * daily study minutes, Study Crews).
 *
 * Why a single object: it gives strongly consistent, transactional state (symmetric friendships and
 * party capacity cannot race), and on the Workers Free plan one always-warm object costs at most
 * 86,400 s x 128 MB = 11,059 GB-s/day, inside the 13,000 GB-s/day allowance. Sharding into many
 * objects would multiply that duration. See README.md "Free-tier math".
 *
 * Rate-limit counters live in memory: there is exactly one instance, so they are exact while it is
 * alive, and keeping them out of SQLite saves a billed row write on every request.
 */
import { DurableObject } from "cloudflare:workers";
import { AdminSecrets, exportTables, isAdminToken, notFound, parseRestore } from "./admin";
import {
  AUTH_FAILURES_PER_MIN, DEFAULT_NAME, DEFAULT_PET_NAME, FRIEND_REQUESTS_PER_DAY, FRIEND_REQUESTS_PER_MIN, FRIEND_REQUEST_EXPIRY_DAYS,
  FRIEND_REQUESTS_PROTOCOL, HttpError, MAX_DEVICE_TOKENS, MAX_FRIENDS, MAX_PARTY_MEMBERS, MAX_PENDING_REQUESTS, PARTY_IDLE_EXPIRY_S,
  RATE_LIMIT_PER_MIN, REGISTER_PER_MIN, FRIEND_CODE_RE, TOKEN_RE,
  clientKey, clientProtocol, int, isoWeekDays, isoWeekKeyOfDay, newCode, newToken, nowS, parseFriendCode, readBody, readText, sha256Hex, utcDay,
} from "./lib";
import { PROFILE_FIELDS, Profile, applyProfilePatch, defaultProfile, parseProfilePatch, sameProfile } from "./profile";
import { json } from "./http";
import { errorFields, logEvent, routeOf } from "./log";
import { readCohort, readGrant, parseGrantItem } from "./grants";
import { FOUNDING, FoundingVars, badgesOf, foundingEnd, isFounding, itemsOf } from "./entitlements";
import { SYNC_PUT_PER_MIN, etag, parseIfMatch, readSyncDocument } from "./sync";
import {
  APPLE_AUTH_FIELDS, APPLE_AUTH_PER_MIN, APPLE_CLIENT_ID, AppleSecrets, exchangeAuthorizationCode, parseAppleAuth,
  revokeRefreshToken, invalidToken, verifyIdentityToken,
} from "./apple";
import {
  MAX_CALLBACK_BYTES, WEB_CALLBACK_PATH, WEB_CODE_TTL_S, WEB_TOKEN_FIELDS, WEB_TOKEN_PATH, WebAuthVars, appRedirect,
  parseWebCallback, parseWebToken, servicesId, webNonce,
} from "./webauth";
import { PRESENCE_FIELDS, Presence, heartbeatSeconds, isOnline, parseHeartbeat, presenceChanged, publicPresence } from "./presence";
import { STUDY_DAY_RETENTION_DAYS, rankEntries } from "./leaderboard";
import {
  ADMIN_REPORTS_PAGE, MAX_BLOCKS, MAX_REPORTS_PER_DAY, REPORTS_PER_MIN, REPORT_FIELDS, parseReport,
} from "./moderation";
import {
  ADMIN_SUGGESTIONS_PAGE, MAX_SUGGESTIONS_PER_DAY, SUGGESTIONS_PER_DAY, SUGGESTIONS_PER_MIN, SUGGESTION_RETENTION_DAYS, THANKS_URL,
  formErrorPage, isFormPost, parseSuggestion, readSuggestionBody,
} from "./suggestions";
import {
  ADMIN_CRASHES_PAGE, CRASHES_PER_DAY, CRASHES_PER_MIN, CRASH_RETENTION_DAYS, MAX_CRASHES_PER_DAY, parseCrash, readCrashBody,
} from "./crashes";
import {
  PUBLIC_STATS_PER_MIN, PUBLIC_STATS_TTL_S, PublicMetric, activeCounts, parsePublicMetric, publicBadge, signupsByDay,
  signupsSince,
} from "./stats";
import {
  APP_STORE_UNITS_MAX, DOWNLOADS_PER_MIN, DOWNLOADS_REPO, DOWNLOADS_RETRY_S, DOWNLOADS_TTL_S, Downloads, DownloadsSecrets,
  RELEASE_PAGES_MAX, StoredCount, countDownloads, downloadsBadge, downloadMilestone, fetchReleases,
} from "./downloads";
import { JOIN_FIELDS, PARTY_TOUCH_S, PartySession, SESSION_FIELDS, parseJoin, parseSession, partyExpired } from "./party";
import { CREWS_SCHEMA, CrewService } from "./crewService";

export interface Env extends AppleSecrets, AdminSecrets, WebAuthVars, DownloadsSecrets, FoundingVars {
  HUB: DurableObjectNamespace<Hub>;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  code        TEXT PRIMARY KEY,
  token_hash  TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  pet_name    TEXT NOT NULL,
  species     TEXT NOT NULL,
  breed       TEXT NOT NULL,
  colors      TEXT NOT NULL,
  costume     TEXT NOT NULL,
  accessories TEXT NOT NULL,
  points      INTEGER NOT NULL,
  level       INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
-- Friendships are symmetric and stored in both directions, so "my friends" is one indexed range scan.
CREATE TABLE IF NOT EXISTS friends (
  a          TEXT NOT NULL,
  b          TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
) WITHOUT ROWID;
-- Last persisted heartbeat per user. The live copy is in Hub memory; see Hub.heartbeat for when it is flushed.
CREATE TABLE IF NOT EXISTS presence (
  code            TEXT PRIMARY KEY,
  status          TEXT NOT NULL,
  method          TEXT,
  phase_ends_at   INTEGER,
  session_minutes INTEGER NOT NULL,
  today_minutes   INTEGER NOT NULL,
  streak_days     INTEGER NOT NULL,
  day             TEXT NOT NULL,
  last_seen       INTEGER NOT NULL
) WITHOUT ROWID;
-- Study minutes per user per local calendar day (the last todayMinutes reported for that day), kept
-- for STUDY_DAY_RETENTION_DAYS. The weekly leaderboard sums one ISO week of these.
CREATE TABLE IF NOT EXISTS study_days (
  code    TEXT NOT NULL,
  day     TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  PRIMARY KEY (code, day)
) WITHOUT ROWID;
-- A party and its optional shared session (all three session columns are set together or all null).
CREATE TABLE IF NOT EXISTS parties (
  code                  TEXT PRIMARY KEY,
  host                  TEXT NOT NULL,
  created_at            INTEGER NOT NULL,
  last_active           INTEGER NOT NULL,
  session_method        TEXT,
  session_phase_ends_at INTEGER,
  session_started_at    INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS parties_by_last_active ON parties (last_active);
-- Keyed by user: a user is in at most one party at a time. A rowid table on purpose: the rowid breaks
-- ties between members who joined in the same second, so join order is stable.
CREATE TABLE IF NOT EXISTS party_members (
  code      TEXT PRIMARY KEY,
  party     TEXT NOT NULL,
  joined_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS party_members_by_party ON party_members (party, joined_at);
`;

/** Sign in with Apple accounts and their sync documents. */
const SYNC_SCHEMA = `
-- An Apple account maps Apple's stable user id (sub) to one friends user. No email or name is stored.
-- The refresh token from the authorization code exchange is kept only to revoke it when the account
-- is deleted; it is null when the exchange was skipped (Apple secrets unset) or failed.
CREATE TABLE apple_accounts (
  apple_sub     TEXT PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,
  refresh_token TEXT,
  created_at    INTEGER NOT NULL
) WITHOUT ROWID;
-- More tokens for a user, one per Mac that signed in to an existing account, so each Mac has its own
-- secret and none of them is ever sent back. users.token_hash stays the first Mac's token.
CREATE TABLE device_tokens (
  token_hash TEXT PRIMARY KEY,
  code       TEXT NOT NULL,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX device_tokens_by_code ON device_tokens (code);
-- The app's sync document (see sync.ts), stored as sent, with a revision for optimistic concurrency.
CREATE TABLE sync_documents (
  code       TEXT PRIMARY KEY,
  revision   INTEGER NOT NULL,
  document   TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;
`;

/** Moderation: blocks between users. */
const MODERATION_SCHEMA = `
-- A block hides two users from each other (friends, parties, leaderboard) and stops the blocked user
-- from adding the blocker or joining a party they host. Stored one way: only the blocker can lift it.
CREATE TABLE blocks (
  blocker    TEXT NOT NULL,
  blocked    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker, blocked)
) WITHOUT ROWID;
CREATE INDEX blocks_by_blocked ON blocks (blocked);
`;

/** Moderation: reports, bans and the names a maintainer took away. */
const REPORTS_SCHEMA = `
-- A user's report about another user. The reported user's name and pet name are copied as they were
-- when reported, since they may change before a maintainer reads it. Open while resolved_at is null;
-- resolution is dismissed, renamed or banned.
CREATE TABLE reports (
  id          INTEGER PRIMARY KEY,
  reporter    TEXT NOT NULL,
  reported    TEXT NOT NULL,
  reason      TEXT NOT NULL,
  note        TEXT,
  name        TEXT NOT NULL,
  pet_name    TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  resolved_at INTEGER,
  resolution  TEXT
);
CREATE INDEX reports_by_reporter ON reports (reporter, created_at);
CREATE INDEX reports_by_reported ON reports (reported);
-- A banned user keeps their data but cannot set a name or join parties, and no one else sees them.
CREATE TABLE bans (
  code       TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
-- The name and pet name a maintainer replaced with placeholders; the user cannot set them again.
CREATE TABLE name_holds (
  code       TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  pet_name   TEXT NOT NULL,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
`;

/** Apple identity tokens already used to sign in, so none of them signs in twice. */
const USED_IDENTITY_TOKENS_SCHEMA = `
-- The SHA-256 of each identity token that signed in, kept until the token would expire anyway.
CREATE TABLE used_identity_tokens (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX used_identity_tokens_by_expiry ON used_identity_tokens (expires_at);
`;

/**
 * Name holds become one row per replaced name, so a second rename or an account fold adds to what a
 * user cannot set again instead of overwriting it. Only names that were not the placeholders are held; the
 * placeholders are written out (not DEFAULT_NAME) because a shipped step must never change.
 */
const NAME_HOLDS_SCHEMA = `
-- One name (kind 'name') or pet name (kind 'pet') a maintainer replaced; the user cannot set it again.
CREATE TABLE name_holds_by_value (
  code       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('name', 'pet')),
  value      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (code, kind, value)
) WITHOUT ROWID;
INSERT OR IGNORE INTO name_holds_by_value (code, kind, value, created_at)
  SELECT code, 'name', name, created_at FROM name_holds WHERE name != 'student';
INSERT OR IGNORE INTO name_holds_by_value (code, kind, value, created_at)
  SELECT code, 'pet', pet_name, created_at FROM name_holds WHERE pet_name != 'buddy';
DROP TABLE name_holds;
ALTER TABLE name_holds_by_value RENAME TO name_holds;
`;

/** Limited edition items the maintainer granted (see grants.ts). */
const GRANTS_SCHEMA = `
-- One limited edition item id a user holds, as in accessory.backwardsCap. Free: never bought.
CREATE TABLE grants (
  code       TEXT NOT NULL,
  item       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (code, item)
) WITHOUT ROWID;
`;

/** The recommendations inbox (see suggestions.ts). Not linked to any user: the form needs no account. */
const SUGGESTIONS_SCHEMA = `
-- An idea sent through the website's Suggest form, with the optional address to reply to.
CREATE TABLE suggestions (
  id         INTEGER PRIMARY KEY,
  category   TEXT NOT NULL,
  message    TEXT NOT NULL,
  email      TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX suggestions_by_created_at ON suggestions (created_at);
`;

/** Which Tabbi a suggestion came from, when the app opened the Suggest form (see suggestions.ts). */
const SUGGESTION_APP_SCHEMA = `
ALTER TABLE suggestions ADD COLUMN app_version TEXT;
ALTER TABLE suggestions ADD COLUMN macos TEXT;
ALTER TABLE suggestions ADD COLUMN edition TEXT;
`;

/** Crash reports the app sent with the person's consent (see crashes.ts). Not linked to any user. */
const CRASHES_SCHEMA = `
-- One crash: the app's facts, the signal or exception type, and the threads as JSON.
CREATE TABLE crashes (
  id          INTEGER PRIMARY KEY,
  app_version TEXT NOT NULL,
  macos       TEXT NOT NULL,
  edition     TEXT NOT NULL,
  kind        TEXT NOT NULL,
  name        TEXT NOT NULL,
  threads     TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX crashes_by_created_at ON crashes (created_at);
`;

/** Sign in with Apple on the web (see webauth.ts). */
const WEB_SIGN_IN_SCHEMA = `
-- The Apple client the refresh token was issued to: the Services ID for a web sign-in, which revoking it
-- must name. Null for rows from before this column and for native sign-in, both the app's bundle id.
ALTER TABLE apple_accounts ADD COLUMN client_id TEXT;
-- A web sign-in Apple confirmed that the app has not picked up yet: the hash of its one-time code, the
-- hash of the state it is bound to, and what POST /v1/auth/apple/web/token needs to finish it.
CREATE TABLE web_sign_ins (
  code_hash     TEXT PRIMARY KEY,
  state_hash    TEXT NOT NULL,
  apple_sub     TEXT NOT NULL,
  client_id     TEXT NOT NULL,
  refresh_token TEXT,
  expires_at    INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX web_sign_ins_by_expiry ON web_sign_ins (expires_at);
`;

/** Download counts kept outside GitHub (see downloads.ts). */
const DOWNLOAD_COUNTS_SCHEMA = `
-- One row per source GitHub cannot count, today only 'app-store': its units, whether the maintainer set
-- them by hand ('manual') or an App Store Connect pull did ('app-store-connect'), and when.
CREATE TABLE download_counts (
  source     TEXT PRIMARY KEY,
  units      INTEGER NOT NULL,
  origin     TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;
`;

/** Entitlements of Sign in with Apple accounts (see entitlements.ts). */
const ENTITLEMENTS_SCHEMA = `
-- One entitlement a user holds, as in founding. Only Sign in with Apple accounts hold entitlements.
-- source says how it was recorded (the founding rule today); reference is the store's transaction id
-- for a purchase, null for anything free, and names at most one row per source so a purchase can be
-- recorded once. ends_at null means it never ends.
CREATE TABLE entitlements (
  code        TEXT NOT NULL,
  entitlement TEXT NOT NULL,
  source      TEXT NOT NULL,
  reference   TEXT,
  starts_at   INTEGER NOT NULL,
  ends_at     INTEGER,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (code, entitlement, source)
) WITHOUT ROWID;
CREATE UNIQUE INDEX entitlements_by_reference ON entitlements (source, reference) WHERE reference IS NOT NULL;
`;

/**
 * Friend requests (see Hub.addFriend), and the Party protocol each user's newest app speaks, which
 * says whether it can show a request at all. Friendships made before requests existed stay in
 * `friends` as they are: this step only adds, so every existing friend stays a friend.
 */
const FRIEND_REQUESTS_SCHEMA = `
-- The highest Party protocol (Tabbi-Protocol header) any of the user's apps sent; 1 for apps up to
-- 1.0.0, which have no friend requests.
ALTER TABLE users ADD COLUMN protocol INTEGER NOT NULL DEFAULT 1;
-- A friend request from sender to recipient, waiting for the recipient to accept. declined_at is set
-- when the recipient declines: the request is gone for them, but still reads as sent for the sender,
-- so a decline is never announced. Rows expire after FRIEND_REQUEST_EXPIRY_DAYS.
CREATE TABLE friend_requests (
  sender      TEXT NOT NULL,
  recipient   TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  declined_at INTEGER,
  PRIMARY KEY (sender, recipient)
) WITHOUT ROWID;
CREATE INDEX friend_requests_by_recipient ON friend_requests (recipient, created_at);
`;

/**
 * The Study Level (protocol 3): the level and nameplate color a user's app shares with friends, display
 * only. Both stay NULL for users whose apps never sent them, so their replies look exactly as before.
 */
const STUDY_LEVEL_SCHEMA = `
ALTER TABLE users ADD COLUMN study_level INTEGER;
ALTER TABLE users ADD COLUMN nameplate TEXT;
`;

/**
 * Radiant item upgrades the pet wears (see parseRadiant in lib.ts). Rows from before this step read as
 * none, which is also what an app that does not know Radiant gets to keep.
 */
const RADIANT_SCHEMA = `
-- The pet's worn Radiant items as a JSON array of sorted "<item id>:<intensity>" strings.
ALTER TABLE users ADD COLUMN radiant TEXT NOT NULL DEFAULT '[]';
`;

/**
 * Ordered schema steps; step i brings the database to version i + 1. Append new steps and never edit
 * one that has been deployed. Step 1 is the original schema, written with IF NOT EXISTS so databases
 * created before versioning (which have its tables but no recorded version) pass through it unchanged.
 */
const MIGRATIONS = [
  SCHEMA, SYNC_SCHEMA, MODERATION_SCHEMA, REPORTS_SCHEMA, USED_IDENTITY_TOKENS_SCHEMA, NAME_HOLDS_SCHEMA, GRANTS_SCHEMA,
  SUGGESTIONS_SCHEMA, SUGGESTION_APP_SCHEMA, CRASHES_SCHEMA, WEB_SIGN_IN_SCHEMA, DOWNLOAD_COUNTS_SCHEMA,
  ENTITLEMENTS_SCHEMA, FRIEND_REQUESTS_SCHEMA, STUDY_LEVEL_SCHEMA, CREWS_SCHEMA, RADIANT_SCHEMA,
];

/** Runs the steps a database has not had yet, each in its own transaction with its version bump. */
export function migrate(storage: DurableObjectStorage): void {
  const sql = storage.sql;
  sql.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const row = sql.exec<{ version: number }>("SELECT version FROM schema_version").toArray()[0];
  if (!row) sql.exec("INSERT INTO schema_version (version) VALUES (0)");
  for (let v = row?.version ?? 0; v < MIGRATIONS.length; v++) {
    storage.transactionSync(() => {
      sql.exec(MIGRATIONS[v]);
      sql.exec("UPDATE schema_version SET version = ?", v + 1);
    });
  }
}

/** Unchanged heartbeats are flushed to SQLite at most this often, so a restart loses little. */
const PRESENCE_FLUSH_S = 600;
/**
 * The hourly alarm drops a user's live presence once their last heartbeat is this old. Every status
 * shows offline long before (2.5 heartbeat intervals), so friends see the same thing from the row.
 */
export const LIVE_IDLE_S = 3600;

interface UserRow extends Record<string, SqlStorageValue> {
  code: string;
  token_hash: string;
  name: string;
  pet_name: string;
  species: string;
  breed: string;
  colors: string;
  costume: string;
  accessories: string;
  points: number;
  level: number;
  created_at: number;
  protocol: number;
  radiant: string;
  study_level: number | null;
  nameplate: string | null;
}

function rowToProfile(r: UserRow): Profile {
  const profile: Profile = {
    code: r.code,
    name: r.name,
    petName: r.pet_name,
    species: r.species,
    breed: r.breed,
    colors: JSON.parse(r.colors) as string[],
    costume: r.costume,
    accessories: JSON.parse(r.accessories) as string[],
    points: r.points,
    level: r.level,
    radiant: JSON.parse(r.radiant ?? "[]") as string[],
  };
  // Only once the user's app shared them, so replies about everyone else keep their old shape.
  if (r.study_level !== null && r.study_level !== undefined) profile.studyLevel = r.study_level;
  if (r.nameplate !== null && r.nameplate !== undefined) profile.nameplate = r.nameplate;
  return profile;
}

interface PresenceRow extends Record<string, SqlStorageValue> {
  status: string;
  method: string | null;
  phase_ends_at: number | null;
  session_minutes: number;
  today_minutes: number;
  streak_days: number;
  day: string;
  last_seen: number;
}

/** Reads the presence columns of a row (which may come from a LEFT JOIN, so `status` can be null). */
function rowToPresence(r: Partial<PresenceRow>): Presence | null {
  if (r.status == null) return null;
  return {
    status: r.status,
    method: r.method ?? null,
    phaseEndsAt: r.phase_ends_at ?? null,
    sessionMinutes: r.session_minutes ?? 0,
    todayMinutes: r.today_minutes ?? 0,
    streakDays: r.streak_days ?? 0,
    day: r.day ?? "",
    lastSeen: r.last_seen ?? 0,
  };
}

function bearer(req: Request): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec((req.headers.get("Authorization") ?? "").trim());
  return m ? m[1] : null;
}

/** In-memory presence of a user and what of it is already persisted. */
interface LivePresence {
  presence: Presence;
  /** When the presence row was last written. */
  flushedAt: number;
  /** The `day:minutes` last written to `study_days`, so unchanged minutes are not rewritten. */
  savedDay: string | null;
}

/** How often the alarm deletes data past its retention (see `Hub.alarm`). */
export const RETENTION_SWEEP_S = 3600;
/** GET /v1/health reports `degraded` once this many requests failed with a 500 within HEALTH_WINDOW_S. */
export const HEALTH_MAX_FAILURES = 5;
export const HEALTH_WINDOW_S = 600;

function rateLimited(end: number, now: number): HttpError {
  const retry = Math.max(1, end - now);
  return new HttpError(429, "rate_limited", "too many requests", { "Retry-After": String(retry) });
}

const dayKey = (p: Presence) => `${p.day}:${p.todayMinutes}`;

interface Caller {
  code: string;
  tokenHash: string;
  profile: Profile;
}

/** What this Hub instance has served since it started (it starts over after an eviction or deploy). */
export interface HubUsage {
  since: number;
  requests: number;
  rowsRead: number;
  rowsWritten: number;
}

export class Hub extends DurableObject<Env> {
  /** SQLite, through `tracked` so every statement's rows count toward `usage`. */
  private sql: Pick<SqlStorage, "exec">;
  /**
   * Requests and SQLite rows read and written since this instance started, shown by GET /v1/admin/stats.
   * Rows are what Cloudflare bills a SQLite Durable Object for, so this measures a route's cost (the
   * load test in scripts/loadtest.ts reads it) and shows production use without the dashboard.
   */
  private usage: HubUsage = { since: nowS(), requests: 0, rowsRead: 0, rowsWritten: 0 };
  /** Statements run since rows were last added to `usage`; a cursor's counts are final once consumed. */
  private cursors: SqlStorageCursor<Record<string, SqlStorageValue>>[] = [];
  private windows = new Map<string, { end: number; count: number }>();
  /** When ended rate-limit windows were last dropped from `windows`. */
  private windowsPrunedAt = 0;
  /**
   * Live presence by friend code, plus when each entry was last written to SQLite. Heartbeats update
   * this map every time but write a row only on a visible change or every PRESENCE_FLUSH_S, which keeps
   * row writes far below the free-tier allowance. Entries missing here are read from SQLite.
   */
  private live = new Map<string, LivePresence>();
  /** When recent requests failed with an unexpected exception (500), newest last; see health(). */
  private failures: number[] = [];
  /** The UTC day the retention sweep last deleted old study minutes on. */
  private studyDaysSweptOn: string | null = null;
  /** The public badge counts and when they were taken; see publicStats(). */
  private publicCounts: { at: number; counts: Record<PublicMetric, number> } | null = null;
  /**
   * GitHub's download counts, when they were taken, and when to ask GitHub again. After a failed fetch
   * `downloads` stays the last good count (null until one succeeds). See githubDownloads().
   */
  private githubCounts: { at: number; downloads: Downloads | null; nextCheck: number } | null = null;
  /** The GitHub fetch in flight, which concurrent requests share. */
  private githubRefresh: Promise<void> | null = null;
  /** Study Crews (crewService.ts), on this Hub's storage. */
  private crews: CrewService;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    this.sql = {
      exec: <T extends Record<string, SqlStorageValue>>(query: string, ...bindings: unknown[]) => {
        const cursor = sql.exec<T>(query, ...bindings);
        this.cursors.push(cursor);
        return cursor;
      },
    };
    migrate(ctx.storage);
    this.crews = new CrewService({
      sql: this.sql,
      transaction: (fn) => ctx.storage.transactionSync(fn),
      rateLimit: (id, perWindow, now, windowS) => this.rateLimit(id, perWindow, now, windowS),
      isBanned: (code) => this.isBanned(code),
      hasBlocked: (blocker, blocked) => this.hasBlocked(blocker, blocked),
      badgesByCode: (codes, now) => this.badgesByCode(codes, now),
      block: (blocker, blocked, now) => this.blockUser(blocker, blocked, now),
    });
    ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + RETENTION_SWEEP_S * 1000);
    });
  }

  /**
   * Runs the retention sweep every RETENTION_SWEEP_S. Without it, data of users who stopped using the
   * service would only expire when someone touched it: an idle party would outlive its 12 hours and an
   * inactive user's study minutes their 28 days, which PRIVACY.md promises.
   */
  async alarm(): Promise<void> {
    const now = nowS();
    this.sweepRetention(now);
    this.evictIdlePresence(now);
    this.crews.rollupIfDue(now);
    this.crews.sweep(now);
    this.tally();
    await this.ctx.storage.setAlarm(Date.now() + RETENTION_SWEEP_S * 1000);
  }

  /**
   * Deletes every expired party, study minutes past their retention, expired friend requests, spent
   * identity token hashes and web sign-in codes, old suggestions and old crash reports.
   * Study minutes and friend requests have no index by age, so those scans run once per UTC day (again
   * after an eviction, which is harmless) rather than every hour.
   */
  private sweepRetention(now: number): void {
    const today = utcDay(now);
    this.ctx.storage.transactionSync(() => {
      const idleSince = now - PARTY_IDLE_EXPIRY_S;
      this.sql.exec("DELETE FROM party_members WHERE party IN (SELECT code FROM parties WHERE last_active <= ?)", idleSince);
      this.sql.exec("DELETE FROM parties WHERE last_active <= ?", idleSince);
      this.sql.exec("DELETE FROM used_identity_tokens WHERE expires_at < ?", now);
      this.sql.exec("DELETE FROM web_sign_ins WHERE expires_at < ?", now);
      this.sql.exec("DELETE FROM suggestions WHERE created_at < ?", now - SUGGESTION_RETENTION_DAYS * 86_400);
      this.sql.exec("DELETE FROM crashes WHERE created_at < ?", now - CRASH_RETENTION_DAYS * 86_400);
      if (this.studyDaysSweptOn !== today) {
        this.sql.exec("DELETE FROM study_days WHERE day < ?", utcDay(now - STUDY_DAY_RETENTION_DAYS * 86_400));
        this.sql.exec("DELETE FROM friend_requests WHERE created_at < ?", now - FRIEND_REQUEST_EXPIRY_DAYS * 86_400);
      }
    });
    this.studyDaysSweptOn = today;
  }

  async fetch(req: Request): Promise<Response> {
    this.usage.requests++;
    try {
      return await this.route(req);
    } catch (e) {
      if (e instanceof HttpError) return json({ ok: false, error: e.error, message: e.message }, e.status, e.headers);
      this.recordFailure(nowS());
      logEvent("error", "hub_exception", { route: routeOf(new URL(req.url).pathname), ...errorFields(e) });
      return json({ ok: false, error: "internal", message: "internal error" }, 500);
    } finally {
      this.tally();
    }
  }

  /**
   * Adds the rows of the statements run so far to `usage`. Every statement's cursor is consumed in the
   * same synchronous step that runs it, so no request has an unfinished cursor when another one ends.
   */
  private tally(): void {
    for (const c of this.cursors) {
      this.usage.rowsRead += c.rowsRead;
      this.usage.rowsWritten += c.rowsWritten;
    }
    this.cursors = [];
  }

  private recordFailure(now: number): void {
    this.failures.push(now);
    if (this.failures.length > HEALTH_MAX_FAILURES) this.failures.shift();
  }

  /**
   * GET /v1/health, for an external uptime check: it answers only after reading SQLite, so a 200 means
   * the Worker, the Hub and its storage all work. It turns into 503 `degraded` while HEALTH_MAX_FAILURES
   * requests failed with a 500 in the last HEALTH_WINDOW_S, so the same free uptime monitor also alerts
   * on a burst of server errors. Failures are counted in memory and start from zero after a restart.
   */
  private health(now: number): Response {
    this.sql.exec("SELECT version FROM schema_version").one();
    const recent = this.failures.filter((t) => t > now - HEALTH_WINDOW_S).length;
    if (recent >= HEALTH_MAX_FAILURES) return json({ ok: false, error: "degraded", message: "recent requests failed" }, 503);
    return json({ ok: true });
  }

  private async route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method.toUpperCase();
    const now = nowS();

    if (path === "/v1/health" && method === "GET") return this.health(now);

    if (path === "/v1/register" && method === "POST") {
      const token = bearer(req);
      if (token) {
        const caller = await this.authenticate(req, now);
        return this.updateProfile(req, caller, true);
      }
      this.rateLimit("register:" + clientKey(req), REGISTER_PER_MIN, now);
      return this.register(req, now);
    }

    if (path === "/v1/auth/apple" && method === "POST") return await this.signInWithApple(req, now);
    if (path === WEB_CALLBACK_PATH && method === "POST") return await this.appleWebCallback(req, now);
    if (path === WEB_TOKEN_PATH && method === "POST") return await this.appleWebToken(req, now);
    if (path === "/v1/suggestions" && method === "POST") return await this.suggest(req, now);
    if (path === "/v1/crashes" && method === "POST") return await this.reportCrash(req, now);
    if (path.startsWith("/v1/admin/")) return await this.admin(req, path, method, now);
    if (path === "/v1/public/stats" && method === "GET") return this.publicStats(req, now);
    if (path === "/v1/public/downloads" && method === "GET") return await this.publicDownloads(req, now);
    if (path === "/v1/public/downloads/badge" && method === "GET") return await this.downloadsBadge(req, now);

    const caller = await this.authenticate(req, now);

    if (path === "/v1/me" && method === "GET") {
      return json(this.isBanned(caller.code) ? { ok: true, profile: caller.profile, banned: true } : { ok: true, profile: caller.profile });
    }
    if (path === "/v1/me" && method === "PATCH") return this.updateProfile(req, caller, false);
    if (path === "/v1/me" && method === "DELETE") return await this.deleteMe(caller);
    if (path === "/v1/auth/signout" && method === "POST") return await this.signOut(caller);

    if (path === "/v1/friends" && method === "GET") return this.listFriends(caller, now);
    if (path === "/v1/friends" && method === "POST") return this.addFriend(req, caller, now);
    const friendPath = /^\/v1\/friends\/([^/]+)$/.exec(path);
    if (friendPath && method === "DELETE") return this.removeFriend(caller, friendPath[1], now);
    const acceptPath = /^\/v1\/friends\/([^/]+)\/accept$/.exec(path);
    if (acceptPath && method === "POST") return this.acceptFriend(caller, acceptPath[1], now);

    if (path === "/v1/blocks" && method === "GET") return this.listBlocks(caller);
    if (path === "/v1/blocks" && method === "POST") return this.block(req, caller, now);
    const blockPath = /^\/v1\/blocks\/([^/]+)$/.exec(path);
    if (blockPath && method === "DELETE") return this.unblock(caller, blockPath[1]);
    if (path === "/v1/reports" && method === "POST") return await this.report(req, caller, now);

    if (path === "/v1/presence" && method === "POST") return this.heartbeat(req, caller, now);
    if (path === "/v1/leaderboard" && method === "GET") return this.leaderboard(caller, now);

    if (path === "/v1/party" && method === "GET") return this.getParty(caller, now);
    if (path === "/v1/party" && method === "POST") return this.createParty(req, caller, now);
    if (path === "/v1/party/join" && method === "POST") return this.joinParty(req, caller, now);
    if (path === "/v1/party/leave" && method === "POST") return this.leavePartyRoute(req, caller, now);
    if (path === "/v1/party/session" && method === "POST") return this.startSession(req, caller, now);
    if (path === "/v1/party/session" && method === "DELETE") return this.endSession(caller, now);

    if (path === "/v1/grants" && method === "GET") return this.listGrants(caller, now);

    if (path === "/v1/sync" && method === "GET") return this.getSync(caller);
    // Awaited here: putSync can throw before its first await, and a rejection that is only adopted by
    // route's promise on a later tick is reported as unhandled by workerd.
    if (path === "/v1/sync" && method === "PUT") return await this.putSync(req, caller, now);

    const crews = await this.crews.route(req, path, method, caller.code, now);
    if (crews) return crews;

    throw new HttpError(404, "not_found", "not found");
  }

  // ---------- auth + rate limiting ----------

  /**
   * Resolves the caller from the Bearer token. Failures count per client IP, and an IP over its limit
   * is refused before any lookup, so guessing tokens costs the guesser, not the Hub. Only a token that
   * resolves gets a window of its own: unknown tokens never add entries to the rate-limit map.
   */
  private async authenticate(req: Request, now: number): Promise<Caller> {
    const failures = "authfail:" + clientKey(req);
    this.checkLimit(failures, AUTH_FAILURES_PER_MIN, now);
    const unauthorized = () => {
      this.rateLimit(failures, Infinity, now);
      return new HttpError(401, "unauthorized", "missing or invalid token");
    };
    const token = bearer(req);
    if (!token || !TOKEN_RE.test(token)) throw unauthorized();
    const tokenHash = await sha256Hex(token);
    const row = this.sql.exec<UserRow>("SELECT * FROM users WHERE token_hash = ?", tokenHash).toArray()[0]
      ?? this.sql.exec<UserRow>(
        "SELECT u.* FROM device_tokens d JOIN users u ON u.code = d.code WHERE d.token_hash = ?", tokenHash).toArray()[0];
    if (!row) throw unauthorized();
    this.rateLimit("t:" + tokenHash, RATE_LIMIT_PER_MIN, now);
    // A newer app on any of the user's Macs raises it once; an older one never lowers it.
    const protocol = clientProtocol(req);
    if (protocol > row.protocol) this.sql.exec("UPDATE users SET protocol = ? WHERE code = ?", protocol, row.code);
    return { code: row.code, tokenHash, profile: rowToProfile(row) };
  }

  /**
   * Fixed window per identity: one minute unless `windowS` says otherwise (a window starts at a
   * multiple of its length). Once the map grows large, ended windows are dropped at most once a
   * minute, so a busy minute with many identities does not scan the whole map on every request.
   */
  private rateLimit(id: string, perWindow: number, now: number, windowS = 60): void {
    if (this.windows.size > 10_000 && now - this.windowsPrunedAt >= 60) {
      for (const [k, w] of this.windows) if (w.end <= now) this.windows.delete(k);
      this.windowsPrunedAt = now;
    }
    const end = (Math.floor(now / windowS) + 1) * windowS;
    const w = this.windows.get(id);
    const count = w && w.end === end ? w.count + 1 : 1;
    this.windows.set(id, { end, count });
    if (count > perWindow) throw rateLimited(end, now);
  }

  /** Throws 429 if `id` has already used up this minute's window, without counting a request. */
  private checkLimit(id: string, perMinute: number, now: number): void {
    const end = (Math.floor(now / 60) + 1) * 60;
    const w = this.windows.get(id);
    if (w && w.end === end && w.count >= perMinute) throw rateLimited(end, now);
  }

  // ---------- admin ----------

  /** Operator routes (see admin.ts). Anything short of a valid admin token is a plain 404. */
  private async admin(req: Request, path: string, method: string, now: number): Promise<Response> {
    const failures = "authfail:" + clientKey(req);
    this.checkLimit(failures, AUTH_FAILURES_PER_MIN, now);
    if (!(await isAdminToken(bearer(req), this.env.ADMIN_TOKEN))) {
      this.rateLimit(failures, Infinity, now);
      throw notFound();
    }
    if (path === "/v1/admin/export" && method === "GET") {
      const version = this.sql.exec<{ version: number }>("SELECT version FROM schema_version").one().version;
      return json({ ok: true, exportedAt: now, schemaVersion: version, tables: exportTables(this.sql) });
    }
    if (path === "/v1/admin/restore" && method === "POST") return await this.restore(req, now);
    if (path === "/v1/admin/stats" && method === "GET") return this.adminStats(now);
    if (path === "/v1/admin/downloads" && method === "GET") return await this.adminDownloads(now);
    if (path === "/v1/admin/downloads/app-store" && method === "PUT") return await this.setAppStoreUnits(req, now);
    if (path === "/v1/admin/reports" && method === "GET") {
      const status = new URL(req.url).searchParams.get("status") ?? "open";
      if (status !== "open" && status !== "all") throw new HttpError(400, "invalid_field", "status must be open or all");
      return this.adminReports(status === "open");
    }
    const dismiss = /^\/v1\/admin\/reports\/(\d+)\/dismiss$/.exec(path);
    if (dismiss && method === "POST") return this.dismissReport(Number(dismiss[1]), now);
    const erase = /^\/v1\/admin\/users\/([^/]+)$/.exec(path);
    if (erase && method === "DELETE") return this.adminDelete(erase[1], now);
    const user = /^\/v1\/admin\/users\/([^/]+)\/(rename|ban)$/.exec(path);
    if (user && user[2] === "rename" && method === "POST") return this.adminRename(user[1], now);
    if (user && user[2] === "ban" && method === "POST") return this.adminBan(user[1], now);
    if (user && user[2] === "ban" && method === "DELETE") return this.adminUnban(user[1]);
    if (path === "/v1/admin/grants" && method === "POST") return await this.adminGrantCohort(req, now);
    if (path === "/v1/admin/suggestions" && method === "GET") return this.adminSuggestions(new URL(req.url).searchParams.get("before"));
    const suggestion = /^\/v1\/admin\/suggestions\/(\d+)$/.exec(path);
    if (suggestion && method === "DELETE") return this.adminDeleteSuggestion(Number(suggestion[1]));
    if (path === "/v1/admin/crashes" && method === "GET") return this.adminCrashes(new URL(req.url).searchParams.get("before"));
    const crash = /^\/v1\/admin\/crashes\/(\d+)$/.exec(path);
    if (crash && method === "DELETE") return this.adminDeleteCrash(Number(crash[1]));
    const grants = /^\/v1\/admin\/users\/([^/]+)\/grants$/.exec(path);
    if (grants && method === "GET") return this.adminListGrants(grants[1], now);
    if (grants && method === "POST") return await this.adminGrant(req, grants[1], now);
    const grant = /^\/v1\/admin\/users\/([^/]+)\/grants\/([^/]+)$/.exec(path);
    if (grant && method === "DELETE") return this.adminRevoke(grant[1], decodeURIComponent(grant[2]));
    const crews = await this.crews.adminRoute(req, path, method, now);
    if (crews) return crews;
    throw notFound();
  }

  /**
   * Point-in-time recovery: the storage goes back to the requested time or bookmark when the object
   * next starts, and the object restarts right after replying. The reply carries a bookmark of the
   * state just before the restore, which a later restore can return to.
   */
  private async restore(req: Request, now: number): Promise<Response> {
    const target = await parseRestore(req, now);
    let undoBookmark: string;
    try {
      const bookmark = "bookmark" in target ? target.bookmark : await this.ctx.storage.getBookmarkForTime(target.at * 1000);
      undoBookmark = await this.ctx.storage.onNextSessionRestoreBookmark(bookmark);
    } catch (e) {
      logEvent("error", "restore_unavailable", errorFields(e));
      throw new HttpError(501, "restore_unavailable", "point-in-time recovery is not available here");
    }
    logEvent("warn", "admin_restore", "at" in target ? { at: target.at } : { bookmark: true });
    setTimeout(() => this.ctx.abort("restoring a backup"), 100);
    return json({ ok: true, undoBookmark });
  }

  /**
   * GET /v1/admin/stats: aggregate counts (see stats.ts). Each call scans the users and presence tables
   * once, so it reads about two rows per user; fine for a maintainer's occasional look, not for polling.
   */
  private adminStats(now: number): Response {
    const signups = new Map(this.sql.exec<{ day: string; n: number }>(
      "SELECT strftime('%Y-%m-%d', created_at, 'unixepoch') AS day, COUNT(*) AS n FROM users WHERE created_at >= ? GROUP BY day",
      signupsSince(now),
    ).toArray().map((r) => [r.day, r.n]));
    return json({
      ok: true,
      at: now,
      users: {
        total: this.count("SELECT COUNT(*) AS n FROM users"),
        signedIn: this.count("SELECT COUNT(*) AS n FROM apple_accounts"),
        banned: this.count("SELECT COUNT(*) AS n FROM bans"),
      },
      active: this.activeUsers(now),
      signups: signupsByDay(signups, now),
      parties: {
        open: this.count("SELECT COUNT(*) AS n FROM parties WHERE last_active > ?", now - PARTY_IDLE_EXPIRY_S),
        members: this.count(
          "SELECT COUNT(*) AS n FROM party_members m JOIN parties p ON p.code = m.party WHERE p.last_active > ?",
          now - PARTY_IDLE_EXPIRY_S,
        ),
      },
      suggestions: this.count("SELECT COUNT(*) AS n FROM suggestions"),
      crews: this.crews.stats(now),
      hub: this.currentUsage(),
    });
  }

  private count(query: string, ...args: SqlStorageValue[]): number {
    return this.sql.exec<{ n: number }>(query, ...args).one().n;
  }

  /** Users active per window, counting heartbeats still only in memory too (see stats.ts). */
  private activeUsers(now: number) {
    const live = [...this.live.values()].map((l) => ({ lastSeen: l.presence.lastSeen, flushedAt: l.flushedAt }));
    return activeCounts((since) => this.count("SELECT COUNT(*) AS n FROM presence WHERE last_seen >= ?", since), live, now);
  }

  /**
   * GET /v1/public/stats: a shields.io endpoint badge for the README with one rounded aggregate count
   * (`?metric=week`, the default, or `total`). It needs no token, says nothing about any one user, and
   * recounts at most once per PUBLIC_STATS_TTL_S, so polling it costs a few COUNT queries an hour.
   */
  private publicStats(req: Request, now: number): Response {
    this.rateLimit("public:" + clientKey(req), PUBLIC_STATS_PER_MIN, now);
    const metric = parsePublicMetric(new URL(req.url).searchParams.get("metric"));
    if (!metric) throw new HttpError(400, "invalid_field", "metric must be week or total");
    if (!this.publicCounts || now - this.publicCounts.at >= PUBLIC_STATS_TTL_S) {
      const week = this.activeUsers(now).week;
      this.publicCounts = { at: now, counts: { week, total: this.count("SELECT COUNT(*) AS n FROM users") } };
    }
    const age = now - this.publicCounts.at;
    return json(publicBadge(metric, this.publicCounts.counts), 200, {
      "Cache-Control": `public, max-age=${PUBLIC_STATS_TTL_S - age}`,
    });
  }

  // ---------- downloads ----------

  /**
   * GitHub's download counts, fetched at most once per DOWNLOADS_TTL_S. A failed fetch keeps the last
   * good count and tries again after DOWNLOADS_RETRY_S; `downloads` is null only until one succeeds.
   */
  private async githubDownloads(now: number): Promise<{ at: number; downloads: Downloads | null }> {
    if (!this.githubCounts || now >= this.githubCounts.nextCheck) {
      this.githubRefresh ??= (async () => {
        try {
          const releases = await fetchReleases(DOWNLOADS_REPO, this.env.GITHUB_TOKEN, fetch, RELEASE_PAGES_MAX, 5000);
          this.githubCounts = { at: now, downloads: countDownloads(releases), nextCheck: now + DOWNLOADS_TTL_S };
        } catch (e) {
          logEvent("warn", "github_downloads_failed", errorFields(e));
          const last = this.githubCounts;
          this.githubCounts = { at: last?.at ?? now, downloads: last?.downloads ?? null, nextCheck: now + DOWNLOADS_RETRY_S };
        } finally {
          this.githubRefresh = null;
        }
      })();
      await this.githubRefresh;
    }
    const { at, downloads } = this.githubCounts!;
    return { at, downloads };
  }

  /** The App Store units the maintainer (or later an App Store Connect pull) last stored, if any. */
  private appStoreUnits(): StoredCount | null {
    const row = this.sql.exec<{ units: number; origin: string; updated_at: number }>(
      "SELECT units, origin, updated_at FROM download_counts WHERE source = 'app-store'",
    ).toArray()[0];
    return row ? { units: row.units, origin: row.origin as StoredCount["origin"], updatedAt: row.updated_at } : null;
  }

  /**
   * GET /v1/public/downloads: the website's download figure (see downloads.ts). It needs no token and
   * returns only `milestone`, the total rounded down to a friendly step (0 below 10,000); the README badge has the exact sum.
   */
  private async publicDownloads(req: Request, now: number): Promise<Response> {
    this.rateLimit("downloads:" + clientKey(req), DOWNLOADS_PER_MIN, now);
    const github = await this.githubDownloads(now);
    const total = (github.downloads?.installs ?? 0) + (this.appStoreUnits()?.units ?? 0);
    const maxAge = Math.max(0, this.githubCounts!.nextCheck - now);
    return json({ ok: true, milestone: downloadMilestone(total), at: github.at }, 200, { "Cache-Control": `public, max-age=${maxAge}` });
  }

  /**
   * GET /v1/public/downloads/badge: a shields.io endpoint badge for the README with the exact total
   * (DMG installs plus App Store units), which the maintainer chose to show from the first download.
   */
  private async downloadsBadge(req: Request, now: number): Promise<Response> {
    this.rateLimit("downloads:" + clientKey(req), DOWNLOADS_PER_MIN, now);
    const github = await this.githubDownloads(now);
    const total = (github.downloads?.installs ?? 0) + (this.appStoreUnits()?.units ?? 0);
    const maxAge = Math.max(0, this.githubCounts!.nextCheck - now);
    return json(downloadsBadge(total), 200, { "Cache-Control": `public, max-age=${maxAge}` });
  }

  /** GET /v1/admin/downloads: the exact counts behind the public milestone. */
  private async adminDownloads(now: number): Promise<Response> {
    const github = await this.githubDownloads(now);
    const appStore = this.appStoreUnits();
    const total = (github.downloads?.installs ?? 0) + (appStore?.units ?? 0);
    return json({
      ok: true,
      github: github.downloads ? { installs: github.downloads.installs, updates: github.downloads.updates, countedAt: github.at } : null,
      appStore,
      total,
      milestone: downloadMilestone(total),
    });
  }

  /** PUT /v1/admin/downloads/app-store with `{ units }`: the App Store edition's units to date. */
  private async setAppStoreUnits(req: Request, now: number): Promise<Response> {
    const body = await readBody(req, ["units"]);
    const units = int(body.units, "units", 0, APP_STORE_UNITS_MAX);
    this.sql.exec(
      "INSERT INTO download_counts (source, units, origin, updated_at) VALUES ('app-store', ?, 'manual', ?) " +
      "ON CONFLICT (source) DO UPDATE SET units = excluded.units, origin = excluded.origin, updated_at = excluded.updated_at",
      units, now,
    );
    return json({ ok: true, appStore: this.appStoreUnits() });
  }

  /** `usage` including this request's statements so far (the stats queries count too). */
  private currentUsage(): HubUsage {
    this.tally();
    return { ...this.usage };
  }

  // ---------- suggestions ----------

  /**
   * POST /v1/suggestions (see suggestions.ts). A form post is answered with a 303 redirect to the site's
   * thank-you page, or an HTML page when it cannot be accepted; a JSON post with JSON. A filled-in
   * honeypot gets the same success reply but is not stored.
   */
  private async suggest(req: Request, now: number): Promise<Response> {
    const form = isFormPost(req);
    try {
      const client = clientKey(req);
      this.rateLimit("suggest:" + client, SUGGESTIONS_PER_MIN, now);
      this.rateLimit("suggestday:" + client, SUGGESTIONS_PER_DAY, now, 86_400);
      const suggestion = parseSuggestion(await readSuggestionBody(req));
      if (suggestion) {
        const today = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM suggestions WHERE created_at > ?", now - 86_400).one().n;
        if (today >= MAX_SUGGESTIONS_PER_DAY) throw new HttpError(503, "inbox_full", "the inbox takes no more suggestions today");
        this.sql.exec(
          "INSERT INTO suggestions (category, message, email, app_version, macos, edition, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          suggestion.category, suggestion.message, suggestion.email, suggestion.appVersion, suggestion.macos, suggestion.edition, now,
        );
      }
      if (form) return new Response(null, { status: 303, headers: { Location: THANKS_URL, "Cache-Control": "no-store" } });
      return json({ ok: true }, 201);
    } catch (e) {
      if (form && e instanceof HttpError) return formErrorPage(e);
      throw e;
    }
  }

  /** GET /v1/admin/suggestions[?before=id]: a page of suggestions, newest first; `before` pages further back. */
  private adminSuggestions(before: string | null): Response {
    if (before !== null && !/^\d{1,15}$/.test(before)) throw new HttpError(400, "invalid_field", "invalid before");
    const rows = this.sql.exec<{
      id: number; category: string; message: string; email: string | null;
      app_version: string | null; macos: string | null; edition: string | null; created_at: number;
    }>(
      "SELECT * FROM suggestions WHERE id < ? ORDER BY id DESC LIMIT ?", before === null ? Number.MAX_SAFE_INTEGER : Number(before),
      ADMIN_SUGGESTIONS_PAGE,
    ).toArray();
    const suggestions = rows.map((r) => ({
      id: r.id, createdAt: r.created_at, category: r.category, message: r.message, email: r.email,
      appVersion: r.app_version, macos: r.macos, edition: r.edition,
    }));
    return json({ ok: true, suggestions, more: rows.length === ADMIN_SUGGESTIONS_PAGE });
  }

  /** DELETE /v1/admin/suggestions/{id}: removes a suggestion once it has been read or answered. */
  private adminDeleteSuggestion(id: number): Response {
    return json({ ok: true, deleted: this.sql.exec("DELETE FROM suggestions WHERE id = ?", id).rowsWritten > 0 });
  }

  // ---------- crash reports ----------

  /** POST /v1/crashes (see crashes.ts): stores one validated crash report. */
  private async reportCrash(req: Request, now: number): Promise<Response> {
    const client = clientKey(req);
    this.rateLimit("crash:" + client, CRASHES_PER_MIN, now);
    this.rateLimit("crashday:" + client, CRASHES_PER_DAY, now, 86_400);
    const crash = parseCrash(await readCrashBody(req));
    const today = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM crashes WHERE created_at > ?", now - 86_400).one().n;
    if (today >= MAX_CRASHES_PER_DAY) throw new HttpError(503, "inbox_full", "no more crash reports are taken today");
    this.sql.exec(
      "INSERT INTO crashes (app_version, macos, edition, kind, name, threads, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      crash.appVersion, crash.macos, crash.edition, crash.kind, crash.name, JSON.stringify(crash.threads), now,
    );
    return json({ ok: true }, 201);
  }

  /** GET /v1/admin/crashes[?before=id]: a page of crash reports, newest first; `before` pages further back. */
  private adminCrashes(before: string | null): Response {
    if (before !== null && !/^\d{1,15}$/.test(before)) throw new HttpError(400, "invalid_field", "invalid before");
    const rows = this.sql.exec<{
      id: number; app_version: string; macos: string; edition: string; kind: string; name: string; threads: string; created_at: number;
    }>(
      "SELECT * FROM crashes WHERE id < ? ORDER BY id DESC LIMIT ?", before === null ? Number.MAX_SAFE_INTEGER : Number(before),
      ADMIN_CRASHES_PAGE,
    ).toArray();
    const crashes = rows.map((r) => ({
      id: r.id, createdAt: r.created_at, appVersion: r.app_version, macos: r.macos, edition: r.edition,
      kind: r.kind, name: r.name, threads: JSON.parse(r.threads),
    }));
    return json({ ok: true, crashes, more: rows.length === ADMIN_CRASHES_PAGE });
  }

  /** DELETE /v1/admin/crashes/{id}: removes a crash report once it has been looked into. */
  private adminDeleteCrash(id: number): Response {
    return json({ ok: true, deleted: this.sql.exec("DELETE FROM crashes WHERE id = ?", id).rowsWritten > 0 });
  }

  // ---------- profile ----------

  private async register(req: Request, now: number): Promise<Response> {
    const patch = parseProfilePatch(await readBody(req, PROFILE_FIELDS));
    const token = newToken();
    const profile = this.insertUser(await sha256Hex(token), patch, now, clientProtocol(req));
    return json({ ok: true, token, code: profile.code, profile }, 201);
  }

  /** Creates a user with a fresh friend code. Synchronous, so it can run inside a transaction. */
  private insertUser(tokenHash: string, patch: ReturnType<typeof parseProfilePatch>, now: number, protocol = 1): Profile {
    let code = newCode(8);
    for (let i = 0; i < 20 && this.userExists(code); i++) code = newCode(8);
    if (this.userExists(code)) throw new HttpError(503, "unavailable", "could not allocate a code, retry");
    const profile = applyProfilePatch(defaultProfile(code), patch);
    this.sql.exec(
      `INSERT INTO users (code, token_hash, name, pet_name, species, breed, colors, costume, accessories, points, level,
          created_at, protocol, study_level, nameplate, radiant)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      code, tokenHash, profile.name, profile.petName, profile.species, profile.breed,
      JSON.stringify(profile.colors), profile.costume, JSON.stringify(profile.accessories),
      profile.points, profile.level, now, protocol, profile.studyLevel ?? null, profile.nameplate ?? null,
      JSON.stringify(profile.radiant),
    );
    return profile;
  }

  /** PATCH /v1/me, and POST /v1/register with a valid token (idempotent re-register). */
  private async updateProfile(req: Request, caller: Caller, isRegister: boolean): Promise<Response> {
    const patch = parseProfilePatch(await readBody(req, PROFILE_FIELDS));
    const next = applyProfilePatch(caller.profile, patch);
    this.checkNames(caller, next);
    // Write only on change: SQLite row writes are the scarce free-tier resource.
    if (!sameProfile(next, caller.profile)) {
      this.sql.exec(
        `UPDATE users SET name = ?, pet_name = ?, species = ?, breed = ?, colors = ?, costume = ?,
           accessories = ?, points = ?, level = ?, study_level = ?, nameplate = ?, radiant = ? WHERE code = ?`,
        next.name, next.petName, next.species, next.breed, JSON.stringify(next.colors), next.costume,
        JSON.stringify(next.accessories), next.points, next.level, next.studyLevel ?? null, next.nameplate ?? null,
        JSON.stringify(next.radiant), caller.code,
      );
    }
    if (isRegister) return json({ ok: true, code: caller.code, profile: next });
    // Like GET /v1/me, so the app learns of a ban on its connect PATCH without another request.
    return json(this.isBanned(caller.code) ? { ok: true, profile: next, banned: true } : { ok: true, profile: next });
  }

  /**
   * DELETE /v1/me: deletes everything about the user (every Mac's token stops working) and, for a Sign
   * in with Apple account, revokes its Apple refresh token. The data is gone before Apple is called, so
   * deletion never depends on Apple; `appleRevoked` says whether the revoke went through.
   */
  private async deleteMe(caller: Caller): Promise<Response> {
    const now = nowS();
    const account = this.sql.exec<{ refresh_token: string | null; client_id: string | null }>(
      "SELECT refresh_token, client_id FROM apple_accounts WHERE code = ?", caller.code).toArray()[0];
    this.ctx.storage.transactionSync(() => this.purgeUser(caller.code, now));
    const appleRevoked = account?.refresh_token
      ? await revokeRefreshToken(account.refresh_token, this.env, now, account.client_id ?? APPLE_CLIENT_ID)
      : false;
    return json(account ? { ok: true, appleRevoked } : { ok: true });
  }

  /** Deletes a user and all their rows (call inside a transaction). */
  private purgeUser(code: string, now: number): void {
    this.leaveParty(code, now);
    this.crews.purgeUser(code, now);
    this.sql.exec("DELETE FROM users WHERE code = ?", code);
    // Both directions via the primary key: the reverse rows are found through my own friend list.
    this.sql.exec("DELETE FROM friends WHERE b = ? AND a IN (SELECT b FROM friends WHERE a = ?)", code, code);
    this.sql.exec("DELETE FROM friends WHERE a = ?", code);
    this.sql.exec("DELETE FROM friend_requests WHERE sender = ?", code);
    this.sql.exec("DELETE FROM friend_requests WHERE recipient = ?", code);
    this.sql.exec("DELETE FROM presence WHERE code = ?", code);
    this.sql.exec("DELETE FROM study_days WHERE code = ?", code);
    this.sql.exec("DELETE FROM sync_documents WHERE code = ?", code);
    this.sql.exec("DELETE FROM apple_accounts WHERE code = ?", code);
    this.sql.exec("DELETE FROM device_tokens WHERE code = ?", code);
    this.sql.exec("DELETE FROM blocks WHERE blocker = ?", code);
    this.sql.exec("DELETE FROM blocks WHERE blocked = ?", code);
    this.sql.exec("DELETE FROM reports WHERE reporter = ? OR reported = ?", code, code);
    this.sql.exec("DELETE FROM bans WHERE code = ?", code);
    this.sql.exec("DELETE FROM name_holds WHERE code = ?", code);
    this.sql.exec("DELETE FROM grants WHERE code = ?", code);
    this.sql.exec("DELETE FROM entitlements WHERE code = ?", code);
    this.live.delete(code);
  }

  private userExists(code: string): boolean {
    return FRIEND_CODE_RE.test(code) && this.sql.exec("SELECT 1 FROM users WHERE code = ?", code).toArray().length > 0;
  }

  // ---------- friends ----------

  /**
   * GET /v1/friends: my friends, then the friend requests waiting for me (`incoming`) and the ones I
   * sent (`outgoing`), newest first. Each friend's party size counts only the members the caller would
   * see in that party's view. A request I declined is not in `incoming`, but stays in the sender's
   * `outgoing`, so they are never told. Older apps read only `friends`.
   */
  private listFriends(caller: Caller, now: number): Response {
    const rows = this.sql.exec<UserRow & Partial<PresenceRow> & { since: number; party_code: string | null; party_size: number | null }>(
      `SELECT u.*, f.created_at AS since, p.status, p.method, p.phase_ends_at, p.session_minutes,
         p.today_minutes, p.streak_days, p.day, p.last_seen, pa.code AS party_code,
         (SELECT COUNT(*) FROM party_members m2 WHERE m2.party = pa.code
            AND m2.code NOT IN (SELECT blocked FROM blocks WHERE blocker = ?)
            AND m2.code NOT IN (SELECT blocker FROM blocks WHERE blocked = ?)
            AND (m2.code = ? OR m2.code NOT IN (SELECT code FROM bans))) AS party_size
       FROM friends f JOIN users u ON u.code = f.b LEFT JOIN presence p ON p.code = f.b
         LEFT JOIN party_members m ON m.code = f.b
         LEFT JOIN parties pa ON pa.code = m.party AND pa.last_active > ?
       WHERE f.a = ? AND f.b NOT IN (SELECT code FROM bans) ORDER BY u.name COLLATE NOCASE, u.code`,
      caller.code, caller.code, caller.code, now - PARTY_IDLE_EXPIRY_S, caller.code,
    ).toArray();
    const incoming = this.sql.exec<UserRow & { since: number }>(
      `SELECT u.*, r.created_at AS since FROM friend_requests r JOIN users u ON u.code = r.sender
       WHERE r.recipient = ? AND r.declined_at IS NULL AND r.sender NOT IN (SELECT code FROM bans)
       ORDER BY r.created_at DESC, u.code LIMIT ?`,
      caller.code, MAX_PENDING_REQUESTS,
    ).toArray();
    const outgoing = this.sql.exec<UserRow & { since: number }>(
      `SELECT u.*, r.created_at AS since FROM friend_requests r JOIN users u ON u.code = r.recipient
       WHERE r.sender = ? AND r.recipient NOT IN (SELECT code FROM bans)
       ORDER BY r.created_at DESC, u.code LIMIT ?`,
      caller.code, MAX_PENDING_REQUESTS,
    ).toArray();
    const badges = this.badgesByCode([...rows, ...incoming, ...outgoing].map((r) => r.code), now);
    const profileOf = (r: UserRow) => ({ ...rowToProfile(r), badges: badges.get(r.code) ?? [] });
    const friends = rows.map((r) => {
      const presence = this.live.get(r.code)?.presence ?? rowToPresence(r);
      return {
        profile: profileOf(r),
        since: r.since,
        presence: publicPresence(presence, now),
        online: isOnline(presence, now),
        party: r.party_code ? { code: r.party_code, size: r.party_size ?? 0 } : null,
      };
    });
    const request = (r: UserRow & { since: number }) => ({ profile: profileOf(r), since: r.since });
    return json({ ok: true, friends, incoming: incoming.map(request), outgoing: outgoing.map(request) });
  }

  /**
   * POST /v1/friends with `{ code }`: asks someone to be friends. Nothing is shared until they accept,
   * so a leaked or guessed code never puts anyone in a stranger's list.
   * - Already friends: a no-op success (`status: "friends"`, `added: false`).
   * - They asked me first (even if I declined it): we are friends now, as if I had accepted
   *   (`status: "friends"`, `added: true`). An older app that adds someone back accepts this way.
   * - They only have apps from before friend requests (protocol 1), which could never show one: we are
   *   friends at once, as every add was before (`status: "friends"`, `added: true`).
   * - Otherwise the request waits for them (`status: "requested"`, `added: false`); asking again is a
   *   no-op that does not bring a declined request back.
   * `added` keeps its old meaning (a friendship was made just now), so an older app reads a request as
   * "not added". The sender's own protocol does not matter: an older app's add waits as a request too.
   */
  private async addFriend(req: Request, caller: Caller, now: number): Promise<Response> {
    const body = await readBody(req, ["code"]);
    const code = parseFriendCode(body.code);
    if (code === caller.code) throw new HttpError(400, "self_friend", "you cannot add yourself");
    this.requireNotBanned(caller);
    if (this.hasBlocked(caller.code, code)) throw new HttpError(409, "blocked", "you blocked them; unblock them first");
    const row = this.knownUser(caller, code);
    const friend = rowToProfile(row);
    if (this.areFriends(caller.code, code)) return json({ ok: true, added: false, status: "friends", friend });
    if (this.hasRequest(code, caller.code)) {
      this.befriend(caller.code, code, now);
      return json({ ok: true, added: true, status: "friends", friend });
    }
    if (row.protocol < FRIEND_REQUESTS_PROTOCOL) {
      this.rateLimit("friendreq:" + caller.code, FRIEND_REQUESTS_PER_MIN, now);
      this.befriend(caller.code, code, now);
      return json({ ok: true, added: true, status: "friends", friend });
    }
    if (!this.hasRequest(caller.code, code)) {
      this.rateLimit("friendreq:" + caller.code, FRIEND_REQUESTS_PER_MIN, now);
      this.checkFriendLimits(caller.code, code);
      const pending = this.sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM friend_requests WHERE sender = ?", caller.code).one().n;
      if (pending >= MAX_PENDING_REQUESTS) {
        throw new HttpError(409, "pending_limit", `you already have ${MAX_PENDING_REQUESTS} friend requests waiting`);
      }
      this.countDailyRequest(caller.code, now);
      this.sql.exec("INSERT INTO friend_requests (sender, recipient, created_at) VALUES (?, ?, ?)", caller.code, code, now);
    }
    return json({ ok: true, added: false, status: "requested", friend });
  }

  /**
   * POST /v1/friends/{code}/accept: accepts the request that user sent me. `404 no_request` when there
   * is none to accept (they cancelled it, I declined it, or it expired), so a stale Accept never sends a
   * request of its own. Accepting someone who is already a friend is a no-op success.
   */
  private acceptFriend(caller: Caller, raw: string, now: number): Response {
    const code = parseFriendCode(raw);
    this.requireNotBanned(caller);
    const friend = rowToProfile(this.knownUser(caller, code));
    if (this.areFriends(caller.code, code)) return json({ ok: true, added: false, status: "friends", friend });
    if (!this.hasRequest(code, caller.code, true)) {
      throw new HttpError(404, "no_request", "that user has no friend request waiting for you");
    }
    this.befriend(caller.code, code, now);
    return json({ ok: true, added: true, status: "friends", friend });
  }

  /**
   * DELETE /v1/friends/{code}: ends whatever links us. A friendship ends in both directions, my request
   * to them is cancelled, and their request to me is declined: it leaves my list, while they still see
   * it as sent until it expires, so a decline is never announced. `removed` is false when there was
   * nothing to end.
   */
  private removeFriend(caller: Caller, raw: string, now: number): Response {
    const code = parseFriendCode(raw);
    let removed = false;
    this.ctx.storage.transactionSync(() => {
      const unfriended = this.sql.exec("DELETE FROM friends WHERE a = ? AND b = ?", caller.code, code).rowsWritten > 0;
      this.sql.exec("DELETE FROM friends WHERE a = ? AND b = ?", code, caller.code);
      const cancelled = this.sql.exec(
        "DELETE FROM friend_requests WHERE sender = ? AND recipient = ?", caller.code, code).rowsWritten > 0;
      const declined = this.sql.exec(
        "UPDATE friend_requests SET declined_at = ? WHERE sender = ? AND recipient = ? AND declined_at IS NULL",
        now, code, caller.code).rowsWritten > 0;
      removed = unfriended || cancelled || declined;
    });
    return json({ ok: true, removed });
  }

  private friendCount(code: string): number {
    return this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM friends WHERE a = ?", code).one().n;
  }

  private areFriends(a: string, b: string): boolean {
    return this.sql.exec("SELECT 1 FROM friends WHERE a = ? AND b = ?", a, b).toArray().length > 0;
  }

  /** Whether `sender` has a request waiting for `recipient`; `openOnly` leaves out a declined one. */
  private hasRequest(sender: string, recipient: string, openOnly = false): boolean {
    const declined = openOnly ? " AND declined_at IS NULL" : "";
    return this.sql.exec(`SELECT 1 FROM friend_requests WHERE sender = ? AND recipient = ?${declined}`, sender, recipient)
      .toArray().length > 0;
  }

  /** How many requests GET /v1/friends would list in `incoming` for `code`. */
  private incomingRequestCount(code: string): number {
    return this.sql.exec<{ n: number }>(
      `SELECT COUNT(*) AS n FROM (SELECT 1 FROM friend_requests WHERE recipient = ? AND declined_at IS NULL
         AND sender NOT IN (SELECT code FROM bans) LIMIT ?)`, code, MAX_PENDING_REQUESTS).one().n;
  }

  private checkFriendLimits(me: string, them: string): void {
    if (this.friendCount(me) >= MAX_FRIENDS) {
      throw new HttpError(409, "friend_limit", `you already have ${MAX_FRIENDS} friends`);
    }
    if (this.friendCount(them) >= MAX_FRIENDS) {
      throw new HttpError(409, "their_friend_limit", `they already have ${MAX_FRIENDS} friends`);
    }
  }

  /** Makes us friends in both directions and drops the requests between us. */
  private befriend(me: string, them: string, now: number): void {
    this.checkFriendLimits(me, them);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT OR IGNORE INTO friends (a, b, created_at) VALUES (?, ?, ?), (?, ?, ?)", me, them, now, them, me, now);
      this.deleteRequests(me, them);
    });
  }

  /** Drops the friend requests between two users, in both directions. */
  private deleteRequests(a: string, b: string): void {
    this.sql.exec("DELETE FROM friend_requests WHERE (sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?)", a, b, b, a);
  }

  /**
   * Counts a new request toward the sender's FRIEND_REQUESTS_PER_DAY (per UTC day, in memory like every
   * rate limit). Cancelling a request does not give it back, so cancelling and asking again cannot flood.
   */
  private countDailyRequest(code: string, now: number): void {
    try {
      this.rateLimit("friendreqday:" + code, FRIEND_REQUESTS_PER_DAY, now, 86_400);
    } catch (e) {
      if (e instanceof HttpError && e.status === 429) {
        throw new HttpError(429, "request_limit", `at most ${FRIEND_REQUESTS_PER_DAY} friend requests a day`, e.headers);
      }
      throw e;
    }
  }

  // ---------- blocks ----------

  private hasBlocked(blocker: string, blocked: string): boolean {
    return this.sql.exec("SELECT 1 FROM blocks WHERE blocker = ? AND blocked = ?", blocker, blocked).toArray().length > 0;
  }

  private blockedEitherWay(a: string, b: string): boolean {
    return this.hasBlocked(a, b) || this.hasBlocked(b, a);
  }

  /**
   * The user a friend, block or report request names. A banned user, or one who blocked the caller,
   * answers `404 unknown_code` exactly like a code no one has, so no route reveals a block or a ban.
   */
  private knownUser(caller: Caller, code: string): UserRow {
    const row = this.sql.exec<UserRow>("SELECT * FROM users WHERE code = ?", code).toArray()[0];
    if (!row || this.isBanned(code) || this.hasBlocked(code, caller.code)) {
      throw new HttpError(404, "unknown_code", "no one has that code");
    }
    return row;
  }

  /** GET /v1/blocks: the users I blocked, newest first, with their current name and pet name. */
  private listBlocks(caller: Caller): Response {
    const rows = this.sql.exec<{ code: string; name: string; pet_name: string; created_at: number }>(
      `SELECT u.code, u.name, u.pet_name, b.created_at FROM blocks b JOIN users u ON u.code = b.blocked
       WHERE b.blocker = ? ORDER BY b.created_at DESC, u.code`,
      caller.code,
    ).toArray();
    return json({ ok: true, blocks: rows.map((r) => ({ code: r.code, name: r.name, petName: r.pet_name, since: r.created_at })) });
  }

  /**
   * POST /v1/blocks with `{ code }`: ends the friendship, drops any friend request between us, and hides
   * us from each other. If we share a
   * party, the blocked user leaves it when I host, I leave it when they host, and otherwise we just stop
   * seeing each other in it. Blocking someone already blocked is a no-op success (`blocked: false`).
   */
  private async block(req: Request, caller: Caller, now: number): Promise<Response> {
    const body = await readBody(req, ["code"]);
    const code = parseFriendCode(body.code);
    if (code === caller.code) throw new HttpError(400, "self_block", "you cannot block yourself");
    const already = this.hasBlocked(caller.code, code);
    // Re-blocking someone I already blocked is answered from my own list, so it reveals nothing new.
    const row = (already ? this.sql.exec<UserRow>("SELECT * FROM users WHERE code = ?", code).toArray()[0] : undefined)
      ?? this.knownUser(caller, code);
    if (!already) this.blockUser(caller.code, code, now);
    return json({ ok: true, blocked: !already, block: { code, name: row.name, petName: row.pet_name } });
  }

  /**
   * Blocks `code` for `blocker`: ends the friendship and requests, applies the party rule above and the
   * crew rule (crewService.ts `onBlock`). Returns false when the block already existed.
   */
  private blockUser(blocker: string, code: string, now: number): boolean {
    if (this.hasBlocked(blocker, code)) return false;
    const count = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM blocks WHERE blocker = ?", blocker).one().n;
    if (count >= MAX_BLOCKS) throw new HttpError(409, "block_limit", `you already blocked ${MAX_BLOCKS} people`);
    const mine = this.currentParty(blocker, now);
    const shared = mine !== null && mine === this.currentParty(code, now) ? mine : null;
    const host = shared ? this.sql.exec<{ host: string }>("SELECT host FROM parties WHERE code = ?", shared).one().host : null;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?, ?, ?)", blocker, code, now);
      this.sql.exec("DELETE FROM friends WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)", blocker, code, code, blocker);
      this.deleteRequests(blocker, code);
      if (host === blocker) this.leaveParty(code, now);
      else if (host === code) this.leaveParty(blocker, now);
      this.crews.onBlock(blocker, code, now);
    });
    return true;
  }

  /** DELETE /v1/blocks/{code}: lifts my block. The friendship is not restored; either can add again. */
  private unblock(caller: Caller, raw: string): Response {
    const code = parseFriendCode(raw);
    const unblocked = this.sql.exec("DELETE FROM blocks WHERE blocker = ? AND blocked = ?", caller.code, code).rowsWritten > 0;
    return json({ ok: true, unblocked });
  }

  // ---------- reports, bans and name holds ----------

  private isBanned(code: string): boolean {
    return this.sql.exec("SELECT 1 FROM bans WHERE code = ?", code).toArray().length > 0;
  }

  private requireNotBanned(caller: Caller): void {
    if (this.isBanned(caller.code)) throw new HttpError(403, "banned", "this account can no longer use Party");
  }

  /**
   * A banned user cannot change their name or pet name, and no one can set again a name a maintainer
   * replaced. Unchanged names pass, so the app can keep sending the whole profile.
   */
  private checkNames(caller: Caller, next: Profile): void {
    const nameChanged = next.name !== caller.profile.name;
    const petChanged = next.petName !== caller.profile.petName;
    if (!nameChanged && !petChanged) return;
    this.requireNotBanned(caller);
    const holds = this.sql.exec<{ kind: string; value: string }>(
      "SELECT kind, value FROM name_holds WHERE code = ?", caller.code).toArray();
    const held = (kind: string, value: string) => holds.some((h) =>
      h.kind === kind && h.value.localeCompare(value, undefined, { sensitivity: "base" }) === 0);
    if (nameChanged && held("name", next.name)) {
      throw new HttpError(400, "name_not_allowed", "That name isn't allowed. Please pick another.");
    }
    if (petChanged && held("pet", next.petName)) {
      throw new HttpError(400, "pet_name_not_allowed", "That pet name isn't allowed. Please pick another.");
    }
  }

  /**
   * POST /v1/reports with `{ code, reason, note? }`: stores a report with the reported user's current
   * name and pet name. A second report about the same user while the first is still open updates it
   * (`created: false`), so the review queue holds one entry per reporter and user.
   */
  private async report(req: Request, caller: Caller, now: number): Promise<Response> {
    const body = await readBody(req, REPORT_FIELDS);
    const code = parseFriendCode(body.code);
    const { reason, note } = parseReport(body);
    if (code === caller.code) throw new HttpError(400, "self_report", "you cannot report yourself");
    const row = this.knownUser(caller, code);
    this.rateLimit("report:" + caller.code, REPORTS_PER_MIN, now);
    const open = this.sql.exec<{ id: number }>(
      "SELECT id FROM reports WHERE reporter = ? AND reported = ? AND resolved_at IS NULL", caller.code, code).toArray()[0];
    if (open) {
      this.sql.exec("UPDATE reports SET reason = ?, note = ?, name = ?, pet_name = ?, created_at = ? WHERE id = ?",
        reason, note, row.name, row.pet_name, now, open.id);
      return json({ ok: true, created: false });
    }
    const today = this.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM reports WHERE reporter = ? AND created_at > ?", caller.code, now - 86_400).one().n;
    if (today >= MAX_REPORTS_PER_DAY) {
      throw new HttpError(429, "report_limit", `at most ${MAX_REPORTS_PER_DAY} reports a day`);
    }
    this.sql.exec(
      `INSERT INTO reports (reporter, reported, reason, note, name, pet_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      caller.code, code, reason, note, row.name, row.pet_name, now,
    );
    return json({ ok: true, created: true }, 201);
  }

  /** GET /v1/admin/reports[?status=all]: open (or all) reports, newest first, with who is involved now. */
  private adminReports(openOnly: boolean): Response {
    const rows = this.sql.exec<{
      id: number; reporter: string; reported: string; reason: string; note: string | null; name: string; pet_name: string;
      created_at: number; resolved_at: number | null; resolution: string | null;
      reporter_name: string | null; current_name: string | null; current_pet_name: string | null;
      banned: number; open_reports: number;
    }>(
      `SELECT r.*, a.name AS reporter_name, u.name AS current_name, u.pet_name AS current_pet_name,
         EXISTS (SELECT 1 FROM bans WHERE code = r.reported) AS banned,
         (SELECT COUNT(*) FROM reports o WHERE o.reported = r.reported AND o.resolved_at IS NULL) AS open_reports
       FROM reports r LEFT JOIN users a ON a.code = r.reporter LEFT JOIN users u ON u.code = r.reported
       WHERE ? = 0 OR r.resolved_at IS NULL
       ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
      openOnly ? 1 : 0, ADMIN_REPORTS_PAGE,
    ).toArray();
    const reports = rows.map((r) => ({
      id: r.id,
      createdAt: r.created_at,
      reason: r.reason,
      note: r.note,
      resolvedAt: r.resolved_at,
      resolution: r.resolution,
      reporter: { code: r.reporter, name: r.reporter_name },
      reported: {
        code: r.reported,
        name: r.name,
        petName: r.pet_name,
        currentName: r.current_name,
        currentPetName: r.current_pet_name,
        banned: r.banned === 1,
        openReports: r.open_reports,
      },
    }));
    return json({ ok: true, reports });
  }

  /** POST /v1/admin/reports/{id}/dismiss: closes a report without acting on the user. */
  private dismissReport(id: number, now: number): Response {
    const done = this.sql.exec(
      "UPDATE reports SET resolved_at = ?, resolution = 'dismissed' WHERE id = ? AND resolved_at IS NULL", now, id).rowsWritten > 0;
    if (!done && this.sql.exec("SELECT 1 FROM reports WHERE id = ?", id).toArray().length === 0) {
      throw new HttpError(404, "report_not_found", "no report has that id");
    }
    return json({ ok: true, dismissed: done });
  }

  /** The user an admin route acts on, or 404. */
  private adminTarget(raw: string): UserRow {
    const code = parseFriendCode(raw);
    const row = this.sql.exec<UserRow>("SELECT * FROM users WHERE code = ?", code).toArray()[0];
    if (!row) throw new HttpError(404, "unknown_code", "no one has that code");
    return row;
  }

  private resolveReportsAbout(code: string, resolution: string, now: number): void {
    this.sql.exec("UPDATE reports SET resolved_at = ?, resolution = ? WHERE reported = ? AND resolved_at IS NULL",
      now, resolution, code);
  }

  /**
   * POST /v1/admin/users/{code}/rename: replaces the name and pet name with the defaults new users get,
   * holds the old ones so the user cannot set them again, and resolves open reports about the user.
   */
  private adminRename(raw: string, now: number): Response {
    const row = this.adminTarget(raw);
    this.ctx.storage.transactionSync(() => {
      if (row.name !== DEFAULT_NAME || row.pet_name !== DEFAULT_PET_NAME) {
        const hold = "INSERT OR IGNORE INTO name_holds (code, kind, value, created_at) VALUES (?, ?, ?, ?)";
        if (row.name !== DEFAULT_NAME) this.sql.exec(hold, row.code, "name", row.name, now);
        if (row.pet_name !== DEFAULT_PET_NAME) this.sql.exec(hold, row.code, "pet", row.pet_name, now);
        this.sql.exec("UPDATE users SET name = ?, pet_name = ? WHERE code = ?", DEFAULT_NAME, DEFAULT_PET_NAME, row.code);
      }
      this.resolveReportsAbout(row.code, "renamed", now);
    });
    // The moderation reply drops the display-only Study Level fields: it is about the names.
    const { studyLevel: _level, nameplate: _nameplate, ...renamed } = rowToProfile(row);
    return json({ ok: true, profile: { ...renamed, name: DEFAULT_NAME, petName: DEFAULT_PET_NAME } });
  }

  /**
   * POST /v1/admin/users/{code}/ban: the user leaves their party, disappears for everyone else and
   * cannot set a name or join parties; their data stays, so the ban can be lifted.
   */
  private adminBan(raw: string, now: number): Response {
    const row = this.adminTarget(raw);
    let banned = false;
    this.ctx.storage.transactionSync(() => {
      banned = this.sql.exec("INSERT OR IGNORE INTO bans (code, created_at) VALUES (?, ?)", row.code, now).rowsWritten > 0;
      this.leaveParty(row.code, now);
      this.crews.onBan(row.code, now);
      this.resolveReportsAbout(row.code, "banned", now);
    });
    return json({ ok: true, banned });
  }

  /**
   * DELETE /v1/admin/users/{code}: deletes the user as DELETE /v1/me does, for re-applying account
   * deletions a restore brought back. Apple is not called: the grant was revoked at the first deletion.
   */
  private adminDelete(raw: string, now: number): Response {
    const code = parseFriendCode(raw);
    const deleted = this.userExists(code);
    if (deleted) this.ctx.storage.transactionSync(() => this.purgeUser(code, now));
    return json({ ok: true, deleted });
  }

  /** DELETE /v1/admin/users/{code}/ban: lifts a ban. Friendships come back as they were. */
  private adminUnban(raw: string): Response {
    const code = parseFriendCode(raw);
    const unbanned = this.sql.exec("DELETE FROM bans WHERE code = ?", code).rowsWritten > 0;
    return json({ ok: true, unbanned });
  }

  /** GET /v1/admin/users/{code}/grants: the limited edition items the maintainer granted the user, and its entitlements. */
  private adminListGrants(raw: string, now: number): Response {
    const code = this.adminTarget(raw).code;
    return json({ ok: true, grants: this.grantsOf(code), entitlements: this.activeEntitlements(code, now) });
  }

  /** POST /v1/admin/users/{code}/grants with `{ item }`: gives the user the item; granting it again is a no-op. */
  private async adminGrant(req: Request, raw: string, now: number): Promise<Response> {
    const item = await readGrant(req);
    const row = this.adminTarget(raw);
    const granted = this.sql.exec("INSERT OR IGNORE INTO grants (code, item, created_at) VALUES (?, ?, ?)",
      row.code, item, now).rowsWritten > 0;
    return json({ ok: true, granted, grants: this.grantsOf(row.code) });
  }

  /**
   * POST /v1/admin/grants with `{ item, registeredFrom, registeredUntil }`: gives the item to every user
   * whose friend code was created in that window, such as the launch week. Users who hold it are skipped.
   */
  private async adminGrantCohort(req: Request, now: number): Promise<Response> {
    const { item, registeredFrom, registeredUntil } = await readCohort(req, now);
    const granted = this.sql.exec(
      `INSERT OR IGNORE INTO grants (code, item, created_at)
       SELECT code, ?, ? FROM users WHERE created_at >= ? AND created_at < ?`,
      item, now, registeredFrom, registeredUntil,
    ).rowsWritten;
    return json({ ok: true, granted });
  }

  /**
   * DELETE /v1/admin/users/{code}/grants/{item}: undoes a grant made by mistake. Macs that already
   * fetched it keep the item (the app never takes a grant back); new Macs will not get it.
   */
  private adminRevoke(raw: string, item: string): Response {
    const code = this.adminTarget(raw).code;
    const revoked = this.sql.exec("DELETE FROM grants WHERE code = ? AND item = ?", code, parseGrantItem(item)).rowsWritten > 0;
    return json({ ok: true, revoked, grants: this.grantsOf(code) });
  }

  private grantsOf(code: string): string[] {
    return this.sql.exec<{ item: string }>("SELECT item FROM grants WHERE code = ? ORDER BY created_at, item", code)
      .toArray().map((r) => r.item);
  }

  // ---------- grants ----------

  /**
   * GET /v1/grants: the caller's limited edition items, for signed-in accounts and anonymous users alike:
   * the maintainer's grants, oldest first, then the items the caller's entitlements bring, and the ids
   * of those entitlements.
   */
  private listGrants(caller: Caller, now: number): Response {
    this.recordFounding(caller.code, now);
    const entitlements = this.activeEntitlements(caller.code, now);
    const items = this.grantsOf(caller.code);
    for (const item of itemsOf(entitlements)) if (!items.includes(item)) items.push(item);
    return json({ ok: true, items, entitlements });
  }

  // ---------- entitlements ----------

  /**
   * Records Founding Member for a Sign in with Apple account that first signed in before the founding
   * window ended (see entitlements.ts). It runs at every sign-in and whenever the app asks for its grants,
   * so it needs no maintainer run, and accounts from before this rule (beta testers) get it on their next
   * launch. Recording is idempotent, and a recorded entitlement stays even if FOUNDING_LAUNCH changes.
   */
  private recordFounding(code: string, now: number): void {
    const account = this.sql.exec<{ created_at: number }>(
      "SELECT created_at FROM apple_accounts WHERE code = ?", code).toArray()[0];
    if (!account || !isFounding(account.created_at, foundingEnd(this.env))) return;
    this.sql.exec(
      `INSERT OR IGNORE INTO entitlements (code, entitlement, source, reference, starts_at, ends_at, created_at)
       VALUES (?, ?, ?, NULL, ?, NULL, ?)`,
      code, FOUNDING, FOUNDING, Math.min(account.created_at, now), now,
    );
  }

  /** The ids of the entitlements `code` holds at `now`, in id order. */
  private activeEntitlements(code: string, now: number): string[] {
    return this.activeEntitlementRows([code], now).map((r) => r.entitlement);
  }

  /** The badges each of `codes` shows to others; users without one are left out of the map. */
  private badgesByCode(codes: string[], now: number): Map<string, string[]> {
    const held = new Map<string, string[]>();
    for (const r of this.activeEntitlementRows(codes, now)) held.set(r.code, [...(held.get(r.code) ?? []), r.entitlement]);
    const badges = new Map<string, string[]>();
    for (const [code, entitlements] of held) {
      const shown = badgesOf(entitlements);
      if (shown.length > 0) badges.set(code, shown);
    }
    return badges;
  }

  /** The entitlements each of `codes` holds at `now`, as rows sorted by code and id. */
  private activeEntitlementRows(codes: string[], now: number) {
    if (codes.length === 0) return [];
    return this.sql.exec<{ code: string; entitlement: string }>(
      `SELECT DISTINCT code, entitlement FROM entitlements
       WHERE code IN (SELECT value FROM json_each(?)) AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?)
       ORDER BY code, entitlement`,
      JSON.stringify(codes), now, now,
    ).toArray();
  }

  // ---------- presence ----------

  private presenceOf(code: string): Presence | null {
    const live = this.live.get(code);
    if (live) return live.presence;
    const row = this.sql.exec<PresenceRow>("SELECT * FROM presence WHERE code = ?", code).toArray()[0];
    return row ? rowToPresence(row) : null;
  }

  /**
   * POST /v1/presence. Always updates the live copy; writes the row only when friends would see a
   * different status, method, phase or streak, on a new day, or when the last write is PRESENCE_FLUSH_S
   * old. The day's study minutes are written with the same flushes, and only when they changed.
   * The reply also counts the friend requests waiting for the caller (`incomingRequests`).
   */
  private async heartbeat(req: Request, caller: Caller, now: number): Promise<Response> {
    const body = await readBody(req, PRESENCE_FIELDS);
    const live = this.live.get(caller.code);
    const prev = live?.presence ?? this.presenceOf(caller.code);
    const next = parseHeartbeat(body, prev, now);
    let flushedAt = live?.flushedAt ?? 0;
    let savedDay = live?.savedDay ?? null;
    const newDay = prev !== null && prev.day !== next.day;
    if (!live || !prev || newDay || presenceChanged(prev, next) || now - flushedAt >= PRESENCE_FLUSH_S) {
      this.ctx.storage.transactionSync(() => {
        if (newDay) {
          // Close out the previous day with its final count (it may not have been flushed yet).
          if (prev.todayMinutes > 0 && savedDay !== dayKey(prev)) this.saveStudyDay(caller.code, prev);
          this.sql.exec("DELETE FROM study_days WHERE code = ? AND day < ?",
            caller.code, utcDay(now - STUDY_DAY_RETENTION_DAYS * 86_400));
        }
        savedDay = this.persistPresence(caller.code, next, savedDay);
      });
      flushedAt = now;
    }
    this.live.set(caller.code, { presence: next, flushedAt, savedDay });
    // The friend requests waiting for me ride along, so the app can badge the Party tab without
    // polling the friends list while the panel is closed. Older apps ignore the field.
    return json({
      ok: true, presence: next, heartbeatSeconds: heartbeatSeconds(next.status),
      incomingRequests: this.incomingRequestCount(caller.code),
      // Study Crews (protocol 3): my crew and the join requests waiting for it, for a badge. Older apps ignore it.
      crews: this.crews.heartbeatInfo(caller.code, now),
    });
  }

  /**
   * Writes a user's presence row and, when they changed, the day's study minutes. Returns the
   * `day:minutes` now saved. A zero count is skipped unless it corrects a count already saved for the
   * same day.
   */
  private persistPresence(code: string, p: Presence, savedDay: string | null): string | null {
    this.sql.exec(
      `INSERT OR REPLACE INTO presence
         (code, status, method, phase_ends_at, session_minutes, today_minutes, streak_days, day, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      code, p.status, p.method, p.phaseEndsAt, p.sessionMinutes, p.todayMinutes, p.streakDays, p.day, p.lastSeen,
    );
    if (savedDay !== dayKey(p) && (p.todayMinutes > 0 || savedDay?.startsWith(p.day + ":"))) {
      this.saveStudyDay(code, p);
      return dayKey(p);
    }
    return savedDay;
  }

  /**
   * Drops the live copy of users who stopped sending heartbeats LIVE_IDLE_S ago, writing first what is
   * not saved yet (their last heartbeat and minutes), so memory holds only recently active users and
   * nothing is lost. Run by the hourly alarm.
   */
  private evictIdlePresence(now: number): void {
    this.ctx.storage.transactionSync(() => {
      for (const [code, l] of this.live) {
        if (now - l.presence.lastSeen < LIVE_IDLE_S) continue;
        // Every heartbeat that was not written moved lastSeen past the last write.
        if (l.presence.lastSeen > l.flushedAt) this.persistPresence(code, l.presence, l.savedDay);
        this.live.delete(code);
      }
    });
  }

  private saveStudyDay(code: string, p: Presence): void {
    this.sql.exec(
      `INSERT INTO study_days (code, day, minutes) VALUES (?, ?, ?)
       ON CONFLICT (code, day) DO UPDATE SET minutes = excluded.minutes`,
      code, p.day, p.todayMinutes,
    );
  }

  // ---------- leaderboard ----------

  /**
   * GET /v1/leaderboard: study minutes of the caller and their friends in the current ISO week (by the
   * UTC calendar), summed over each user's local days. Live, not yet flushed counts are included.
   */
  private leaderboard(caller: Caller, now: number): Response {
    const today = utcDay(now);
    const days = isoWeekDays(today);
    const from = days[0];
    const to = days[6];
    const users = this.sql.exec<UserRow>(
      `SELECT * FROM users WHERE code = ?
         OR (code IN (SELECT b FROM friends WHERE a = ?) AND code NOT IN (SELECT code FROM bans))`, caller.code, caller.code,
    ).toArray();
    const perDay = new Map<string, Map<string, number>>(users.map((u) => [u.code, new Map()]));
    const rows = this.sql.exec<{ code: string; day: string; minutes: number }>(
      `SELECT code, day, minutes FROM study_days
       WHERE (code = ? OR code IN (SELECT b FROM friends WHERE a = ?)) AND day BETWEEN ? AND ?`,
      caller.code, caller.code, from, to,
    ).toArray();
    for (const r of rows) perDay.get(r.code)?.set(r.day, r.minutes);
    for (const [code, daysOfUser] of perDay) {
      const p = this.live.get(code)?.presence;
      if (p && p.day >= from && p.day <= to) daysOfUser.set(p.day, p.todayMinutes);
    }
    const entries = rankEntries(users.map((u) => ({
      minutes: [...(perDay.get(u.code)?.values() ?? [])].reduce((a, b) => a + b, 0),
      me: u.code === caller.code,
      profile: rowToProfile(u),
    })));
    return json({ ok: true, week: isoWeekKeyOfDay(today), from, to, entries });
  }

  // ---------- Sign in with Apple ----------

  /**
   * POST /v1/auth/apple with `{ identityToken, authorizationCode? }` and, optionally, the caller's
   * anonymous friends token as Bearer. Maps Apple's `sub` to one friends user:
   * - a known account returns a new token of its own for this Mac (the same friend code, friends and
   *   sync document follow the user). An anonymous caller is folded into it: its friends and study
   *   days move to the account, then the anonymous user is deleted, since the app drops its token.
   * - a new account links the caller's anonymous user (same token and friend code), or, without one,
   *   creates a user.
   * The authorization code's refresh token is stored only to revoke it on deletion.
   */
  private async signInWithApple(req: Request, now: number): Promise<Response> {
    this.rateLimit("apple:" + clientKey(req), APPLE_AUTH_PER_MIN, now);
    const body = parseAppleAuth(await readBody(req, APPLE_AUTH_FIELDS));
    const callerToken = bearer(req);
    // A token that no longer resolves (its user was deleted) signs in as if there were none.
    const live = callerToken ? await this.authenticate(req, now).catch((e: unknown) => {
      if (e instanceof HttpError && e.status === 401) return null;
      throw e;
    }) : null;
    const identityHash = await sha256Hex(body.identityToken);
    const { sub, reusableUntil } = await verifyIdentityToken(body.identityToken, now);
    // Claimed before Apple is asked about the code, with no await between the check and the insert, so
    // two copies of one token racing each other cannot both get through.
    this.claimIdentityToken(identityHash, reusableUntil, now);
    const refreshToken = body.authorizationCode
      ? await exchangeAuthorizationCode(body.authorizationCode, this.env, now)
      : null;
    const fresh = newToken();
    return this.linkAppleAccount({ sub, refreshToken, clientId: APPLE_CLIENT_ID }, live, callerToken, fresh, await sha256Hex(fresh), now);
  }

  /**
   * Finishes a sign-in Apple confirmed, for POST /v1/auth/apple and the web flow alike: links the Apple ID
   * to a friends user as described at `signInWithApple` and answers with the token this Mac should keep.
   * `live` is the caller as authenticated before any await; it is checked again here.
   */
  private linkAppleAccount(
    apple: { sub: string; refreshToken: string | null; clientId: string },
    live: Caller | null, callerToken: string | null, freshToken: string, freshHash: string, now: number,
  ): Response {
    const { sub, refreshToken, clientId } = apple;
    // Stored as null for the app's bundle id, like rows from before the column.
    const storedClient = clientId === APPLE_CLIENT_ID ? null : clientId;
    // Synchronous on purpose: the state read below cannot change before it is written.
    let result: { token: string; code: string; newAccount: boolean } | null = null;
    this.ctx.storage.transactionSync(() => {
      // The caller may have been deleted while this request waited on Apple.
      const caller = live && this.sql.exec("SELECT 1 FROM users WHERE code = ?", live.code).toArray().length > 0
        ? live : null;
      const linked = this.sql.exec<{ code: string }>(
        "SELECT code FROM apple_accounts WHERE apple_sub = ?", sub).toArray()[0]?.code;
      if (linked) {
        if (refreshToken) {
          this.sql.exec("UPDATE apple_accounts SET refresh_token = ?, client_id = ? WHERE apple_sub = ?", refreshToken, storedClient, sub);
        }
        if (caller && callerToken && caller.code === linked) {
          result = { token: callerToken, code: linked, newAccount: false };
          return;
        }
        if (caller && !this.hasAppleAccount(caller.code)) this.foldInto(caller.code, linked, now);
        this.sql.exec(
          `DELETE FROM device_tokens WHERE token_hash IN (SELECT token_hash FROM device_tokens WHERE code = ?
           ORDER BY created_at DESC, token_hash LIMIT -1 OFFSET ?)`,
          linked, MAX_DEVICE_TOKENS - 1,
        );
        this.sql.exec("INSERT INTO device_tokens (token_hash, code, created_at) VALUES (?, ?, ?)", freshHash, linked, now);
        result = { token: freshToken, code: linked, newAccount: false };
        return;
      }
      // A caller already linked to another Apple ID keeps that account; this Apple ID gets a new user.
      const code = caller && callerToken && !this.hasAppleAccount(caller.code)
        ? caller.code
        : this.insertUser(freshHash, {}, now).code;
      this.sql.exec("INSERT INTO apple_accounts (apple_sub, code, refresh_token, client_id, created_at) VALUES (?, ?, ?, ?, ?)",
        sub, code, refreshToken, storedClient, now);
      result = { token: code === caller?.code ? callerToken! : freshToken, code, newAccount: true };
    });
    const { token, code, newAccount } = result!;
    this.recordFounding(code, now);
    const profile = rowToProfile(this.sql.exec<UserRow>("SELECT * FROM users WHERE code = ?", code).one());
    return json({ ok: true, token, code, profile, newAccount });
  }

  /**
   * POST /v1/auth/apple/web/callback: Apple's form_post at the end of a web sign-in (see webauth.ts).
   * Every outcome sends the browser back to the app through a tabbi:// link, which carries a one-time code
   * on success and a short error otherwise, so the browser never shows a page of ours.
   */
  private async appleWebCallback(req: Request, now: number): Promise<Response> {
    try {
      this.rateLimit("apple:" + clientKey(req), APPLE_AUTH_PER_MIN, now);
      const clientId = servicesId(this.env);
      const form = parseWebCallback(await readText(req, MAX_CALLBACK_BYTES));
      if (form.kind === "error") return appRedirect({ error: form.error });
      const identityHash = await sha256Hex(form.idToken);
      const stateHash = await sha256Hex(form.state);
      const expectedNonce = await webNonce(form.state);
      const { sub, nonce, reusableUntil } = await verifyIdentityToken(form.idToken, now, clientId);
      // The nonce ties the token to this state, so a token from another sign-in cannot finish this one.
      if (nonce !== expectedNonce) throw new HttpError(400, "invalid_state", "state does not match the token's nonce");
      this.claimIdentityToken(identityHash, reusableUntil, now);
      // Apple wants the same redirect_uri it posted to, which is this route on whichever Worker it reached.
      const redirectUri = new URL(WEB_CALLBACK_PATH, req.url).toString();
      const refreshToken = await exchangeAuthorizationCode(form.code, this.env, now, { clientId, redirectUri });
      const code = newToken();
      this.sql.exec(
        `INSERT INTO web_sign_ins (code_hash, state_hash, apple_sub, client_id, refresh_token, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        await sha256Hex(code), stateHash, sub, clientId, refreshToken, now + WEB_CODE_TTL_S,
      );
      return appRedirect({ code });
    } catch (e) {
      if (e instanceof HttpError) return appRedirect({ error: e.error });
      this.recordFailure(now);
      logEvent("error", "apple_web_callback_failed", errorFields(e));
      return appRedirect({ error: "internal" });
    }
  }

  /**
   * POST /v1/auth/apple/web/token with `{ code, state }` and, optionally, the caller's anonymous friends
   * token as Bearer: exchanges the one-time code from the web callback for a session, exactly as
   * POST /v1/auth/apple would answer. The code is spent by the first attempt, right or wrong, and works
   * only with its state within WEB_CODE_TTL_S.
   */
  private async appleWebToken(req: Request, now: number): Promise<Response> {
    this.rateLimit("apple:" + clientKey(req), APPLE_AUTH_PER_MIN, now);
    const body = parseWebToken(await readBody(req, WEB_TOKEN_FIELDS));
    const callerToken = bearer(req);
    const live = callerToken ? await this.authenticate(req, now).catch((e: unknown) => {
      if (e instanceof HttpError && e.status === 401) return null;
      throw e;
    }) : null;
    const codeHash = await sha256Hex(body.code);
    const stateHash = await sha256Hex(body.state);
    const fresh = newToken();
    const freshHash = await sha256Hex(fresh);

    // No awaits from here on, so two requests with one code cannot both find it.
    const pending = this.sql.exec<{ state_hash: string; apple_sub: string; client_id: string; refresh_token: string | null; expires_at: number }>(
      "SELECT state_hash, apple_sub, client_id, refresh_token, expires_at FROM web_sign_ins WHERE code_hash = ?", codeHash,
    ).toArray()[0];
    if (pending) this.sql.exec("DELETE FROM web_sign_ins WHERE code_hash = ?", codeHash);
    if (!pending || pending.expires_at < now || pending.state_hash !== stateHash) {
      throw new HttpError(401, "invalid_code", "sign-in code is invalid or expired, sign in again");
    }
    return this.linkAppleAccount(
      { sub: pending.apple_sub, refreshToken: pending.refresh_token, clientId: pending.client_id },
      live, callerToken, fresh, freshHash, now,
    );
  }

  /**
   * POST /v1/auth/signout: the caller's token stops working; the account and every other Mac's token
   * stay. A per-Mac token is deleted. The first Mac's token lives on the user row, so it is replaced by
   * the hash of a token nobody holds. An anonymous user is refused, since it would lose its only token.
   */
  private async signOut(caller: Caller): Promise<Response> {
    this.requireAccount(caller);
    const retired = await sha256Hex(newToken());
    this.sql.exec("DELETE FROM device_tokens WHERE token_hash = ?", caller.tokenHash);
    this.sql.exec("UPDATE users SET token_hash = ? WHERE token_hash = ?", retired, caller.tokenHash);
    return json({ ok: true });
  }

  /**
   * Accepts an identity token once: a second sign-in with the same token is refused, even with a fresh
   * IP or after the first one failed later on (the user signs in with Apple again, which mints a new
   * token). Hashes are dropped once their token has expired, so the table stays small.
   */
  private claimIdentityToken(hash: string, reusableUntil: number, now: number): void {
    this.sql.exec("DELETE FROM used_identity_tokens WHERE expires_at < ?", now);
    const used = this.sql.exec("SELECT 1 FROM used_identity_tokens WHERE token_hash = ?", hash).toArray().length > 0;
    if (used) throw invalidToken("already used");
    this.sql.exec("INSERT INTO used_identity_tokens (token_hash, expires_at) VALUES (?, ?)", hash, reusableUntil);
  }

  private hasAppleAccount(code: string): boolean {
    return this.sql.exec("SELECT 1 FROM apple_accounts WHERE code = ?", code).toArray().length > 0;
  }

  /**
   * Moves an anonymous user's friends (up to the friend limit), waiting friend requests and study days
   * (the larger count per day) to an account, then deletes the anonymous user (call inside a transaction).
   */
  private foldInto(from: string, to: string, now: number): void {
    const friends = this.sql.exec<{ b: string }>(
      `SELECT b FROM friends WHERE a = ? AND b != ? AND b NOT IN (SELECT b FROM friends WHERE a = ?)
         AND b NOT IN (SELECT blocked FROM blocks WHERE blocker = ?) AND b NOT IN (SELECT blocker FROM blocks WHERE blocked = ?)
       ORDER BY created_at`,
      from, to, to, to, to).toArray();
    let count = this.friendCount(to);
    for (const { b } of friends) {
      if (count >= MAX_FRIENDS) break;
      this.sql.exec("INSERT OR IGNORE INTO friends (a, b, created_at) VALUES (?, ?, ?), (?, ?, ?)", to, b, now, b, to, now);
      count++;
    }
    // Waiting friend requests follow the user both ways, except between the two and with friends.
    this.sql.exec(
      `INSERT OR IGNORE INTO friend_requests (sender, recipient, created_at, declined_at)
       SELECT ?, recipient, created_at, declined_at FROM friend_requests
       WHERE sender = ? AND recipient != ? AND recipient NOT IN (SELECT b FROM friends WHERE a = ?)`, to, from, to, to);
    this.sql.exec(
      `INSERT OR IGNORE INTO friend_requests (sender, recipient, created_at, declined_at)
       SELECT sender, ?, created_at, declined_at FROM friend_requests
       WHERE recipient = ? AND sender != ? AND sender NOT IN (SELECT b FROM friends WHERE a = ?)`, to, from, to, to);
    this.sql.exec(
      `INSERT INTO study_days (code, day, minutes) SELECT ?, day, minutes FROM study_days WHERE code = ? AND true
       ON CONFLICT (code, day) DO UPDATE SET minutes = MAX(minutes, excluded.minutes)`,
      to, from,
    );
    // Blocks follow the user both ways, so signing in never lifts a block.
    this.sql.exec(
      `INSERT OR IGNORE INTO blocks (blocker, blocked, created_at)
       SELECT ?, blocked, created_at FROM blocks WHERE blocker = ? AND blocked != ?`, to, from, to);
    this.sql.exec(
      `INSERT OR IGNORE INTO blocks (blocker, blocked, created_at)
       SELECT blocker, ?, created_at FROM blocks WHERE blocked = ? AND blocker != ?`, to, from, to);
    if (this.sql.exec("SELECT 1 FROM blocks WHERE blocker = ? OR blocked = ? LIMIT 1", to, to).toArray().length > 0) {
      this.sql.exec(
        `DELETE FROM friends WHERE a = ? AND (b IN (SELECT blocked FROM blocks WHERE blocker = ?)
           OR b IN (SELECT blocker FROM blocks WHERE blocked = ?))`, to, to, to);
      this.sql.exec(
        `DELETE FROM friends WHERE b = ? AND (a IN (SELECT blocked FROM blocks WHERE blocker = ?)
           OR a IN (SELECT blocker FROM blocks WHERE blocked = ?))`, to, to, to);
      this.sql.exec(
        `DELETE FROM friend_requests WHERE (sender = ? AND recipient IN (SELECT blocked FROM blocks WHERE blocker = ?
           UNION SELECT blocker FROM blocks WHERE blocked = ?))
         OR (recipient = ? AND sender IN (SELECT blocked FROM blocks WHERE blocker = ? UNION SELECT blocker FROM blocks WHERE blocked = ?))`,
        to, to, to, to, to, to);
    }
    // Reports, bans and name holds follow the user too, so signing in never lifts a ban. Reports between
    // the two are dropped: once they are one user, they would be reports about oneself.
    this.sql.exec("DELETE FROM reports WHERE (reporter = ? AND reported = ?) OR (reporter = ? AND reported = ?)", from, to, to, from);
    this.sql.exec("UPDATE reports SET reporter = ? WHERE reporter = ?", to, from);
    this.sql.exec("UPDATE reports SET reported = ? WHERE reported = ?", to, from);
    this.sql.exec("INSERT OR IGNORE INTO bans (code, created_at) SELECT ?, created_at FROM bans WHERE code = ?", to, from);
    this.sql.exec(
      "INSERT OR IGNORE INTO name_holds (code, kind, value, created_at) SELECT ?, kind, value, created_at FROM name_holds WHERE code = ?",
      to, from);
    this.sql.exec("INSERT OR IGNORE INTO grants (code, item, created_at) SELECT ?, item, created_at FROM grants WHERE code = ?", to, from);
    this.crews.foldInto(from, to, now);
    this.purgeUser(from, now);
    // An inherited ban takes the account out of its party, as banning it would; blocks the account just
    // inherited apply to its party as they would to a fresh block.
    if (this.isBanned(to)) {
      this.leaveParty(to, now);
      return;
    }
    const party = this.sql.exec<{ party: string }>("SELECT party FROM party_members WHERE code = ?", to).toArray()[0]?.party;
    if (party) this.dropMembersBlockedWithHost(party);
  }

  // ---------- sync ----------

  /** Sync belongs to Sign in with Apple accounts; an anonymous friends user has nothing to sync with. */
  private requireAccount(caller: Caller): void {
    if (!this.hasAppleAccount(caller.code)) throw new HttpError(403, "no_account", "sign in with Apple to sync");
  }

  /** GET /v1/sync: the caller's document and its revision (0 and `null` before the first write). */
  private getSync(caller: Caller): Response {
    this.requireAccount(caller);
    const row = this.sql.exec<{ revision: number; document: string; updated_at: number }>(
      "SELECT revision, document, updated_at FROM sync_documents WHERE code = ?", caller.code).toArray()[0];
    const revision = row?.revision ?? 0;
    return json(
      { ok: true, revision, updatedAt: row?.updated_at ?? null, document: row ? JSON.parse(row.document) : null },
      200, { ETag: etag(revision) },
    );
  }

  /**
   * PUT /v1/sync with `If-Match: <revision>`: replaces the document if the caller merged into the
   * current revision, else 409 with the current revision (the app pulls, merges and retries).
   */
  private async putSync(req: Request, caller: Caller, now: number): Promise<Response> {
    this.requireAccount(caller);
    const expected = parseIfMatch(req.headers.get("If-Match"));
    this.rateLimit("sync:" + caller.code, SYNC_PUT_PER_MIN, now);
    const document = JSON.stringify(await readSyncDocument(req));
    const current = this.sql.exec<{ revision: number }>(
      "SELECT revision FROM sync_documents WHERE code = ?", caller.code).toArray()[0]?.revision ?? 0;
    if (expected !== current) {
      throw new HttpError(409, "revision_conflict", `the document is at revision ${current}; pull, merge and retry`,
        { ETag: etag(current) });
    }
    const revision = current + 1;
    this.sql.exec(
      `INSERT INTO sync_documents (code, revision, document, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (code) DO UPDATE SET revision = excluded.revision, document = excluded.document,
         updated_at = excluded.updated_at`,
      caller.code, revision, document, now,
    );
    return json({ ok: true, revision, updatedAt: now }, 200, { ETag: etag(revision) });
  }

  // ---------- parties ----------

  /** GET /v1/party: the caller's party, or `null`. A member's poll counts as party activity. */
  private getParty(caller: Caller, now: number): Response {
    const code = this.currentParty(caller.code, now);
    if (code) this.touchParty(code, now, false);
    return json({ ok: true, party: code ? this.partyView(code, now, caller.code) : null });
  }

  /** POST /v1/party: creates a party with the caller as host, leaving any party they were in. */
  private async createParty(req: Request, caller: Caller, now: number): Promise<Response> {
    await readBody(req, []);
    this.requireNotBanned(caller);
    this.sweepExpiredParties(now);
    let code = newCode(6);
    for (let i = 0; i < 20 && this.partyExists(code); i++) code = newCode(6);
    if (this.partyExists(code)) throw new HttpError(503, "unavailable", "could not allocate a party code, retry");
    this.ctx.storage.transactionSync(() => {
      this.leaveParty(caller.code, now);
      this.sql.exec("INSERT INTO parties (code, host, created_at, last_active) VALUES (?, ?, ?, ?)", code, caller.code, now, now);
      this.sql.exec("INSERT INTO party_members (code, party, joined_at) VALUES (?, ?, ?)", caller.code, code, now);
    });
    return json({ ok: true, party: this.partyView(code, now, caller.code) }, 201);
  }

  /**
   * POST /v1/party/join with `{ code }` (a party code) or `{ friend }` (the friend code of an online
   * friend who is in a party). Joining leaves the caller's previous party. Joining the party the caller
   * is already in is a no-op success.
   */
  private async joinParty(req: Request, caller: Caller, now: number): Promise<Response> {
    const target = parseJoin(await readBody(req, JOIN_FIELDS));
    this.requireNotBanned(caller);
    let code: string | null;
    if ("party" in target) {
      code = this.liveParty(target.party, now);
      if (!code) throw new HttpError(404, "party_not_found", "no active party has that code");
    } else {
      const friend = target.friend;
      const isFriend = this.sql.exec("SELECT 1 FROM friends WHERE a = ? AND b = ?", caller.code, friend).toArray().length > 0;
      if (!isFriend) throw new HttpError(403, "not_friend", "you can only join the party of a friend");
      if (!isOnline(this.presenceOf(friend), now)) throw new HttpError(409, "friend_offline", "that friend is not online");
      code = this.currentParty(friend, now);
      if (!code) throw new HttpError(404, "friend_not_in_party", "that friend is not in a party");
    }
    const host = this.sql.exec<{ host: string }>("SELECT host FROM parties WHERE code = ?", code).one().host;
    // A party whose host and the caller blocked each other looks like it does not exist.
    if (this.blockedEitherWay(caller.code, host)) throw new HttpError(404, "party_not_found", "no active party has that code");
    if (this.currentParty(caller.code, now) === code) {
      this.touchParty(code, now, false);
      return json({ ok: true, joined: false, party: this.partyView(code, now, caller.code) });
    }
    if (this.memberCount(code) >= MAX_PARTY_MEMBERS) {
      throw new HttpError(409, "party_full", `a party has at most ${MAX_PARTY_MEMBERS} members`);
    }
    const party = code;
    this.ctx.storage.transactionSync(() => {
      this.leaveParty(caller.code, now);
      this.sql.exec("INSERT INTO party_members (code, party, joined_at) VALUES (?, ?, ?)", caller.code, party, now);
      this.touchParty(party, now, true);
    });
    return json({ ok: true, joined: true, party: this.partyView(party, now, caller.code) });
  }

  /** POST /v1/party/leave. Leaving when not in a party is a no-op success (`left: false`). */
  private async leavePartyRoute(req: Request, caller: Caller, now: number): Promise<Response> {
    await readBody(req, []);
    let left = false;
    this.ctx.storage.transactionSync(() => {
      left = this.leaveParty(caller.code, now);
    });
    return json({ ok: true, left });
  }

  /** POST /v1/party/session: the host starts (or replaces) the shared session every member sees. */
  private async startSession(req: Request, caller: Caller, now: number): Promise<Response> {
    const session = parseSession(await readBody(req, SESSION_FIELDS), now);
    const code = this.hostedParty(caller, now);
    this.sql.exec(
      `UPDATE parties SET session_method = ?, session_phase_ends_at = ?, session_started_at = ?, last_active = ?
       WHERE code = ?`,
      session.method, session.phaseEndsAt, now, now, code,
    );
    return json({ ok: true, party: this.partyView(code, now, caller.code) });
  }

  /** DELETE /v1/party/session: the host ends the shared session. */
  private endSession(caller: Caller, now: number): Response {
    const code = this.hostedParty(caller, now);
    this.sql.exec(
      `UPDATE parties SET session_method = NULL, session_phase_ends_at = NULL, session_started_at = NULL, last_active = ?
       WHERE code = ?`,
      now, code,
    );
    return json({ ok: true, party: this.partyView(code, now, caller.code) });
  }

  /** The caller's party, which they must host. */
  private hostedParty(caller: Caller, now: number): string {
    const code = this.currentParty(caller.code, now);
    if (!code) throw new HttpError(404, "not_in_party", "you are not in a party");
    const host = this.sql.exec<{ host: string }>("SELECT host FROM parties WHERE code = ?", code).one().host;
    if (host !== caller.code) throw new HttpError(403, "not_host", "only the host can change the shared session");
    return code;
  }

  private partyExists(code: string): boolean {
    return this.sql.exec("SELECT 1 FROM parties WHERE code = ?", code).toArray().length > 0;
  }

  /** `code` if that party exists and has not expired; an expired party is deleted on the spot. */
  private liveParty(code: string, now: number): string | null {
    const row = this.sql.exec<{ last_active: number }>("SELECT last_active FROM parties WHERE code = ?", code).toArray()[0];
    if (!row) return null;
    if (partyExpired(row.last_active, now)) {
      this.deleteParty(code);
      return null;
    }
    return code;
  }

  /** The live party a user is in, or `null`. */
  private currentParty(user: string, now: number): string | null {
    const row = this.sql.exec<{ party: string }>("SELECT party FROM party_members WHERE code = ?", user).toArray()[0];
    return row ? this.liveParty(row.party, now) : null;
  }

  private memberCount(code: string): number {
    return this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM party_members WHERE party = ?", code).one().n;
  }

  /** Records activity. Unless `force`, it writes only when the stored value is PARTY_TOUCH_S old. */
  private touchParty(code: string, now: number, force: boolean): void {
    if (force) this.sql.exec("UPDATE parties SET last_active = ? WHERE code = ?", now, code);
    else this.sql.exec("UPDATE parties SET last_active = ? WHERE code = ? AND last_active <= ?", now, code, now - PARTY_TOUCH_S);
  }

  private deleteParty(code: string): void {
    this.sql.exec("DELETE FROM party_members WHERE party = ?", code);
    this.sql.exec("DELETE FROM parties WHERE code = ?", code);
  }

  /** Expired parties are otherwise only removed when touched; this keeps storage from piling up. */
  private sweepExpiredParties(now: number): void {
    const expired = this.sql.exec<{ code: string }>(
      "SELECT code FROM parties WHERE last_active <= ? LIMIT 100", now - PARTY_IDLE_EXPIRY_S).toArray();
    for (const { code } of expired) this.deleteParty(code);
  }

  /**
   * Removes a user from their party (call inside a transaction). The last member leaving deletes the
   * party; a leaving host hands over to the longest-standing member, and members who blocked the new
   * host or were blocked by them leave too. Returns whether the user was in one.
   */
  private leaveParty(user: string, now: number): boolean {
    const row = this.sql.exec<{ party: string }>("SELECT party FROM party_members WHERE code = ?", user).toArray()[0];
    if (!row) return false;
    this.sql.exec("DELETE FROM party_members WHERE code = ?", user);
    const next = this.sql.exec<{ code: string }>(
      "SELECT code FROM party_members WHERE party = ? ORDER BY joined_at, rowid LIMIT 1", row.party).toArray()[0];
    if (!next) {
      this.deleteParty(row.party);
    } else {
      this.sql.exec(
        "UPDATE parties SET host = CASE WHEN host = ? THEN ? ELSE host END, last_active = ? WHERE code = ?",
        user, next.code, now, row.party,
      );
      this.dropMembersBlockedWithHost(row.party);
    }
    return true;
  }

  /**
   * Removes the members of a party who blocked its host or were blocked by them (call inside a
   * transaction), so a party never holds both sides of a block with the host, as POST /v1/blocks and
   * joining already guarantee. Needed when the host changes or an account inherits blocks.
   */
  private dropMembersBlockedWithHost(party: string): void {
    this.sql.exec(
      `DELETE FROM party_members WHERE party = ?1 AND code IN (
         SELECT blocked FROM blocks WHERE blocker = (SELECT host FROM parties WHERE code = ?1)
         UNION SELECT blocker FROM blocks WHERE blocked = (SELECT host FROM parties WHERE code = ?1))`,
      party,
    );
  }

  /**
   * The party as `viewer` sees it: members in join order with profiles and presence, leaving out anyone
   * the viewer blocked or was blocked by, and banned users.
   */
  private partyView(code: string, now: number, viewer: string) {
    const p = this.sql.exec<{
      host: string; created_at: number; last_active: number;
      session_method: string | null; session_phase_ends_at: number | null; session_started_at: number | null;
    }>("SELECT * FROM parties WHERE code = ?", code).one();
    const rows = this.sql.exec<UserRow & { joined_at: number }>(
      `SELECT u.*, m.joined_at FROM party_members m JOIN users u ON u.code = m.code
       WHERE m.party = ?
         AND m.code NOT IN (SELECT blocked FROM blocks WHERE blocker = ?)
         AND m.code NOT IN (SELECT blocker FROM blocks WHERE blocked = ?)
         AND (m.code = ? OR m.code NOT IN (SELECT code FROM bans))
       ORDER BY m.joined_at, m.rowid`,
      code, viewer, viewer, viewer,
    ).toArray();
    const session: PartySession | null = p.session_method !== null && p.session_phase_ends_at !== null && p.session_started_at !== null
      ? { method: p.session_method, phaseEndsAt: p.session_phase_ends_at, startedAt: p.session_started_at }
      : null;
    const badges = this.badgesByCode(rows.map((r) => r.code), now);
    return {
      code,
      host: p.host,
      createdAt: p.created_at,
      lastActive: p.last_active,
      expiresAt: p.last_active + PARTY_IDLE_EXPIRY_S,
      maxMembers: MAX_PARTY_MEMBERS,
      session,
      members: rows.map((r) => {
        const presence = this.presenceOf(r.code);
        return {
          profile: { ...rowToProfile(r), badges: badges.get(r.code) ?? [] },
          joinedAt: r.joined_at,
          host: r.code === p.host,
          presence: publicPresence(presence, now),
          online: isOnline(presence, now),
        };
      }),
    };
  }
}
