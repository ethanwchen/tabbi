# Party compatibility

People on different Tabbi versions, and on the Mac and the Windows app, must always be able to Party and be friends with each other.
This page is the policy every Party change follows, and what each protocol version changed.

## The contract

The wire format is written down once, in [`shared/schemas/party.v1.schema.json`](../shared/schemas/party.v1.schema.json) and, for Study Crews, [`shared/schemas/crews.v1.schema.json`](../shared/schemas/crews.v1.schema.json), with the endpoints and errors in [the API doc](study/backend-api.md).
[`shared/fixtures/party/party.json`](../shared/fixtures/party/party.json) pins how the Mac app writes profiles and reads sample replies, including replies from older and newer servers.
`PartyProtocolGoldenTests` keeps the Mac app equal to that fixture, `backend/test/compat.test.ts` checks the server's replies and the fixture against the schema, and the Windows port checks itself against the same files.
Nothing in the contract is Mac-only: there are no macOS fields, and Sign in with Apple is an optional way to keep one friend code across devices, never a requirement.

## Versions

Every app request carries a `Tabbi-Protocol` header with the protocol the app speaks, and a request without one is protocol 1.
`GET /` answers with the server's newest `protocol` and the oldest it still serves, `minProtocol`.
The server keeps, per user, the highest protocol any of their apps sent, and an older app on another Mac never lowers it.
The catalog (`backend/shared/catalog.json`) has its own `version`, which counts changes to the item ids.

| Protocol | Apps | What changed |
| --- | --- | --- |
| 1 | up to 1.0.0 | Instant friendships, catalog version 1 |
| 2 | from this release | Friend requests, every Closet item has a server id (catalog version 2), ten profile colors, the tab badge count in heartbeat replies |
| 3 | Study Level builds before Study Crews (1.0.6 ships 4) | The Study Level and nameplate color in the profile (`studyLevel`, `nameplate`), the catalog's `nameplates` list and `limits.maxStudyLevel` |
| 4 | from 1.0.6 | Study Crews: new `/v1/crews` routes (the weekly board and the all-time Hall of Fame among them), the `crews` catalog beside `catalog` in `GET /v1/catalog` and the `crews` field in heartbeat replies, which older apps ignore |

## Rules for every change

1. The server serves every protocol from `minProtocol` up, and `minProtocol` only rises when no supported app still speaks the older one.
2. Replies only gain fields: no field is removed, renamed or changes type, and a field an older app needs stays in every reply it reads.
3. Apps ignore reply fields they do not know, and draw a pet without any item, color or breed they do not know, instead of failing.
4. The server keeps accepting every id and limit an older app sends: catalog ids are only added, and limits only grow.
5. A request body field is only added for apps that send the protocol that introduced it, since the server refuses unknown fields to keep card and deck content out.
6. A feature an older app cannot show must still work for its user, so the server falls back to the older behavior for them (see friend requests below).
7. Every change adds a backend test with an older and a current app in the same friend pair and the same party, and updates the shared schema and fixture.

## Friend requests across versions

Since protocol 2, adding someone by code sends a friend request, and nothing is shared until they accept.
- A protocol 1 app adding someone who has a protocol 2 app sends a request too, which that person accepts or declines; the older app shows the person only once they accept.
- A request to someone whose apps are all protocol 1, which cannot show requests, becomes a friendship at once, as every add was before.
- Two protocol 1 apps keep making instant friendships.
- Someone whose app updates to protocol 2 gets requests from then on, and can still accept one by adding the sender back, as a protocol 1 app does.
- `POST /v1/friends` keeps its reply: `added` is true only when a friendship was made, and the new `status` says `requested` when the request waits.
- `GET /v1/friends` keeps `friends` as it was, and adds `incoming` and `outgoing` requests beside it.

## Pets across versions

Since catalog version 2, `costume` carries the outfit and `accessories` every worn item, hats included, so friends see a pet exactly as it looks in its owner's Closet.
An app on catalog version 1 drops the ids it does not know and still draws the rest of the pet.
When no outfit is worn, the app also puts a medical or costume hat in `costume`, as catalog version 1 apps did, so their users still see it.
A self-hosted server still on catalog version 1 refuses the newer ids, and the app then sends the profile again with only what that catalog has.

Catalog version 4 adds the mastery outfits from the Closet's Goals section (`docs/design/progression.md`): six outfits and eight accessories with new ids, while the Cozy Pajamas and the Friendship Bandana reuse `pajamas` and `bandana`, which catalog version 1 already listed and nothing drew.
Older apps drop the new ids and draw the rest of the pet.
A server still on catalog version 3 refuses them, so the app first sends the profile again without just those ids (`PartyProfileUpdate.forCatalogVersion3()`) and only falls back to what catalog version 1 takes if that is refused too.

Catalog version 5 adds release 7's shop items (`docs/economy.md`): seven outfits and eight accessories with new ids, appended after version 4's.
Older apps drop the new ids and draw the rest of the pet.
A server still on catalog version 4 refuses them, so the app first sends the profile again without just those ids (`PartyProfileUpdate.forCatalogVersion4()`), then without version 4's ids as well, and only then as catalog version 1 takes it, one catalog at a time.

## Radiant across versions

Radiant item upgrades add one profile field, `radiant`, a sorted list of worn `<item id>:<intensity>` entries (`crown:bold`), and the catalog keys `radiantItems`, `radiantIntensities` and `limits.maxRadiant`; the catalog `version` stays the same (5), since no item id changed.
Every reply that carries a profile includes `radiant` (`[]` for none), and older apps ignore the key as they ignore every reply field they do not know, so they draw the pet without the effect.
An older app never sends `radiant`, and a body without it keeps the stored list, so a user's older Mac does not clear the Radiant items their newer Mac set.
The server drops the entries it does not know instead of refusing the body, so an app that knows more Radiant items than the server still saves its profile, with the items the server knows.
A server from before Radiant refuses the field itself with `unknown_field` (400), so the app sends the profile again without `radiant` when that happens, before it leaves out anything older, so the Study Level stays.

## Study Level across versions

Protocol 3 adds two optional profile fields: `studyLevel`, the Study Level from 0 (`docs/design/progression.md`), and `nameplate`, the id of the name color picked, from the catalog's `nameplates`.
The rank is never sent: it follows from the level, so every app names it in its own language.

- They are display only.
  The server clamps `studyLevel` to 0 through `limits.maxStudyLevel` (999), refuses anything that is not a whole number and any nameplate id the catalog does not list, and never derives anything from them: not points, not the older `level` field, not the leaderboard.
- Replies carry them only for users whose app sent them, so a reply about someone on an older app looks exactly as before, and apps show no level for that person rather than a wrong one.
- Older apps (protocol 1 and 2) never send them and ignore them in replies, so an older and a current app share a party and a friends list as before.
- A current app talking to a server from before protocol 3 has the two fields refused as unknown; it sends the profile again without them (`PartyProfileUpdate.withoutStudyLevel()`), before any of the older catalog fallbacks, so Party stays online and friends there see the pet without a level.
- A value an app cannot read (a string, a level out of range, an unknown nameplate) reads as no level, or as plain, never as an error.
- The catalog's `version` stays as it was: the nameplate ids are their own list, added with the protocol, and like every id they are only ever added.

`backend/test/compat.test.ts` runs a protocol 2 app and a current app as friends in one party, an app with no protocol header beside them, and the server's validation; `PartyAccountTests` runs a current app against a server that refuses the fields; `shared/fixtures/party/party.json` pins the bodies and how replies with and without a level read on the Mac and on Windows.

## Crews across versions

Study Crews are protocol 4 and only add: new routes under `/v1/crews`, new tables, and one new field in the `GET /v1/catalog` reply (`crews`, beside the unchanged `catalog`).
- An app on protocol 1, 2 or 3 never calls a crews route, and every route it does call answers exactly as before: friends, friend requests, parties, presence and the leaderboard are untouched, and no Party reply gains a crews field.
- A user can be in a crew on a protocol 4 app and use Party on an older app (another Mac, or Windows before its update) at the same time; the older app just shows no Crew section.
  Their crew membership stays, and their minutes count only from the sessions a protocol 4 app reports.
- Crew pages carry each member's `studyLevel` the same way profiles do: only for members whose app sent one, display only, and an app that cannot read it shows no level.
- The heartbeat reply gains one field, `crews` (my crew and its waiting join requests); older apps ignore it, and nothing else in the reply changes.
- The friends leaderboard keeps summing heartbeat minutes; crews never use them, so an older app's heartbeats neither help nor hurt a crew.
- Crews routes need no `Tabbi-Protocol` header, so a third-party or older client that reaches one gets the same answer as a current app.
- Board lists and Hall of Fame pages have no fixed length (ties share a place), and Hall of Fame cursors are opaque, so an app must read them as given and never build one.
- Crest frame, emblem and color ids, like catalog ids, are only ever added once shipped; an app draws an id it does not know as the first one, so a newer server never breaks an older crews app.
- `backend/test/crews.test.ts` keeps a protocol 1, a protocol 2 and a protocol 4 app friends and in one party while the protocol 4 user is in a crew, and `backend/test/compat.test.ts` checks the shared crews fixture against the schema.
