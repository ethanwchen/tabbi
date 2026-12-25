# Privacy

The Tabbi friends service exists so you can see which friends are studying, study together in a party where everyone's pets sit side by side, compare weekly study minutes, and study in a Study Crew that can climb the weekly top 3.
It is designed to know as little as possible.
Party and Sign in with Apple are for people 13 and older.
Before Party sends anything, the app asks the user's birth month and year and keeps the answer on the Mac; the service never receives a birth date or an age.
Sign in with Apple does not ask for a birthday, but an answer under 13 given in Party keeps signing in off on that Mac and deletes an account that was already signed in.

## What is stored

Per user, identified only by a random secret token (stored as a SHA-256 hash) and a public 8-character friend code:

- the profile: a display name (up to 24 characters, any nickname works), the pet's name (up to 24 characters), species, breed, up to 10 colors, costume, up to 8 accessories, up to 3 Radiant item upgrades the pet wears, points and level, the Study Level and nameplate color your app shares (shown to friends, and the Study Level beside your name on crew pages if you are in a crew; never used for anything else), when the friend code was created, and the newest Party protocol version your apps use (so the service knows whether they can show friend requests);
- presence from the last heartbeat: status (`studying`, `break`, `idle` or `offline`), the study method id (for example `pomodoro`), when the current phase ends, minutes in the current session, minutes studied today, the study streak in days, your local calendar day, and the time of the last heartbeat;
- study minutes per local calendar day, kept for 28 days (older days are deleted daily, whether or not you still use the service), for the weekly leaderboard;
- the friend codes you are friends with, and when each friendship started;
- friend requests you sent or received, when, and whether the recipient declined, kept for 30 days at most (an answered request is deleted at once, an unanswered or declined one after 30 days);
- the friend codes you blocked, and when;
- reports you send about another user: their friend code, their name and pet name at that moment, your friend code, the reason you picked, your optional note (up to 280 characters), the time, and, once the maintainer handles it, the outcome and when;
- if the maintainer acts on a report: whether you are banned, and every name and pet name they replaced, so they cannot be set again;
- the ids of limited edition pet items the maintainer gave you for free (for example the launch-week cap), and when;
- the party you are in, when you joined it, and, for the party itself, its 6-character code, its host, when it was created, its last activity time and the shared session the host started (study method, phase end and when it started).

Only if you use Study Crews:

- for a crew: its 10-character id, its 7-character invite code, its name (up to 20 characters), its description (up to 120), its crest (a frame, an emblem and a color), whether it is public or private, its owner's friend code, when it was created, how many medals it won in the weekly top 3 (by place) and when it reached that tally, and whether the maintainer hid it;
- your membership: which crew you are in, a random member id that crew pages use instead of your friend code, when you joined, and whether you hid your pet from crew pages;
- which crew you belonged to and when, so a session reported late counts for the crew of its time; kept 14 days after you leave;
- the focus sessions your app reports while you are in a crew: when each started and ended, its focus minutes and the minutes credited, kept 14 days (sessions while you are in no crew are not stored);
- the minutes credited to you per crew and UTC day, and each crew's total per week, kept 5 weeks (about a month), for the weekly board;
- each crew's final place and minutes in each of the last weeks, kept 5 weeks, for the "last three weeks" on its page;
- the crews placed 1 to 3 in every week (more on ties), with each one's name, crest and minutes at the time, kept for as long as the service runs, since they are the crews' medals;
- the members an owner removed from a crew, so they cannot join it again;
- a request you send to join a public crew: the crew, a random request id and when you sent it, until the owner answers it or it expires after 7 days (you have at most one at a time);
- reports you send about a crew or a crew member: the crew, the member if any, their names at that moment, your friend code, the reason, your optional note (up to 280 characters), the time and, once handled, the outcome;
- anti-cheat flags for the maintainer when your reports look wrong (a day or a week over the cap, many overlapping or future-dated sessions): your friend code, your crew, the week, the kind and when, at most one of each kind per week;
- crew names a maintainer replaced, so no crew can take them again.

Only if you choose to sign in with Apple, so your pet and progress follow you across your Macs:

- Apple's stable, app-specific user id, linked to your friend code, with the Apple client id it came from and when the link was made;
- an Apple refresh token, kept only so the service can revoke your Sign in with Apple grant when you delete your account (it is never used to read anything from Apple);
- one secret token per Mac you signed in on, and when it was made (stored as SHA-256 hashes; only about the 20 most recent sign-ins are kept, so a Mac you no longer use is dropped over time);
- a SHA-256 hash of each Apple sign-in token, kept until shortly after that token expires (Apple's expiry plus about a minute, erased by the hourly cleanup) so it cannot be used twice;
- when you sign in through the web page instead of the Mac's own sign-in, a pending sign-in (Apple's user id and refresh token, and hashes of a one-time code and of the app's random sign-in state) usable for two minutes; the app picks it up, or the hourly cleanup erases it within about an hour;
- whether you are a Founding Member (you signed in during Tabbi's first 100 days), recorded with when that started, since it is free and stays with the account;
- your sync document and when it last changed: the pet's look (species, breed, name, outfit), points earned and spent per Mac (each Mac is a random id), the ids of unlocked items, the calendar days you studied (at most 400) and your longest streak.

Nothing else.
Card content, deck names, note text, email addresses, device names and IP addresses are never accepted or stored.
Party requests carrying unexpected fields are rejected.
The sync document is stored as the app sends it (a JSON object of at most 64 KB), and the app sends only the fields listed above.
The local calendar day you send (for example `2026-10-02`) can hint at your time zone; it is used only to count minutes toward the right day.
The service never stores your name or email from Apple: the app asks Apple only for your name, never your email, and the service reads nothing but Apple's user id from the identity token.
To check a sign-in and to revoke it on deletion, the Worker talks to Apple (`appleid.apple.com`); it sends Apple only the token or code the app received from Apple.
Cloudflare, which hosts the Worker, sees connection metadata like any web host.
The Worker uses the client IP only in memory to rate-limit registration, sign-ins, bad tokens, suggestions, crash reports and failed admin logins, and never writes it to storage.
For troubleshooting, the Worker keeps short log lines at Cloudflare for as long as the Cloudflare plan keeps them (3 days on Free, 7 on Paid): the kind of request (for example `POST /v1/friends/:id`, with every code and id removed), its status and duration, and the name of any internal error.
It logs every server error and every request slower than 2 seconds, and a random 1 in 100 of the rest, including failed requests such as a rejected token.
Logs never contain tokens, friend or party codes, names, request contents or IP addresses.

## Suggestions from the website

The website's Suggest form sends the service an idea: its category, the message and, only if you add one, an email address to reply to, with the time it arrived.
When you open the form from Tabbi, it also carries the Tabbi version, the macOS version and the edition, so a bug report says where it happened.
A suggestion is not linked to a friend code, an account or an IP address.
Only the maintainer reads it, uses the email only to ask about or reply to that idea, and deletes it when it is no longer needed, at the latest after 365 days (backup copies can remain up to 30 days longer).

## Crash reports

Tabbi sends a crash report only when you agree to it after a crash, or after you chose to always send them.
That choice can be changed at any time in Settings > About.
A report holds the Tabbi version, the macOS version, the edition, the type of crash, and the names and stack frames of the app's threads, with the time it arrived.
The app leaves out what you typed, names, tasks, tokens and file paths in your home folder.
The service cannot check all of that itself; it refuses a report whose stack frames still contain a home folder path (`/Users/` or `/home/`).
A report is not linked to a friend code, an account or an IP address.
Only the maintainer reads it, to fix the crash, and deletes it when it is no longer needed, at the latest after 90 days (backup copies can remain up to 30 days longer).

## Who can see it

- **Friend requests**: adding someone by their friend code asks them to be friends, and they see only your profile (name, pet and badges) until they accept.
  Declining is never announced: your request just stays "sent" on your side until it expires.
  Apps from before friend requests (up to 1.0.0) cannot show a request, so a request to someone who only uses such an app makes you friends at once, as adding did before.
- **Friends** (friendship is mutual and needs your friend code) see your profile (with a Founding badge if you are a Founding Member), your presence (shown as `offline` once heartbeats stop), whether you are in a party with its code and size, and your weekly study minutes on the leaderboard.
- **Party members** see the profile and presence of everyone in the same party, including members who are not their friends.
  Anyone who has a party's code can join it while it has room, so share party codes only with people you want to study with.
- There is no directory of people: nobody can find you without your friend code or a shared party code.
  Public Study Crews can be searched by their name, and a crew page never shows anyone's friend code.
- **Study Crews**: anyone in Party can open a public crew, and any crew (public or private) that is in the week's top 3 or was last week's, and sees its name, description, crest, trophies, its minutes this week, and each member's display name, minutes this week and pet (look and name) unless that member hid their pet.
  The board and the Hall of Fame also show, on their top crews, the pets of each crew's three most active members that week, again leaving out hidden pets.
  Only members see a crew's invite code; anyone with the code can join while the crew has room, so share it only with people you want to study with.
  Joining a public crew without its code sends its owner a request; only the owner sees it, with your display name, pet and badges, and you are never told whether it was declined.
  The weekly board shows every crew's name, crest and minutes, private crews included, and the Hall of Fame shows every crew with a medal (name, crest, medals and when it reached them), private crews included.
- **Blocking** someone ends your friendship and hides the two of you from each other in friend lists, parties, the leaderboard and crew pages; a crew owner blocking a member removes them from the crew, and a member blocking the owner leaves it.
  They cannot add you again or join a party you host, and they are not told that you blocked them.
  Only you see your blocked list, and you can unblock someone at any time.
- **Reports** are read only by the maintainer who runs the service, to decide whether to rename or ban someone.
  The person you report is not told who reported them, or that they were reported.
- **Banned** users keep their data but disappear from everyone else's friend lists, parties, leaderboards and crew pages, leave their crew (losing the minutes they gave it that week), and cannot change their name or join parties or crews.

You always see your own complete profile and presence.
Your sync document and Apple account link are never shown to anyone, friends included.

## How to delete

Leaving a party (`POST /v1/party/leave`) removes your membership; a party is deleted when its last member leaves, or within an hour once it has had 12 hours without activity.
Leaving a crew (`POST /v1/crews/leave`) removes your membership at once; the record of which crew you were in goes 14 days later, and the minutes you gave the crew stay in its weekly total (a number with no name attached) until that week's data goes after 5 weeks.
A crew is deleted when its last member leaves; its places in past weekly top 3 lists stay with the name it had then.
Cancelling a join request (`POST /v1/crews/requests/cancel`) deletes it at once, and an unanswered one is deleted after 7 days.
Removing a friend deletes the friendship in both directions, and cancelling a request deletes it.
Unblocking someone deletes the block.
A report stays until the account of the reporter or of the reported user is deleted.
Deleting your account calls `DELETE /v1/me`, which erases your profile, presence, daily study minutes, friend list, friend requests sent and received, sync document, Apple account link, blocks (yours, and others' blocks of you), reports by you or about you, any ban or replaced name, your limited edition items and your Founding Member record, your Study Crew membership and join request, the crews history and focus sessions about you, your credited minutes, crew reports by you or about you and any anti-cheat flags, removes you from your friends' lists, and takes you out of your party and your crew (a crew you owned passes to its longest-standing member).
Your minutes stay counted in your former crew's weekly total, which carries no name.
If you signed in with Apple, it then revokes the app's Sign in with Apple grant with Apple.
A pending web sign-in that was never picked up can still hold your Apple user id until the hourly cleanup erases it.
Your secret token, and the token of every other Mac you signed in on, stops working at once.
Signing out on one Mac (`POST /v1/auth/signout`) deletes that Mac's token on the server; your account and other Macs stay signed in.
Signing in with Apple on a Mac that already had a friend code of its own moves that code's friends (up to the friend limit, leaving out anyone either side blocked), waiting friend requests, blocks, reports, any ban or replaced name, limited edition items, study minutes and Study Crew data (its crew membership when your account has none, and its sessions and credited minutes) to your account and deletes the old code.
If that Apple ID has no account yet, the existing code simply becomes the account.
Reports between that code and your account are deleted, since they would now be about yourself.

Deleted data leaves the live service at once.
Copies can remain in backups for up to 30 days: Cloudflare keeps a 30-day point-in-time history of the storage, and the operator keeps encrypted exports for at most 30 days, used only to recover from an outage or a mistake.
If the service is ever restored from a backup, the operator deletes again every account that was deleted after that backup, following the restore procedure in `docs/security.md`.

## Aggregate counts

The maintainer can see a few totals the service counts from the data above, so they know how many people use it: how many friend codes and Apple sign-ins exist, how many users sent a heartbeat in the last day, week and month, how many new friend codes were created on each of the last 30 days, how many parties and party members there are, how many Study Crews and crew members there are (and how many crews are public, hidden or have minutes this week, with the open crew reports and flags), how many users are banned, how many suggestions wait, and how many requests and rows the service handles.
These are counts only: they never name or identify anyone, and nothing is stored or sent for them.
Two of them are public, rounded down (for example `1.2k+`, or `under 10`), through `GET /v1/public/stats`, which the project's GitHub page shows as a badge: how many friend codes exist and how many users sent a heartbeat in the last 7 days.
The app sends nothing extra; Tabbi has no tracking, analytics or telemetry of any kind.
The number of installs comes from GitHub's public download count for each release, not from the app.

## No analytics, no third parties

The service uses no analytics, no tracking, no advertising and no third-party services.
It is a single Cloudflare Worker with Durable Object storage, operated by whoever deployed it.
The only other service it talks to is Apple's Sign in with Apple, and only for users who chose to sign in.
The Suggest form and opt-in crash reports reach the same Worker; nothing else in the app or the website talks to it.
