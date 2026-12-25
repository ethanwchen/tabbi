# Tabbi friends API (client contract)

This is the contract between the Tabbi apps (Mac and Windows) and the `tabbi-friends` Cloudflare Worker in [`backend/`](../../backend).
Its JSON is also a schema, [`shared/schemas/party.v1.schema.json`](../../shared/schemas/party.v1.schema.json) (and [`crews.v1.schema.json`](../../shared/schemas/crews.v1.schema.json) for [Study Crews](#study-crews)), with golden fixtures in [`shared/fixtures/party/`](../../shared/fixtures/party) and `shared/fixtures/crews/`, and every change follows [the compatibility policy](../party-compatibility.md).
Deployment, architecture and the free-tier math are in [`backend/README.md`](../../backend/README.md); what is stored is in [`backend/PRIVACY.md`](../../backend/PRIVACY.md).

## Basics

- Production base URL: `https://tabbi-friends.drosophil-anki-friends-backend.workers.dev`.
  It is the default server in Tabbi's Party settings (`PartyServer.productionURL`); users can point the app at their own deployment there.
  A server from before the rename answers as `studynotch-friends`, which the client also accepts (`PartyClient.serviceNames`).
  Local dev: `http://localhost:8787` (`npm run dev` in `backend/`).
- The Swift client is `PartyClient` in `Sources/TabbiKitCore/Party`.
  Its end-to-end test runs against a worker with `PARTY_TEST_SERVER=http://localhost:8787 swift test --filter PartyLiveServerTests`; against production it only creates throwaway users and deletes them.
- To see the Party tab render a local worker's real data, run `TABBI_PARTY_SERVER=http://localhost:8787 swift run Tabbi --snapshot snapshots-live --kit medicine`.
  Add `TABBI_PARTY_TOKEN` and `TABBI_PARTY_CODE` from a `POST /v1/register` reply to render as that user, with the friends and party you set up for it with `curl`.
  Only plain-http (local) servers are accepted there, so a snapshot never registers users on a deployed server.
- Every route is under `/v1/` except the shallow health check `GET /`, which the Worker answers without touching storage.
- Bodies are JSON objects (`Content-Type: application/json`), at most 4096 bytes (`PUT /v1/sync`: 65536 bytes).
  An empty body counts as `{}`.
  Any field not listed for a route is rejected with `unknown_field`, so never send extra keys.
- Times are unix seconds (integers).
  Days are `YYYY-MM-DD` strings.
- Every reply is JSON with `ok: true` on success, or `ok: false` with `error` (a stable code) and `message` (English, for logs only) on failure.
  Branch on `error`, never on `message`.
- Replies are `Cache-Control: no-store`; CORS is open (`*`), so a web client works too.
- Every app request sends `Tabbi-Protocol: 4`, the Party protocol it speaks (apps from 1.0.1 sent 2, and 1.0.6 before Study Crews sent 3); a request without the header is protocol 1 (apps up to 1.0.0).
  The server keeps the highest protocol each user's apps sent and serves every protocol from `minProtocol` up (see [compatibility](../party-compatibility.md)).
- Replies may gain fields at any time: ignore what you do not know, and draw a pet without any id you do not know.

### Identity and auth

There are no passwords, and an account is optional.
`POST /v1/register` returns a secret `token` (64 hex characters) and a public 8-character friend `code`.
Store the token in the Keychain; the server keeps only its SHA-256, so a lost token cannot be recovered.
Send it on every other call as `Authorization: Bearer <token>`.
The friend code is what users share; it uses `A-Z` and `2-9` without `I`, `O`, `0` and `1`.
Codes are accepted in any case and with surrounding spaces, and the server returns them upper case.

Signing in with Apple (`POST /v1/auth/apple`) is optional and only adds sync: it links the friend code to Apple's user id, so the same friend code, friends and sync document follow the user to every Mac they sign in on.
Each Mac then has its own token for the same friend code.

### Shared catalog

[`backend/shared/catalog.json`](../../backend/shared/catalog.json) lists the valid species, breeds per species, costumes, accessories, the items that can be Radiant and their intensities, statuses, study methods, recommended heartbeat intervals and limits.
The app should bundle the same file so pickers only offer valid values.
`GET /v1/catalog` serves it too (no auth) if the app wants to check for a newer `version`.
Since protocol 3 the same reply also carries `crews`, the Study Crews catalog [`backend/shared/crews.json`](../../backend/shared/crews.json): the crest frame and emblem ids in picker order, the color ids with their hex values, and the crews limits.

## Objects

### Profile

What friends and party members see of a user.

```json
{
  "code": "K7QW2MZD",
  "name": "Ana",
  "petName": "Mochi",
  "species": "cat",
  "breed": "tabby",
  "colors": ["#F2A65A", "#FFFFFF"],
  "costume": "scrubs",
  "accessories": ["glasses", "crown"],
  "points": 1240,
  "level": 7,
  "studyLevel": 12,
  "nameplate": "honey",
  "radiant": ["crown:bold"]
}
```

| Field | Rule | Default |
| --- | --- | --- |
| `name` | text, at most 24 characters after trimming; control and invisible characters are stripped | `student` |
| `petName` | text, at most 24 characters, same cleaning | `buddy` |
| `species` | `catalog.species` (`cat`, `dog`) | `cat` |
| `breed` | must belong to the species in `catalog.breeds` | first breed of the species |
| `colors` | array of at most 10 `#RRGGBB` strings, returned upper case | `[]` |
| `costume` | `catalog.costumes` | `none` |
| `accessories` | at most 8 distinct ids from `catalog.accessories` | `[]` |
| `points` | integer 0 to 100,000,000 | `0` |
| `level` | integer 1 to 999 | `1` |
| `radiant` | array of `<item id>:<intensity>` strings naming `catalog.radiantItems` and `catalog.radiantIntensities`, at most `limits.maxRadiant` (3), returned sorted | `[]` |
| `studyLevel` | protocol 3, optional: a whole number, clamped to 0 to `catalog.limits.maxStudyLevel` (999); anything else is refused | absent |
| `nameplate` | protocol 3, optional: `catalog.nameplates` | absent |

`studyLevel` and `nameplate` are the Study Level the app earns from total focus hours and the nameplate color picked in the Closet.
They are display only: the server stores and shows them to friends and party members, and derives nothing from them (not points, `level` or the leaderboard).
A profile whose apps never sent them has neither key, so replies about users of older apps look exactly as before; older apps ignore the keys on others.
A server from before protocol 3 refuses them as unknown fields, and the app then sends the profile again without them.

The Tabbi app sends the pet as its owner sees it in the Closet: the outfit in `costume`, every worn item (hats, glasses, neck, back and aura items) in `accessories`, and `colors` in the order furBase, furShade, furAccent, furSpot, belly, costumeBase, costumeShade, costumeTrim, accessoryBase, accessoryShade.
Catalog version 1 apps sent six colors, and a medical or costume hat in `costume` when no outfit was worn; the app still does that for them, and reads it (see [compatibility](../party-compatibility.md#pets-across-versions)).
`shared/fixtures/party/party.json` lists the server id of every outfit and accessory the app draws.

`radiant` lists the worn items the owner upgraded to Radiant, which friends and party members draw with an animated effect: `["blindfolded-sorcerer:bold", "white-coat:subtle"]`.
Each entry names a costume or accessory id from `catalog.radiantItems`, a colon, and an intensity from `catalog.radiantIntensities` (`bold`, `subtle`); the app sends only the items the pet wears, sorted.
Only a `radiant` that is not an array is refused (`invalid_field`, 400).
Inside the array the server is lenient, because a newer app may know Radiant items this server does not: an entry that is not a string, not of that form, or that names an unknown item or intensity is dropped, the first entry per item is kept, then at most `limits.maxRadiant` of them, sorted.
`[]` clears it, and every reply that carries a profile includes it (`[]` for none); an app from before Radiant never sends it and ignores it.

Friends lists and party rosters add `badges` to each profile: the ids of the entitlements that user holds that show a badge, `["founding"]` for a Founding Member (see [the economy doc](../economy.md#founding-member)) and `[]` otherwise.
The app cannot write it.

When writing a profile, every field is optional.
An omitted, `null` or empty-text field keeps its current value (so a name cannot be blanked).
Changing `species` without a `breed` switches to the first breed of the new species.

Names pass a filter, because friends and party members see them.
A `name` or `petName` with a slur or an explicit term is refused with `name_not_allowed` or `pet_name_not_allowed` (400), and nothing is saved.
The terms and the reading rules live in `backend/shared/name-filter.json`: accents, case, look-alike letters, leetspeak, separators and repeated letters are seen through, and short terms only match whole words, so names like Cassandra or Scunthorpe pass.
The app runs the same filter (`PartyNameFilter`) for instant feedback, and `backend/shared/name-filter-cases.json` holds both to the same cases.

### Presence

What a user is doing right now, as reported by their last heartbeat.

```json
{
  "status": "studying",
  "method": "pomodoro",
  "phaseEndsAt": 1790000000,
  "sessionMinutes": 50,
  "todayMinutes": 125,
  "streakDays": 12,
  "day": "2026-10-01",
  "lastSeen": 1789999100
}
```

- `status`: `studying`, `break`, `idle` or `offline`.
- `method`: a `catalog.studyMethods` id or `null`; `phaseEndsAt`: when the current pomodoro/break phase ends, or `null`.
  Both are only kept while `studying` or on a `break`, and `sessionMinutes` is 0 otherwise.
- `day`: the user's local calendar day that `todayMinutes` belongs to.
- `lastSeen`: server time of the last heartbeat.

Friends and party members get presence together with an `online` flag.
A user is online until 2.5 heartbeat intervals pass without a heartbeat (300 s while studying or on a break, 750 s while idle), or at once after an `offline` heartbeat.
When a user is not online, others see their presence with `status: "offline"`, `method` and `phaseEndsAt` `null` and `sessionMinutes` 0; `todayMinutes`, `streakDays` and `day` keep their last values.
Presence is `null` for a user who never sent a heartbeat.

To show a countdown, use `phaseEndsAt` and count down locally; do not poll faster to keep a timer accurate.

### Party

```json
{
  "code": "Q4RT8M",
  "host": "K7QW2MZD",
  "createdAt": 1789990000,
  "lastActive": 1789999000,
  "expiresAt": 1790042200,
  "maxMembers": 8,
  "session": { "method": "pomodoro", "phaseEndsAt": 1790000000, "startedAt": 1789998500 },
  "members": [
    { "profile": { "...": "Profile" }, "joinedAt": 1789990000, "host": true, "presence": { "...": "Presence" }, "online": true }
  ]
}
```

- `code`: 6 characters from the same alphabet as friend codes; share it to invite anyone, friend or not.
- `members` are in join order; the first one is the longest-standing member.
  Members I blocked, or who blocked me, are left out.
- `session` is `null` unless the host started a shared session.
- `expiresAt` is `lastActive + 43200`: a party disappears after 12 hours without activity.
  Creating, joining, leaving, changing the session and members' polls all count as activity (polls are recorded at most every 10 minutes, so `lastActive` may lag by that much).

## Routes

Auth column: "token" means `Authorization: Bearer <token>` is required.

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /` | none | health check |
| `GET /v1/health` | none | deep health check for uptime monitors: 200 once the Hub has read its storage, 503 `degraded` after a burst of server errors, see [`ops.md`](../ops.md#health-check) |
| `GET /v1/catalog` | none | the shared catalog |
| `POST /v1/register` | none or token | create a user, or update the profile of an existing one |
| `POST /v1/auth/apple` | none or token | sign in with Apple: link or adopt the account's friend code |
| `POST /v1/auth/apple/web/callback` | none (Apple's form_post) | web sign-in: Apple posts here, the browser goes on to `tabbi://auth/apple` |
| `POST /v1/auth/apple/web/token` | none or token | web sign-in: exchange the one-time code, same reply as `POST /v1/auth/apple` |
| `POST /v1/auth/signout` | token, Apple account | sign this Mac out: its token stops working |
| `GET /v1/me` | token | my profile |
| `PATCH /v1/me` | token | update my profile |
| `DELETE /v1/me` | token | delete me and everything about me |
| `GET /v1/friends` | token | my friends with profile, presence and party, and friend requests either way |
| `POST /v1/friends` | token | ask someone to be friends by code |
| `POST /v1/friends/{code}/accept` | token | accept their friend request |
| `DELETE /v1/friends/{code}` | token | remove a friend, cancel my request or decline theirs |
| `GET /v1/blocks` | token | the users I blocked |
| `POST /v1/blocks` | token | block a user |
| `DELETE /v1/blocks/{code}` | token | unblock a user |
| `POST /v1/reports` | token | report a user to the maintainer |
| `POST /v1/presence` | token | heartbeat |
| `GET /v1/leaderboard` | token | this week's study minutes, me and my friends |
| `GET /v1/party` | token | my party or `null` |
| `POST /v1/party` | token | create a party |
| `POST /v1/party/join` | token | join a party by code or through a friend |
| `POST /v1/party/leave` | token | leave my party |
| `POST /v1/party/session` | token, host | start or replace the shared session |
| `DELETE /v1/party/session` | token, host | end the shared session |
| `GET /v1/sync` | token, Apple account | my sync document and its revision |
| `PUT /v1/sync` | token, Apple account | replace my sync document if I merged into the current revision |
| `GET /v1/grants` | token | the limited edition items the maintainer granted me |
| `GET /v1/crews/mine` | token | my crew or `null`, and the current crew week, see [Study Crews](#study-crews) |
| `POST /v1/crews` | token | create a crew |
| `PATCH /v1/crews/mine` | token, owner | edit my crew |
| `PATCH /v1/crews/mine/me` | token | my own settings in my crew (`showPet`) |
| `POST /v1/crews/join` | token | join a crew by invite code, or ask to join a public crew by id |
| `POST /v1/crews/requests/cancel` | token | withdraw my request to join a crew |
| `POST /v1/crews/mine/requests/{ref}/approve` | token, owner | let someone who asked into my crew |
| `POST /v1/crews/mine/requests/{ref}/decline` | token, owner | turn a request down, quietly |
| `POST /v1/crews/leave` | token | leave my crew |
| `POST /v1/crews/mine/members/{ref}/remove` | token, owner | remove a member for good |
| `GET /v1/crews` | token | search public crews by name |
| `GET /v1/crews/board` | token | this week's live places 1 to 3 and last week's featured crews |
| `GET /v1/crews/hall` | token | the all-time Hall of Fame of medals, 20 crews a page |
| `GET /v1/crews/{id}` | token | a crew page with its members' pets |
| `POST /v1/crews/sessions` | token | report finished focus sessions |
| `POST /v1/crews/reports` | token | report a crew or one of its members |
| `POST /v1/crews/block` | token | block a member of a crew |
| `POST /v1/suggestions` | none | the website's Suggest form: send the maintainer an idea |
| `POST /v1/crashes` | none | a crash report the person agreed to send |
| `GET /v1/public/downloads` | none | the website's rounded download figure, see [Downloads](#downloads-maintainer) |
| `GET /v1/public/downloads/badge` | none | the README's shields.io badge with the exact total, see [Downloads](#downloads-maintainer) |
| `/v1/admin/...` | admin token | the maintainer's report review, rename and ban, see [Moderation](#moderation-maintainer), limited edition grants, see [Limited edition grants](#limited-edition-grants-maintainer), the suggestions inbox, see [Suggestions](#suggestions-maintainer), crash reports, see [Crash reports](#crash-reports-maintainer), aggregate counts, see [Stats](#stats-maintainer), the App Store units behind the download figure, see [Downloads](#downloads-maintainer), and crew moderation, see [Crews moderation](#crews-moderation-maintainer) |

### `GET /`

`200 {"ok": true, "service": "tabbi-friends", "version": 1, "protocol": 3, "minProtocol": 1}`

`protocol` is the newest Party protocol the server speaks and `minProtocol` the oldest it still serves; a server without them speaks protocol 1.

### `GET /v1/catalog`

`200 {"ok": true, "catalog": { ...catalog.json }}`

### `POST /v1/register`

Body: any profile fields (all optional), e.g. `{"name": "Ana", "petName": "Mochi", "species": "cat", "breed": "tabby"}`.

Without a token it creates a user:
`201 {"ok": true, "token": "<64 hex>", "code": "K7QW2MZD", "profile": Profile}`.
Registration is limited to 10 per minute per IP.

With a valid token it creates nothing and applies the body like `PATCH /v1/me`:
`200 {"ok": true, "code": "K7QW2MZD", "profile": Profile}`.
This makes registration safe to retry; if the reply to a first registration was lost, the app has no token yet and simply registers again.

Errors: `invalid_json`, `unknown_field`, `invalid_field`, `name_not_allowed`, `pet_name_not_allowed`, `body_too_large`, `rate_limited`, `unauthorized` (a token was sent but is unknown), `unavailable`.

### `GET /v1/me`

`200 {"ok": true, "profile": Profile}`, plus `"banned": true` when the maintainer banned this user (see [Moderation](#moderation-maintainer)).

### `PATCH /v1/me`

Body: any profile fields.
`200 {"ok": true, "profile": Profile}` with the full updated profile, plus `"banned": true` like `GET /v1/me`, so the app learns of a ban when it connects.
Unchanged profiles cost no storage write, so it is fine to send the whole profile.

Errors: `invalid_json`, `unknown_field`, `invalid_field`, `name_not_allowed`, `pet_name_not_allowed`, `banned`, `body_too_large`.
`name_not_allowed` and `pet_name_not_allowed` also answer a name the maintainer replaced, set again (compared ignoring case and accents).
A banned user gets `403 banned` for any change of name or pet name; the other fields still save.

### `DELETE /v1/me`

Deletes the user, their friendships in both directions, presence, daily study minutes, their sync document and Apple account link, and leaves their party.
`200 {"ok": true}`.
For a Sign in with Apple account it then revokes the account's Apple refresh token: `200 {"ok": true, "appleRevoked": true}`, or `false` when there was no refresh token, the Apple secrets are unset or Apple refused (the data is deleted either way).
Afterwards the token, and every other Mac's token for the same friend code, is `unauthorized`; the app should drop it and its friend code.

### `POST /v1/auth/apple`

Body: `{"identityToken": "<JWT>", "authorizationCode": "<code>"}` from `ASAuthorizationAppleIDCredential` (the code is optional).
Send the Mac's current friends token as Bearer if it has one; omit the header otherwise.
The server checks the identity token's RS256 signature against Apple's keys (`https://appleid.apple.com/auth/keys`, cached), its issuer (`https://appleid.apple.com`), audience (`dev.tabbi.Tabbi`) and expiry, and reads only `sub` (never the email).
Each identity token is accepted once: sending the same token again (a replay, or a retry after a lost reply) is `401 invalid_identity_token`, and the app asks Apple for a new one by signing in again.

`200 {"ok": true, "token": "<64 hex>", "code": "K7QW2MZD", "profile": Profile, "newAccount": true}`.
Store `token` and `code` in place of the old ones.

- A new Apple ID with a Bearer token links that user: `token` and `code` are the caller's own, so friends keep the same code.
- A new Apple ID without one (or whose caller is already linked to another Apple ID) gets a new user.
  A Bearer token that no longer resolves (its user was deleted) counts as no token.
- An Apple ID that already has an account returns its friend code with a new token for this Mac (`newAccount: false`).
  If the caller had an anonymous user, its friends (up to the friend limit) and study minutes move to the account and the anonymous user is deleted, so the app must switch to the returned token.
  A caller that already is the account gets its own token back.
  An account keeps the tokens of its 20 most recent sign-ins besides the first Mac's; a 21st sign-in retires the oldest of them, and that Mac gets `unauthorized` and signs in again.

The authorization code is exchanged for an Apple refresh token, which is kept only to revoke it on `DELETE /v1/me`.
That needs the Worker secrets `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY`; without them, or when Apple refuses the code, the exchange is skipped, logged, and sign-in still succeeds.
Sign-ins are limited to 10 per minute per IP.

Errors: `invalid_identity_token` (401, the token is malformed, expired, already used, not Apple's or not for Tabbi; ask the user to sign in again), `apple_unavailable` (503, Apple's keys could not be fetched; the server asks Apple again at most once a minute, so retry after a minute), `invalid_json`, `unknown_field`, `invalid_field`, `rate_limited`.

### Web sign-in: `POST /v1/auth/apple/web/callback` and `POST /v1/auth/apple/web/token`

For builds that cannot use the native sign-in (the Developer ID build, whose provisioning profile lacks the entitlement, and later Windows).
The app makes a random `state` (32 random bytes, base64url, 43 characters) and keeps it in memory.
It opens `https://appleid.apple.com/auth/authorize` with `response_type=code id_token`, `response_mode=form_post`, `scope=name`, `client_id` set to the Services ID (`dev.tabbi.Tabbi.signin`), that `state`, `nonce` set to base64url(SHA-256(`state`)), and `redirect_uri` set to `https://tabbi-friends.drosophil-anki-friends-backend.workers.dev/v1/auth/apple/web/callback`.

Apple posts `state`, `code` and `id_token` (and `user` on the first sign-in, which is ignored) to the callback.
The server checks the identity token as for `POST /v1/auth/apple`, but with the Services ID as audience and with its `nonce` equal to the one derived from `state`, accepts each token once, and exchanges `code` for a refresh token as the Services ID.
It then answers `303` to `tabbi://auth/apple?code=<64 hex>`: a one-time code that works once, for 2 minutes, and only together with the `state` it was made for.
The `state` itself is not in that link, so a link that another app catches is useless on its own.
Every failure also goes back to the app, as `tabbi://auth/apple?error=<reason>`: `cancelled` (the user cancelled at Apple), `apple_error`, `invalid_state` (missing, malformed, or not the token's nonce), `invalid_identity_token`, `apple_unavailable`, `not_configured` (the Worker variable `APPLE_SERVICES_ID` is unset), `rate_limited` or `internal`.

The app then posts `{"code": "<64 hex>", "state": "<state>"}` to `POST /v1/auth/apple/web/token`, with its friends token as Bearer if it has one.
The reply, and how the account is linked or adopted, is exactly that of `POST /v1/auth/apple`.
The first attempt spends the code, right or wrong: a replay, a wrong state, an expired or unknown code are all `401 invalid_code`, and the app asks the user to sign in again.
Other errors: `invalid_json`, `unknown_field`, `invalid_field`, `rate_limited`.
Both routes count toward the 10 Apple sign-ins per minute per IP.

### `POST /v1/auth/signout`

No body.
The caller's token stops working (`unauthorized` from then on); the account, its sync document and every other Mac's token stay.
`200 {"ok": true}`.
The app sends it when the user signs out, then drops the token and its friend code; signing in again on that Mac adopts the account with a new token.
Errors: `no_account` (403, an anonymous user would lose its only token), `unauthorized`, `rate_limited`.

### `GET /v1/friends`

```
{
  "ok": true,
  "friends": [
    {
      "profile": Profile,
      "since": 1789000000,
      "presence": Presence | null,
      "online": true,
      "party": { "code": "Q4RT8M", "size": 3 } | null
    }
  ],
  "incoming": [ { "profile": Profile, "since": 1789990000 } ],
  "outgoing": [ { "profile": Profile, "since": 1789980000 } ]
}
```

`friends` is sorted by name, case-insensitively.
`party` is the friend's current (not expired) party; offer "Join" when `online` is true and `party` is not null.
`size` counts only the members you would see in that party (no one you blocked or who blocked you, and no banned users).

`incoming` lists the friend requests waiting for me to accept or decline, and `outgoing` the ones I sent, each newest first and at most 50.
A request shows only the other person's profile: their presence, party and minutes stay private until it is accepted.
A request I declined leaves my `incoming`, but stays in the sender's `outgoing` until it expires, so a decline is never announced.
Requests expire after 30 days, answered or not.
A server before protocol 2 sends neither list, which reads as no requests.

### `POST /v1/friends`

Body: `{"code": "K7QW2MZD"}`.
Asks someone to be friends; friendship is symmetric once it exists.

- We are friends already: `200 {"ok": true, "added": false, "status": "friends", "friend": Profile}`, a no-op success.
- They asked me first (even if I declined it), or their apps are all protocol 1 and cannot show a request: we are friends now, `200 {"ok": true, "added": true, "status": "friends", "friend": Profile}`.
- Otherwise the request waits for them: `200 {"ok": true, "added": false, "status": "requested", "friend": Profile}`.
  Asking again is a no-op, and does not bring back a request they declined.

`added` keeps its protocol 1 meaning (a friendship was made just now), so an app up to 1.0.0 reads a waiting request as "not added".
New requests count toward 10 a minute and 50 a day per user, and at most 50 can wait at once.

Errors:

| HTTP | `error` | Meaning |
| --- | --- | --- |
| 400 | `invalid_field` | not a valid friend code |
| 400 | `self_friend` | that is my own code |
| 404 | `unknown_code` | no user has that code, that user blocked me (a block is never revealed), or that user is banned |
| 403 | `banned` | the maintainer banned me |
| 409 | `blocked` | I blocked that user; unblock them first |
| 409 | `friend_limit` | I already have 50 friends |
| 409 | `their_friend_limit` | they already have 50 friends |
| 409 | `pending_limit` | 50 of my requests already wait for an answer |
| 429 | `request_limit` | 50 new requests today (UTC); `Retry-After` says when the next day starts |
| 429 | `rate_limited` | more than 10 new requests this minute |

### `POST /v1/friends/{code}/accept`

No body.
Accepts the request that user sent me: `200 {"ok": true, "added": true, "status": "friends", "friend": Profile}`, or `added: false` when we already were friends.
Errors: `no_request` (404) when no request from them waits for me (they cancelled it, I declined it, or it expired), so a stale Accept never sends a request of its own; `unknown_code`, `banned`, `friend_limit` and `their_friend_limit` as for `POST /v1/friends`.

### `DELETE /v1/friends/{code}`

Ends whatever links us: removes the friendship in both directions, cancels my request to them, and declines their request to me.
`200 {"ok": true, "removed": true}`; `removed` is `false` if there was nothing to end.
Errors: `invalid_field` for a malformed code.

### `GET /v1/blocks`

```
{
  "ok": true,
  "blocks": [
    { "code": "K7QW2MZD", "name": "Ben", "petName": "Mochi", "since": 1789000000 }
  ]
}
```

The users I blocked, newest first, with their current display name and pet name.
A user who deletes their account drops out of the list.

### `POST /v1/blocks`

Body: `{"code": "K7QW2MZD"}`.
A block hides two users from each other, whoever blocked whom:

- the friendship ends in both directions, so neither sees the other in `GET /v1/friends` or `GET /v1/leaderboard`;
- any friend request between the two is dropped, either way;
- neither can add the other (`POST /v1/friends` answers the blocked user `404 unknown_code` and the blocker `409 blocked`);
- neither can join a party the other hosts (`404 party_not_found`, as if it did not exist);
- in a party both are in, the blocked user is removed when I host, I leave when they host, and otherwise the two of us are left out of each other's `members`.

The blocked user is never told.
`200 {"ok": true, "blocked": true, "block": {"code": "K7QW2MZD", "name": "Ben", "petName": "Mochi"}}`; `blocked` is `false` if I had already blocked them (a no-op success).

Errors:

| HTTP | `error` | Meaning |
| --- | --- | --- |
| 400 | `invalid_field` | not a valid friend code |
| 400 | `self_block` | that is my own code |
| 404 | `unknown_code` | no user has that code, that user blocked me, or that user is banned (as for `POST /v1/friends`, so no route reveals a block or a ban) |
| 409 | `block_limit` | I already blocked 1000 users |

### `DELETE /v1/blocks/{code}`

Lifts my block on that user; only the blocker can.
The friendship is not restored: either of us can add the other again.
`200 {"ok": true, "unblocked": true}`; `unblocked` is `false` if I had not blocked them.
Errors: `invalid_field` for a malformed code.

### `POST /v1/reports`

Body: `{"code": "K7QW2MZD", "reason": "harassment", "note": "optional, up to 280 characters"}`.
`reason` is one of `inappropriate_name`, `harassment`, `spam` and `other`.
Stores a report for the maintainer with the reported user's name and pet name as they are now, my friend code, the reason, the note and the time.
The reported user is never told.
A report does not hide anyone: the app offers to block as well.
`201 {"ok": true, "created": true}`.
Reporting the same user again while my first report is still open updates it instead (`200`, `created: false`).

Errors:

| HTTP | `error` | Meaning |
| --- | --- | --- |
| 400 | `invalid_field` | not a valid friend code, an unknown reason, or a note over 280 characters |
| 400 | `self_report` | that is my own code |
| 404 | `unknown_code` | no user has that code, that user blocked me, or that user is banned |
| 429 | `rate_limited` | more than 5 reports in a minute; wait for `Retry-After` seconds |
| 429 | `report_limit` | 20 reports in the last 24 hours |

### `POST /v1/presence`

Body:

| Field | Required | Rule |
| --- | --- | --- |
| `status` | yes | `studying`, `break`, `idle` or `offline` |
| `method` | no | a `catalog.studyMethods` id or `null` |
| `phaseEndsAt` | no | unix seconds within 24 h of now, or `null` |
| `sessionMinutes` | no | integer 0 to 1440 |
| `todayMinutes` | no | integer 0 to 1440 |
| `streakDays` | no | integer 0 to 36500 |
| `day` | no | the local calendar day `todayMinutes` counts, `YYYY-MM-DD` |

Omitted counters keep their previous value, except that `todayMinutes` restarts at 0 when `day` changes.
`method` and `phaseEndsAt` are not carried over: send them with every `studying` or `break` heartbeat.
`day` defaults to the UTC day; always send the local day so minutes count toward the day the student actually studied.
It must be "today" somewhere on Earth (UTC-12 to UTC+14), which rejects a wrong clock.

`200 {"ok": true, "presence": Presence, "heartbeatSeconds": 120, "incomingRequests": 1}`.
`heartbeatSeconds` is when to send the next heartbeat (`null` after `offline`: stop sending).
`incomingRequests` counts the friend requests waiting for me, so the app can badge its Party tab without fetching the friends list while the panel is closed.
Since protocol 3 the reply also carries `crews: { requests, crew }`: my Study Crew's id (`null` outside a crew) and, when I own it, how many join requests wait for it (0 otherwise), so the app can badge the tab and notice an approval without polling the crews routes; older apps ignore it.

Errors: `invalid_json`, `unknown_field`, `invalid_field`, `body_too_large`.

### `GET /v1/leaderboard`

Study minutes of me and my friends in the current ISO week (Monday to Sunday of the UTC calendar), summed over each user's local days from their heartbeats.

```
{
  "ok": true,
  "week": "2026-W40",
  "from": "2026-09-28",
  "to": "2026-10-04",
  "entries": [
    { "rank": 1, "minutes": 840, "me": false, "profile": Profile },
    { "rank": 1, "minutes": 840, "me": true, "profile": Profile },
    { "rank": 3, "minutes": 95, "me": false, "profile": Profile }
  ]
}
```

Entries are sorted by minutes, then by name.
Ties share a rank and the next rank skips (1, 1, 3).
Users with no minutes are listed with `minutes: 0`.

### `GET /v1/party`

`200 {"ok": true, "party": Party | null}`.
Polling counts as party activity, which keeps the party alive while anyone has it open.

### `POST /v1/party`

Body: empty or `{}`.
Creates a party with me as host and only member, leaving any party I was in.
`201 {"ok": true, "party": Party}`.
Errors: `banned` (403).

### `POST /v1/party/join`

Body: exactly one of

- `{"code": "Q4RT8M"}`: join a party by its code (no friendship needed), or
- `{"friend": "K7QW2MZD"}`: join the party an online friend is in.

Joining leaves my previous party.
`200 {"ok": true, "joined": true, "party": Party}`; `joined` is `false` if I was already in that party.

Errors:

| HTTP | `error` | Meaning |
| --- | --- | --- |
| 400 | `invalid_field` | neither or both fields, or a malformed code |
| 404 | `party_not_found` | no active party has that code (it may have expired), or its host and I blocked each other |
| 403 | `not_friend` | that user is not my friend |
| 409 | `friend_offline` | that friend is not online |
| 404 | `friend_not_in_party` | that friend is not in a party |
| 409 | `party_full` | the party already has 8 members |
| 403 | `banned` | the maintainer banned me |

### `POST /v1/party/leave`

Body: empty or `{}`.
`200 {"ok": true, "left": true}`; `left` is `false` if I was not in a party.
If the host leaves, the longest-standing member becomes host; when the last member leaves, the party is deleted.
Members who blocked the new host, or whom the new host blocked, leave the party at the same time, so a party never holds both sides of a block with its host.
The same applies when Sign in with Apple carries blocks into an account that is in a party.

### `POST /v1/party/session`

Host only.
Body: `{"method": "pomodoro", "phaseEndsAt": 1790000000}`, both required; `phaseEndsAt` must be in the future and within 24 h.
Starts the shared session, or replaces it (send a new `phaseEndsAt` for each phase).
`200 {"ok": true, "party": Party}`.

Errors: `invalid_field`, `unknown_field`, `not_in_party` (404), `not_host` (403).

### `DELETE /v1/party/session`

Host only.
Ends the shared session: `200 {"ok": true, "party": Party}` with `session: null`.
Errors: `not_in_party` (404), `not_host` (403).

### `GET /v1/sync`

Only for users linked to a Sign in with Apple account; others get `403 no_account`.
`200 {"ok": true, "revision": 3, "updatedAt": 1791504000, "document": SyncDocument}` with `ETag: "3"`.
Before the first write it is `revision: 0`, `updatedAt: null` and `document: null`.

The document is the app's `SyncDocument` (`Sources/TabbiKitCore/Sync`): a JSON object with an integer `schemaVersion`, the pet's look, points per Mac, unlock ids, study days and the longest streak.
The server stores it as sent and never merges or reads its fields, so the app can extend the format without a server deploy.

### `PUT /v1/sync`

Header `If-Match: <revision>` (a bare number or the quoted `ETag`), the revision the app merged its local progress into (0 when `GET` had no document).
Body: `{"document": SyncDocument}`, at most 65536 bytes; `document` must be an object with a positive integer `schemaVersion`.
If the revision is current it replaces the document: `200 {"ok": true, "revision": 4, "updatedAt": 1791504060}` with `ETag: "4"`.
Otherwise nothing is written and the reply is `409 revision_conflict` with the current revision in `ETag`: pull with `GET`, merge (the merge never loses progress), and retry with the new revision.
Writes are limited to 20 per minute per user.

Errors: `no_account` (403), `revision_required` (428, no `If-Match`), `invalid_revision` (400), `revision_conflict` (409), `invalid_json`, `unknown_field`, `invalid_field`, `body_too_large`, `rate_limited`.

### `GET /v1/grants`

Any user, signed in with Apple or not, so a Party identity without an account gets its items too.
`200 {"ok": true, "items": ["accessory.backwardsCap", "accessory.foundersPin"], "entitlements": ["founding"]}`: the ids of the limited edition items the maintainer granted, oldest grant first, then the items the caller's entitlements bring (`[]` when there are none), and the ids of the caller's entitlements.
For a Sign in with Apple account that first signed in before the founding window ended (`FOUNDING_LAUNCH` plus 100 days, or any time while `FOUNDING_LAUNCH` is unset), this request also records Founding Member if it is not recorded yet.
The app adds each id it knows to the Closet as a granted item and never takes one back, so a later revoke only stops new Macs from getting it.
It asks once per launch, wake and identity (Party after it connects, sync after its first round when signed in), so a grant shows up on the next launch or wake.

### `POST /v1/suggestions`

The website's Suggest page (`site/build.py`) posts here; the app never does.
It takes no token, and its body is either the form's `application/x-www-form-urlencoded` fields or a JSON object (sent with CORS, like every route) with the same names:

| Field | Rules |
| --- | --- |
| `category` | required: `tab` (a new tab), `integration`, `improvement` or `other` |
| `message` | required: 10 to 2000 characters after trimming; line breaks are kept, other control and invisible characters removed |
| `email` | optional: one address of at most 254 characters, only to reply about the idea; empty means none |
| `website` | the honeypot: people never see it, so it must be empty or absent |
| `version`, `macos`, `edition` | optional: the Tabbi version, macOS version and edition, filled in when the app opened the form; each empty, or letters, digits, spaces and `. _ - ( )` up to 32 characters |

Any other field, a repeated form field or a body over 32 KB is refused.
A post whose `website` is filled in gets the success reply but is not stored.

- A form post is answered `303 See Other` to `https://tabbinotch.com/thanks`.
  When it cannot be accepted, the reply is a short HTML page with the HTTP status of the error, what went wrong and a link back to the form.
- A JSON post is answered `201 {"ok": true}`, or with the usual JSON errors.
- Any other content type is `415 unsupported_media_type`.

Limits: 3 posts a minute and 20 a UTC day per client IP (`429 rate_limited` with `Retry-After`), and 500 stored suggestions per rolling 24 hours from everyone (`503 inbox_full`).
Errors: `invalid_field`, `unknown_field`, `invalid_json`, `body_too_large`, `unsupported_media_type`, `rate_limited`, `inbox_full`.

### `POST /v1/crashes`

The app posts here only after the person agreed to send a crash report.
It takes no token, and its body is a JSON object with exactly these fields, all required:

| Field | Rules |
| --- | --- |
| `version`, `macos`, `edition` | the Tabbi version, macOS version and edition: letters, digits, spaces and `. _ - ( )`, 1 to 32 characters |
| `kind` | `signal`, `exception` or `hang` |
| `name` | the signal or exception type, as in `SIGSEGV` or `NSInvalidArgumentException`: letters, digits, `_` and `.`, up to 64 characters (never an exception's reason, which can quote what the person typed) |
| `threads` | 1 to 64 objects `{"name", "crashed", "frames"}`: `name` is up to 64 printable ASCII characters (empty for an unnamed thread), `crashed` a boolean (true for at most one thread), and `frames` up to 128 strings of 1 to 512 printable ASCII characters; at least one thread has a frame |

Any other field, at the top or in a thread, a frame that contains a home folder path (`/Users/` or `/home/`) or a body over 64 KB is refused.
The reply is `201 {"ok": true}`.

Limits: 2 posts a minute and 10 a UTC day per client IP (`429 rate_limited` with `Retry-After`), and 1000 stored reports per rolling 24 hours from everyone (`503 inbox_full`).
Errors: `invalid_field`, `unknown_field`, `invalid_json`, `body_too_large`, `rate_limited`, `inbox_full`.

### Operator routes

`GET /v1/admin/export` and `POST /v1/admin/restore` are for whoever runs the server, never for the app; see [`../security.md`](../security.md).
They need `Authorization: Bearer <ADMIN_TOKEN>` (a Worker secret of at least 32 characters) and answer 404 `not_found` to anything else, including when no admin token is set.
A wrong admin token counts as a failed authentication.
The same rules hold for the moderation routes below.

- `GET /v1/admin/export` returns `{ok, exportedAt, schemaVersion, tables}`, where `tables` maps each table name to its rows.
- `POST /v1/admin/restore` takes exactly one of `{"at": <unix seconds within the last 30 days>}` or `{"bookmark": "<undoBookmark>"}`, returns `{ok, undoBookmark}`, and restarts the Hub with the restored storage.
  Where point-in-time recovery is unavailable (local dev) it answers 501 `restore_unavailable`.
- `DELETE /v1/admin/users/{code}` deletes a user as `DELETE /v1/me` does, without calling Apple, and returns `{ok, deleted}` (`false` if no such user).
  It re-applies account deletions that a restore brought back.

## Study Crews

Study Crews (protocol 3) are standing groups of up to 20 people ranked every week by their members' focus minutes; the design is [docs/design/crews.md](../design/crews.md).
Every route needs the token and no protocol header; apps from before protocol 3 never call them and keep using Party as before.
The shapes are `$defs` in [`shared/schemas/crews.v1.schema.json`](../../shared/schemas/crews.v1.schema.json).
A crew `id` has 10 characters and an invite `code` 7, both from the friend code alphabet; a member's `ref` (10 characters) addresses them on crew pages, which never carry friend codes.
A crew's crest is a frame, an emblem and a color; their ids come from `backend/shared/crews.json` (served as `crews` by `GET /v1/catalog`), the first of each is the default, and an app draws an id it does not know as the first one.

### Crew objects

- `week`: `{ id, startsAt, endsAt }`, the crew week from Monday 00:00 UTC to the next Monday 00:00 UTC (`endsAt` exclusive), `id` its ISO week key such as `2026-W46`.
- `crewSummary`: `{ id, name, description, frame, emblem, color, visibility, laurel, trophies, golds, memberCount, maxMembers, weekMinutes }`; `golds` counts the all-time golds, which the apps draw as up to three pips on large crests.
  `visibility` is `public` or `private`; `laurel` is `gold`, `silver`, `bronze` or `null`, the place the crew won last week, which it wears this week; `trophies` counts every medal ever (every place 1 to 3); `weekMinutes` are this week's credited minutes.
- `crewDetail`: a summary plus `{ createdAt, medals, rank, crewCount, history, members, mine, owner, inviteCode, hidden }`.
  `crewCount` is how many visible crews have minutes this week (as on the board), so an app can say "12th of 38 crews".
  `history` is the last three finished weeks, newest first, each `{ week, place, minutes, medal }`: the crew's final place (`null` without minutes or while hidden), its minutes, and the medal a place 1 to 3 won; a week that ended before the crew existed is left out.
  `members` run most minutes this week first, then by name.
  `medals` is `{ gold, silver, bronze }`; `rank` is this week's live rank among all visible crews (equal minutes share it), or `null` with no minutes; `mine` and `owner` say whether I belong to and own it; `inviteCode` is sent only to members, and `hidden` (the maintainer hid the crew) is only ever `true` for members.
  Only the owner's view has `requests`, the join requests waiting, oldest first.
- `crewJoinRequest` (the owner sees it): `{ ref, name, pet, badges, requestedAt, expiresAt }`; `ref` is the request's opaque id for approve, decline and block, and `pet` is the requester's pet as a Party profile carries it.
- `crewJoinRequestMine` (the requester sees it): `{ crew: crewSummary, requestedAt, expiresAt }`.
- `crewMember`: `{ ref, name, pet, badges, weekMinutes, owner, me }`, owner first, then in join order.
  `pet` is `{ petName, species, breed, colors, costume, accessories }`, the same fields and ids as a Party profile, or `null` when the member hid their pet.
  `studyLevel` (an integer from 1) is reserved for the Study Level release and is not sent yet.
  Members I blocked or who blocked me, and banned users, are left out.
- `boardEntry`: `{ rank, minutes, crew, tiedWith?, pets? }`; `tiedWith` names up to two other crews on the same place, and `pets` (in `top` and `featured`) are the pets of the crew's three most active members that week (most minutes, hidden pets skipped, so possibly fewer); `rank` is the place by competition ranking on the week's minutes (equal minutes share it, the next place skips), and in `featured` the summary's `laurel` is the medal that place won.
- `hallEntry`: `{ rank, medals: { gold, silver, bronze }, reachedAt, crew, pets? }`; `reachedAt` is the end of the week that gave the crew its current tally, and the first page's top three carry `pets` like the board's top entries.

### `GET /v1/crews/mine`

`200 {ok, crew: crewDetail | null, week, request}`; `request` is my pending join request (`crewJoinRequestMine`) while I am in no crew, else `null`.

### `POST /v1/crews`

Body `{ name, description?, frame, emblem, color, visibility }`; `201 {ok, crew: crewDetail}` with me as owner and only member.
A frame, emblem or color id not in the catalog is `400 invalid_field`.
Names (1 to 20 characters) and descriptions (up to 120, may be empty) pass the same name filter as display names (`400 crew_name_not_allowed`, `400 description_not_allowed`), and no two crews share a name, ignoring case (`409 name_taken`).
`409 in_crew` while I am in a crew; `403 banned`; `429 crew_limit` after 3 new crews in a UTC day.

### `PATCH /v1/crews/mine`

The owner sends any of `name`, `description`, `frame`, `emblem`, `color`, `visibility`; an empty or `null` description clears it.
`200 {ok, crew}`; `404 not_in_crew`, `403 not_owner`, plus the create errors.

### `PATCH /v1/crews/mine/me`

Body `{ showPet }`: `false` replaces my pet with `null` on every crew page; my name and minutes still show.
`200 {ok, crew}`; `404 not_in_crew`.

### `POST /v1/crews/join`

Body exactly one of `{ code }` (an invite code, for any crew) or `{ crew }` (the id of a public crew).
An invite code joins at once, public or private, since the owner handed it out: `200 {ok, joined: true, crew}`, and `joined` is `false` when I am already in that crew.
A public crew by id asks its owner instead: `200 {ok, joined: false, requested: true, request: crewJoinRequestMine, crew}`.
I have at most one request at a time, so asking another crew replaces it, and asking the same crew again is a no-op success.
A request expires after 7 days, and goes away when I join any crew, when the owner approves or declines it (a decline is never announced: the request just disappears), when the owner and I block each other, when I am banned or delete my account, and when the crew is hidden or deleted.
`404 crew_not_found` for no such crew, a private crew by id, a hidden crew, or a crew whose owner and I blocked each other; `403 removed_from_crew` when its owner removed me; `409 in_crew` while I am in another crew (leave it first); `409 crew_full` at 20 members (invite codes); `409 requests_full` when 50 requests already wait for that crew; `429 request_limit` after 20 new requests in a UTC day; `403 banned`.

### `POST /v1/crews/requests/cancel`

`200 {ok, cancelled}`, `false` when I had no request.

### `POST /v1/crews/mine/requests/{ref}/approve` and `.../decline`

The owner answers a request by its `ref`.
Approve: `200 {ok, crew}` with the requester as a member; `409 crew_full` keeps the request, `409 in_crew` (they joined another crew meanwhile) drops it, and `404 request_not_found` when it is gone or expired.
Decline: `200 {ok, declined: true}`; the requester is not told and their request simply disappears.
`403 not_owner` for anyone but the owner.

### `POST /v1/crews/leave`

`200 {ok, left}` (`false` when I was in none).
A leaving owner hands the crew to the longest-standing member; the last member leaving deletes the crew.
Minutes I gave the crew this week stay with it.

### `POST /v1/crews/mine/members/{ref}/remove`

The owner removes a member, who can never join this crew again.
`200 {ok, removed: true, crew}`; `403 not_owner`, `404 member_not_found`.

### `GET /v1/crews?q=`

Public crews whose name contains `q` (case-insensitive; optional), most minutes this week first, then by name, at most 20: `200 {ok, crews: [crewSummary], week}`.
Hidden crews and crews whose owner and I blocked each other are left out.
At most 20 searches a minute.

### `GET /v1/crews/board`

`200 {ok, week, top, featured, rows, next, crewCount, mine}`.
`top` is this week's live places 1 to 3 (`boardEntry`).
`rows` are the places below, most minutes first, then by crew id, 20 at a time; `next` is the cursor for the following page (`null` at the end), and `GET /v1/crews/board?cursor=<next>` answers only `{ok, week, rows, next, crewCount}` for it.
`crewCount` is how many visible crews have minutes this week; `mine` is `{ rank, minutes }` for my crew this week (`rank` is `null` with no minutes), or `null` outside a crew.
Every entry has `tiedWith` (the other crews on its place, at most two), and the `top` and `featured` entries have `pets`.
`featured` is `{ week, entries }`, last week's frozen places with the medals they won, or `null` when last week had none.
Places use standard competition ranking on the week's minutes: two crews tied first are both first (both gold) and the next crew is third, and ties for third can place more than three crews, so neither list has a fixed length.
Both lists run most minutes first, then by crew id.
The board freezes when the week rolls over: the hourly alarm and every crews request freeze any finished week that is not frozen yet, oldest first, and give every placed crew its medal.
Hidden crews and crews with no minutes are never placed.

### `GET /v1/crews/hall?cursor=`

The all-time Hall of Fame: `200 {ok, entries: [hallEntry], next, mine}`, 20 entries a page; `mine` (first page only) is my crew's `{ rank, medals, reachedAt }`, with `rank` `null` before its first medal, or `null` outside a crew.
Every crew with at least one medal is listed, private crews included and hidden crews left out, in Olympic order: most golds, then silvers, then bronzes, then the earlier `reachedAt`, then crew id.
`rank` is 1 plus the crew's position in that whole order, so every rank is distinct.
`next` is an opaque cursor for the following page (send it back as `?cursor=`), or `null` on the last page; paging follows the order itself, so a walk through the pages never repeats or skips a crew.
A cursor the server did not hand out is `400 invalid_field`.
Medals stay with a crew through renames and edits; a deleted crew leaves the Hall of Fame.

### `GET /v1/crews/{id}`

`200 {ok, crew: crewDetail}` for my crew, any public crew, or a crew in this week's live top 3 or last week's featured entries; otherwise `404 crew_not_found`.

### `POST /v1/crews/sessions`

Body `{ sessions: [{ start, end, minutes }] }`, 1 to 20 finished focus sessions, at most 6 requests a minute.
`200 {ok, results: [{ status, credited }], week, crewMinutes, myMinutes}`, one result per session in order; `crewMinutes` is my crew's total this week (`null` outside a crew) and `myMinutes` everything credited to me this week.

| `status` | Meaning |
| --- | --- |
| `credited` | counted; `credited` minutes went to the crews I belonged to while I studied, from my join time on |
| `capped` | counted up to the daily (960) or weekly (4,800) cap; the rest dropped |
| `duplicate` | the same start and end as a session already reported; nothing counted twice |
| `overlap` | overlaps a session already reported |
| `future` | ends more than 2 minutes after the server's clock |
| `invalid` | malformed, `end` not after `start`, longer than 720 minutes, or `minutes` outside 1 to its length rounded up |
| `week_closed` | lies wholly in a frozen week (a session across the rollover counts its part in the open week) |
| `no_crew` | I belonged to no crew during it; nothing is stored |

The server credits minutes spread evenly over the session's seconds and split at UTC midnight, never a total from the app.
Repeated overlapping (5 in a UTC day) or future (3) reports and reaching a cap raise a flag for the maintainer.
The app sends each finished stretch once, retries on network errors, and drops a session once it has any `status`.

### `POST /v1/crews/reports`

Body `{ crew, member?, reason, note? }`: a crew, or one of its members by `ref`; `reason` is `inappropriate_name`, `harassment`, `spam`, `cheating` or `other`; `note` up to 280 characters.
`201 {ok, created: true}`, or `200 {ok, created: false}` when it updated my open report about the same crew and member.
`400 self_report`, `404 crew_not_found`, `404 member_not_found`, `429 report_limit` (20 reports a day across users and crews).

### `POST /v1/crews/block`

Body `{ crew, member }`: blocks that member exactly as `POST /v1/blocks` does; the owner can also pass a join request's `ref` to block the requester, which drops the request.
`200 {ok, blocked}` (`false` when I had already blocked them); `400 self_block`, `404 member_not_found`.
In a shared crew, the owner blocking a member removes them for good and a member blocking the owner leaves; any other block only hides the two from each other on crew pages.

## Moderation (maintainer)

Reports wait on the server until the maintainer reads them; nothing happens to a reported user automatically.
The `/v1/admin/` routes take the Worker secret `ADMIN_TOKEN` as Bearer token.
Set it once with `openssl rand -hex 32 | npx wrangler secret put ADMIN_TOKEN` (at least 32 characters); until it is set, every admin route answers `404 not_found`.
A missing or wrong token also gets `404 not_found` and counts toward the client's failed authentications (60 a minute, then `429 rate_limited`).

| Method and path | Purpose |
| --- | --- |
| `GET /v1/admin/reports` | open reports, newest first (at most 100); `?status=all` includes resolved ones |
| `POST /v1/admin/reports/{id}/dismiss` | close a report without acting on the user |
| `POST /v1/admin/users/{code}/rename` | replace the user's name and pet name with the placeholders `student` and `buddy` |
| `POST /v1/admin/users/{code}/ban` | ban the user |
| `DELETE /v1/admin/users/{code}/ban` | lift a ban |

To review, read the open reports:

```sh
export TABBI=https://tabbi-friends.drosophil-anki-friends-backend.workers.dev
export ADMIN_TOKEN=...   # the secret you set
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" $TABBI/v1/admin/reports | jq
```

Each report is:

```
{
  "id": 12, "createdAt": 1789000000, "reason": "inappropriate_name", "note": "...",
  "resolvedAt": null, "resolution": null,
  "reporter": { "code": "AB34CD56", "name": "Ana" },
  "reported": {
    "code": "K7QW2MZD", "name": "name when reported", "petName": "pet name when reported",
    "currentName": "Ben", "currentPetName": "Mochi", "banned": false, "openReports": 3
  }
}
```

`name` and `petName` are what the reporter saw; `currentName` and `currentPetName` are what the user is called now.
Deleting an account removes every report by or about that user.
Then act on the user, which closes every open report about them (`resolution` becomes `renamed` or `banned`), or dismiss a single report:

```sh
curl -s -X POST -H "Authorization: Bearer $ADMIN_TOKEN" $TABBI/v1/admin/users/K7QW2MZD/rename
curl -s -X POST -H "Authorization: Bearer $ADMIN_TOKEN" $TABBI/v1/admin/users/K7QW2MZD/ban
curl -s -X POST -H "Authorization: Bearer $ADMIN_TOKEN" $TABBI/v1/admin/reports/12/dismiss
```

- **Rename** for a bad name: the name and pet name become `student` and `buddy`, and the user cannot set the old ones again (`name_not_allowed`, `pet_name_not_allowed`).
  Every rename adds to what is held, so a second rename keeps the first one's names held too.
  Replies `{"ok": true, "profile": Profile}`.
- **Ban** for harassment or repeated abuse: the user leaves their party and disappears from everyone else's friend lists, parties and leaderboards.
  They cannot change their name or pet name, add friends, or create or join a party (`403 banned`), and `GET /v1/me` says `"banned": true`.
  Their data stays, so a ban can be lifted with `DELETE /v1/admin/users/{code}/ban`, which brings their friendships back as they were.
  Replies `{"ok": true, "banned": true}` (`false` if already banned).
- Sign in with Apple carries a ban, held names and reports over when an anonymous user folds into an account; the account keeps both users' held names.
- An account that inherits a ban this way leaves its party at once, just as a ban does; the next member becomes host.
- A ban also takes the user out of their Study Crew and removes the minutes they gave it in the open week.

## Crews moderation (maintainer)

Crew reports and anti-cheat flags wait here like user reports, with the same admin token.

| Method and path | Purpose |
| --- | --- |
| `GET /v1/admin/crews/reports` | open crew and crew member reports, newest first (at most 100); `?status=all` includes resolved ones |
| `POST /v1/admin/crews/reports/{id}/dismiss` | close a crew report |
| `GET /v1/admin/crews/flags` | open anti-cheat flags, newest first (at most 100); `?status=all` includes resolved ones |
| `POST /v1/admin/crews/flags/{id}/dismiss` | close a flag |
| `POST /v1/admin/crews/flags/{id}/void` | remove the flagged user's minutes for the flag's week while it is open, and close the flag |
| `GET /v1/admin/crews/{id}` | a crew with its owner, invite code and members' friend codes and minutes |
| `POST /v1/admin/crews/{id}/rename` | rename the crew to `Crew` and the first four characters of its id, clear its description, and hold the old name |
| `POST /v1/admin/crews/{id}/hide` | take the crew off search, the board and the featured spot; members keep it |
| `DELETE /v1/admin/crews/{id}/hide` | show it again |
| `DELETE /v1/admin/crews/{id}` | delete the crew; its members leave, its past awards stay as recorded |

A crew report is `{ id, createdAt, reason, note, resolvedAt, resolution, reporter, crew: { id, name, currentName }, member: { code, name, currentName } | null }`, where `name` is what the reporter saw.
A flag is `{ id, createdAt, week, kind, detail, resolvedAt, resolution, user: { code, name }, crew: { id, name } | null, weekMinutes }`, `kind` one of `daily_cap`, `weekly_cap`, `overlaps` and `future`, at most one per user, week and kind.
Void answers `{ ok, voided, frozen }`: `voided` minutes came off, and `frozen: true` (nothing voided) when the week already froze.
Renaming, hiding and deleting resolve the open reports about the crew itself (`renamed`, `hidden`, `deleted`); act on a reported member with the user routes above.
A renamed crew's old name can never be taken again (`crew_name_not_allowed`).

## Limited edition grants (maintainer)

Limited edition items are free cosmetics that points cannot buy and that are never sold or tied to donations.
Milestone items (a 7-day streak, 50 hours focused, a finished Party session) unlock in the app by themselves; event items, such as the backwards cap for launch-week users, are granted here.
A grant names an item id from [`backend/shared/limited-items.json`](../../backend/shared/limited-items.json); any other id is `400 invalid_field`.
Milestone ids are accepted too, to hand back an unlock a user lost.
The same `ADMIN_TOKEN` rules as the moderation routes apply.

| Method and path | Purpose |
| --- | --- |
| `GET /v1/admin/users/{code}/grants` | the items the maintainer granted a user, and the user's entitlements: `{ok, grants, entitlements}` |
| `POST /v1/admin/users/{code}/grants` | grant `{"item": id}` to one user: `{ok, granted, grants}` (`granted` is `false` if they already held it) |
| `DELETE /v1/admin/users/{code}/grants/{item}` | undo a grant made by mistake: `{ok, revoked, grants}` |
| `POST /v1/admin/grants` | grant `{"item", "registeredFrom", "registeredUntil"}` to every user whose friend code was created in `[registeredFrom, registeredUntil)` (unix seconds; the window must have started): `{ok, granted}` with the number of new grants |

```sh
export TABBI=https://tabbi-friends.drosophil-anki-friends-backend.workers.dev
export ADMIN_TOKEN=...   # the secret you set

# One user, by friend code
curl -s -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"item": "accessory.backwardsCap"}' $TABBI/v1/admin/users/K7QW2MZD/grants

# Everyone who joined in the launch week (unix seconds, end exclusive)
curl -s -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"item": "accessory.backwardsCap", "registeredFrom": 1791158400, "registeredUntil": 1791763200}' \
  $TABBI/v1/admin/grants

# Check or undo
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" $TABBI/v1/admin/users/K7QW2MZD/grants
curl -s -X DELETE -H "Authorization: Bearer $ADMIN_TOKEN" $TABBI/v1/admin/users/K7QW2MZD/grants/accessory.backwardsCap
```

Granting is idempotent, so running the launch-week command twice adds nothing.
Each new grant is one row write; a cohort of 10,000 users costs 10,000 of the free plan's 100,000 daily row writes, so grant large cohorts once and early in the UTC day.
Grants follow a user when an anonymous user signs in with Apple and folds into an account, and are deleted with the account.

## Suggestions (maintainer)

Suggestions from the website wait in the inbox until the maintainer deletes them, and for at most 365 days.
The same `ADMIN_TOKEN` rules as the moderation routes apply.

| Method and path | Purpose |
| --- | --- |
| `GET /v1/admin/suggestions` | the newest 100 suggestions: `{ok, suggestions, more}`; `?before={id}` returns the 100 before that id when `more` is `true` |
| `DELETE /v1/admin/suggestions/{id}` | delete a suggestion once it is read or answered: `{ok, deleted}` (`false` if no such id) |

```sh
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" $TABBI/v1/admin/suggestions | jq '.suggestions[]'
curl -s -X DELETE -H "Authorization: Bearer $ADMIN_TOKEN" $TABBI/v1/admin/suggestions/42
```

Each suggestion is `{"id": 42, "createdAt": 1789000000, "category": "tab", "message": "...", "email": null, "appVersion": "1.4.0 (52)", "macos": "15.1.0", "edition": "tabbi"}`, with `null` app facts when the form was not opened from the app.
Nothing ties a suggestion to a friend code, an IP address or anything else.

## Crash reports (maintainer)

Crash reports wait until the maintainer deletes them, and for at most 90 days.
The same `ADMIN_TOKEN` rules as the moderation routes apply.

| Method and path | Purpose |
| --- | --- |
| `GET /v1/admin/crashes` | the newest 50 reports: `{ok, crashes, more}`; `?before={id}` returns the 50 before that id when `more` is `true` |
| `DELETE /v1/admin/crashes/{id}` | delete a report once it is looked into: `{ok, deleted}` (`false` if no such id) |

```sh
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" $TABBI/v1/admin/crashes | jq '.crashes[]'
curl -s -X DELETE -H "Authorization: Bearer $ADMIN_TOKEN" $TABBI/v1/admin/crashes/42
```

Each report is `{"id": 42, "createdAt": 1789000000, "appVersion": "1.4.0 (52)", "macos": "15.1.0", "edition": "tabbi", "kind": "signal", "name": "SIGSEGV", "threads": [...]}`, with the threads as posted.
Nothing ties a report to a friend code, an IP address or anything else.

## Stats (maintainer)

`GET /v1/admin/stats` returns aggregate counts, so the maintainer can see how the service is used without the app sending anything for it.
Every number is counted from rows the service already keeps to work; the reply never contains a friend code, a name or any other per-user value.
The same `ADMIN_TOKEN` rules as the moderation routes apply.

```json
{
  "ok": true,
  "at": 1789000000,
  "users": {"total": 1204, "signedIn": 311, "banned": 2},
  "active": {"day": 240, "week": 610, "month": 902},
  "signups": [{"day": "2026-09-10", "users": 14}, "... one entry per UTC day ...", {"day": "2026-10-09", "users": 9}],
  "parties": {"open": 12, "members": 31},
  "suggestions": 4,
  "crews": {"total": 40, "public": 31, "hidden": 1, "members": 212, "activeThisWeek": 27, "openReports": 2, "openFlags": 1},
  "hub": {"since": 1788990000, "requests": 52113, "rowsRead": 640122, "rowsWritten": 2210}
}
```

- `users.total` counts friend codes (every Mac or account that turned on the Party tab and has not deleted its account), `signedIn` the ones linked to Sign in with Apple, `banned` the banned ones.
- `active` counts users whose last presence heartbeat is at most 24 hours, 7 days or 30 days old.
  The app sends heartbeats only while the Party tab is on, so these are active Party users, not everyone who runs Tabbi.
- `signups` lists new friend codes per UTC day for the last 30 days, oldest first, with zero days included.
  An anonymous user who later signs in with Apple on a Mac that already has an account folds into that account and stops counting.
- `parties` counts parties that have not expired and their members; `suggestions` counts suggestions waiting in the inbox.
- `crews` counts Study Crews (all, public and hidden ones), their members, the crews with minutes this week, and the open crew reports and anti-cheat flags.
- `hub` is what the Hub has served since it last started (a deploy or an eviction starts it over): requests and the SQLite rows they read and wrote, which is what Cloudflare bills for.
  The load test uses it to measure rows per request; see [`../ops.md`](../ops.md#scale).

Each call reads about two rows per user (one scan of `users` and one of `presence`), so check it now and then rather than polling it.
`npm run stats` in `backend/` prints these numbers next to the GitHub release download counts; see [`../ops.md`](../ops.md#product-metrics).

## Downloads (maintainer)

The website shows a total download count once it reaches 10,000 ("10,000+ downloads"), counted without the app sending anything (`src/downloads.ts`).
The total adds two sources:

- **GitHub:** the public `download_count` of every `.dmg` asset of every published release, which is one per new install: the website's `Tabbi.dmg` and the versioned `Tabbi-<version>.dmg` that the Homebrew cask fetches.
  The update zip (`Tabbi-<version>.zip`) and `appcast.xml` are left out, since Sparkle fetches them on Macs that already have Tabbi, so an update never counts as a second download.
- **App Store:** the Mac App Store edition's units, which only App Store Connect knows, so the maintainer stores the figure by hand.

`GET /v1/public/downloads` needs no token and returns only the rounded figure:

```json
{"ok": true, "milestone": 25000, "at": 1789000000}
```

- `milestone` is the largest of 10,000, 25,000, 50,000, 100,000, 250,000 and so on (1, 2.5 and 5 times a power of ten) that the total reaches, or `0` below 10,000.
- `at` is when the GitHub part was counted.
  The Hub asks GitHub at most once every 6 hours (sending the optional `GITHUB_TOKEN` secret, which lifts GitHub's limit of 60 requests an hour per IP, shared on Cloudflare's network), and the reply's `Cache-Control: public, max-age` is the time left until the next count.
  If GitHub fails, the last good count stays and the Hub tries again after 15 minutes; before any count has worked, the total is the App Store units alone.

`GET /v1/public/downloads/badge` needs no token and returns a shields.io endpoint badge with the exact total, from the same cached count, for the README.
The maintainer chose to show the exact figure there from the first download.
- It is rate limited to 30 requests a minute per client; the website asks once per build.

The two operator routes follow the same `ADMIN_TOKEN` rules as the moderation routes:

- `GET /v1/admin/downloads` returns the exact numbers: `{ok, github: {installs, updates, countedAt} | null, appStore: {units, origin, updatedAt} | null, total, milestone}`.
- `PUT /v1/admin/downloads/app-store` with `{"units": <whole number, 0 to 1,000,000,000>}` stores the App Store units to date and returns `{ok, appStore}`.
  The figure replaces the previous one; it is not added to it.

```sh
# First-time downloads (Units) since launch, from App Store Connect > Sales and Trends
curl -X PUT -H "Authorization: Bearer $TABBI_ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"units": 12345}' "$TABBI_BACKEND_URL/v1/admin/downloads/app-store"
```

The units are stored in the `download_counts` table, one row per source with an `origin` (`manual` for this route).
An App Store Connect API pull (the Sales and Trends reports, which need an API key with the Sales role kept as a Worker secret) can later write the same row with origin `app-store-connect`, from a scheduled Worker or the Hub's alarm, without changing either reply.

## Errors common to all routes

| HTTP | `error` | Meaning and what to do |
| --- | --- | --- |
| 400 | `invalid_json` | body is not a JSON object |
| 400 | `unknown_field` | body has a field the route does not accept |
| 400 | `invalid_field` | a field fails validation; `message` names it |
| 401 | `unauthorized` | missing, malformed or unknown token; if the user was deleted, register again |
| 404 | `not_found` | unknown route or method |
| 413 | `body_too_large` | body over 4096 bytes |
| 429 | `rate_limited` | over 60 requests per minute per token, or 60 failed authentications per minute from one client IP (an IPv6 /64 counts as one); wait for `Retry-After` seconds |
| 500 | `internal` | server bug; retry later |
| 503 | `unavailable` | temporarily unavailable; retry with backoff |

## Polling guidance

The service runs on the Cloudflare free plan, where requests (100,000 per day for everyone) are the binding limit.
Keep to these intervals, and stop every timer whose data is not on screen.

| What | When |
| --- | --- |
| `POST /v1/presence` | at launch, on every status, method or phase change, and then every `heartbeatSeconds` from the last reply (120 s while studying or on a break, 300 s while idle); send `offline` once when quitting or when the Mac sleeps |
| `GET /v1/friends` | when the friends panel opens, then every 60 s while it stays open |
| `GET /v1/party` | every 30 s while I am in a party and the party view is visible; once when the notch opens otherwise |
| `GET /v1/leaderboard` | once each time its view opens; no timer |
| `GET /v1/crews/mine`, `GET /v1/crews/board` | when the Crew section opens, then every 60 s while it stays open, and again when a heartbeat's `crews` changes |
| `GET /v1/crews?q=`, `GET /v1/crews/{id}`, `GET /v1/crews/hall` | when the user searches, opens a crew or opens the Hall of Fame (and the next page as they scroll); no timer |
| `POST /v1/crews/sessions` | while in a crew, after a focus stretch ends, batched (at most 20 sessions a request), retried with backoff |
| `POST /v1/auth/apple` | once, when the user taps Sign in with Apple; never on a timer |
| `POST /v1/auth/signout` | once, when the user taps Sign Out |
| `GET /v1/me`, `PATCH /v1/me` | on launch and after the user edits their pet; not on a timer |
| `GET /v1/sync` | on launch and on wake, and after a `409`; not on a timer |
| `PUT /v1/sync` | after local progress changes, debounced (for example 30 s), and once on quit |

A heartbeat whose status, method, phase and streak are unchanged is cheap but still a request, so do not send heartbeats for counters alone between scheduled ones.
Countdowns (`phaseEndsAt`, party `session.phaseEndsAt`) run locally on the client.
On `429`, back off for `Retry-After`; on `503` or network errors, retry with exponential backoff (for example 5 s, 10 s, 20 s, capped at 5 minutes).
