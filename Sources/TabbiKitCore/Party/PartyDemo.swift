import Foundation

extension PartyState {
    /// Sample data for `TABBI_DEMO=1` and snapshots: I host a party
    /// with two friends on a shared session, one more friend is in another
    /// party I could join, the rest cover every status, and Noor asked to
    /// be friends. Maya and I are Founding Members, so the badge shows.
    /// Everyone wears a hat the server could not carry before catalog
    /// version 2, so a snapshot shows at once if one goes missing again
    /// (and nobody wears a cape). Most share a Study Level and a nameplate
    /// color; Jonah's app is older and shares none. Built relative to `now`
    /// so countdowns always read sensibly.
    public static func demo(now: Date, calendar: Calendar = .current) -> PartyState {
        let day = PartyPresenceTracker.dayString(now, calendar: calendar)
        func presence(_ status: PartyStatus, minutesLeft: Double? = nil, today: Int = 0, streak: Int = 0) -> PartyPresence {
            PartyPresence(
                status: status,
                method: status == .studying || status == .onBreak ? "pomodoro" : nil,
                phaseEndsAt: minutesLeft.map { now.addingTimeInterval($0 * 60) },
                sessionMinutes: status == .studying ? 25 : 0,
                todayMinutes: today,
                streakDays: streak,
                day: day,
                lastSeen: now.addingTimeInterval(-30)
            )
        }
        let since = now.addingTimeInterval(-14 * 86_400)

        let me = profile(code: "K7QW2MZD", name: "Sam",
                         pet: PetProfile(name: "Mochi", breed: .orangeTabby, accessories: [.scarf, .graduationCap],
                                         radiance: [.accessory(.graduationCap): .bold]),
                         badges: [PartyBadge.founding], standing: StudyStanding(level: StudyLevel(12), nameplate: .ember))
        let maya = profile(code: "M4YA8QRT", name: "Maya",
                           pet: PetProfile(name: "Biscuit", breed: .goldenRetriever, accessories: [.roundGlasses, .cowboyHat]),
                           badges: [PartyBadge.founding], standing: StudyStanding(level: StudyLevel(37), nameplate: .lilac))
        let priya = profile(code: "PR1YA6KD", name: "Priya",
                            pet: PetProfile(name: "Luna", breed: .siamese, outfit: .scrubs, accessories: [.surgicalCap]),
                            standing: StudyStanding(level: StudyLevel(64), nameplate: .aurora))
        let leo = profile(code: "LE0J9WXC", name: "Leo",
                          pet: PetProfile(name: "Waffles", breed: .corgi, outfit: .cozyHoodie, accessories: [.frogHat]),
                          standing: StudyStanding(level: StudyLevel(3)))
        let jonah = profile(code: "J0NAH2PF", name: "Jonah",
                            pet: PetProfile(name: "Pepper", breed: .blackCat, accessories: [.wizardHat],
                                            radiance: [.accessory(.wizardHat): .bold]))
        let noor = profile(code: "N4ZR7HVB", name: "Noor",
                           pet: PetProfile(name: "Pip", breed: .scottishFold, accessories: [.chunkyHeadphones]),
                           standing: StudyStanding(level: StudyLevel(22), nameplate: .honey))

        let session = PartySession(method: "pomodoro", phaseEndsAt: now.addingTimeInterval(18 * 60 + 20), startedAt: now.addingTimeInterval(-6 * 60 - 40))
        let party = Party(
            code: "Q4RT8M",
            host: me.code,
            createdAt: now.addingTimeInterval(-40 * 60),
            lastActive: now,
            expiresAt: now.addingTimeInterval(4 * 3600),
            maxMembers: 8,
            session: session,
            members: [
                PartyMember(profile: me, joinedAt: now.addingTimeInterval(-40 * 60), host: true,
                            presence: presence(.studying, minutesLeft: 18.3, today: 95, streak: 6), online: true),
                PartyMember(profile: maya, joinedAt: now.addingTimeInterval(-35 * 60), host: false,
                            presence: presence(.studying, minutesLeft: 18.3, today: 140, streak: 12), online: true),
                PartyMember(profile: priya, joinedAt: now.addingTimeInterval(-12 * 60), host: false,
                            presence: presence(.onBreak, minutesLeft: 3.5, today: 60, streak: 3), online: true),
            ]
        )
        let friends = [
            PartyFriend(profile: maya, since: since, presence: presence(.studying, minutesLeft: 18.3, today: 140, streak: 12),
                        online: true, party: PartyRef(code: party.code, size: 3)),
            PartyFriend(profile: priya, since: since, presence: presence(.onBreak, minutesLeft: 3.5, today: 60, streak: 3),
                        online: true, party: PartyRef(code: party.code, size: 3)),
            PartyFriend(profile: leo, since: since, presence: presence(.studying, minutesLeft: 41, today: 30, streak: 2),
                        online: true, party: PartyRef(code: "ZX7M2P", size: 2)),
            PartyFriend(profile: jonah, since: since, presence: nil, online: false, party: nil),
        ]
        let asked = [PartyFriendRequest(profile: noor, since: now.addingTimeInterval(-2 * 3600))]
        return PartyState(profile: me, friends: friends, party: party, incoming: asked)
    }

    /// Someone who isn't a friend yet, for the demo's invite links: the
    /// person a demo friend link adds.
    static var demoInvitee: PartyProfile {
        profile(code: "AVA7K3RN", name: "Ava", pet: PetProfile(name: "Clover", breed: .beagle, accessories: [.flowerCrown]))
    }

    /// A profile as the server would return it for `pet`.
    private static func profile(code: String, name: String, pet: PetProfile, badges: [String] = [],
                                standing: StudyStanding? = nil) -> PartyProfile {
        let update = PartyPetAppearance.update(for: pet)
        return PartyProfile(
            code: code,
            name: name,
            petName: update.petName ?? pet.name,
            species: update.species ?? "cat",
            breed: update.breed ?? "tabby",
            colors: update.colors ?? [],
            costume: update.costume ?? "none",
            accessories: update.accessories ?? [],
            points: 0,
            level: 1,
            badges: badges,
            radiant: update.radiant ?? [],
            studyLevel: standing?.level.value,
            nameplate: standing?.nameplate.rawValue
        )
    }
}

/// The Party tab's screens, so demo snapshots can show each one
/// (`TABBI_PARTY_PREVIEW=<raw value>`).
public enum PartyDemoScenario: String, CaseIterable, Sendable {
    /// I host a party with a shared session running (the default demo).
    case hosting
    /// A friend hosts and hasn't started a session: I wait.
    case guest
    /// A friend hosts and their shared session is running: I'm in it.
    case member
    /// A friend's shared session just ran to its end with me in it: the
    /// team celebrates (`PartyTeamCelebration.demo`).
    case celebrating
    /// A full party of eight with no session, so I can start one.
    case crowded
    /// Not in a party; friends are around and one party is joinable.
    case lobby
    /// Just registered: no friends and no party yet.
    case noFriends
    /// No friends yet, but Noor asked to be friends and my request to Kai
    /// waits: both kinds of request row.
    case requests
    /// The default demo with the report card open about a friend.
    case reporting
    /// The default demo after the server refused my name (say, one a
    /// maintainer replaced), so Settings and onboarding ask for another.
    case refusedName
    /// Waiting for the server's first answer.
    case connecting
    /// The server never answered.
    case unreachable
    /// The server setting can't be used.
    case invalidServer
    /// The maintainer banned this account.
    case banned
    /// Party asks the age check before it joins (`PartyAgeCheck`).
    case ageCheck
    /// The age check said under 13.
    case tooYoung
}

extension PartyState {
    /// `demo(now:)` reshaped into `scenario`.
    public static func demo(_ scenario: PartyDemoScenario, now: Date, calendar: Calendar = .current) -> PartyState {
        let base = demo(now: now, calendar: calendar)
        guard let me = base.profile, var party = base.party else { return base }
        switch scenario {
        case .hosting, .reporting, .refusedName:
            return base
        case .guest, .member, .celebrating:
            let host = party.members[1].profile.code
            party.host = host
            if scenario != .member { party.session = nil }
            party.members = party.members.map { member in
                var member = member
                member.host = member.profile.code == host
                return member
            }
            return PartyState(profile: me, friends: base.friends, party: party, incoming: base.incomingRequests)
        case .crowded:
            party.session = nil
            let names: [(String, String, PetBreed, PetAccessory)] = [
                ("Ana", "Pretzel", .corgi, .partyHat), ("Ben", "Olive", .tuxedo, .tinyCrown),
                ("Chloe", "Noodle", .beagle, .flowerCrown), ("Dev", "Tofu", .frenchBulldog, .chefHat),
                ("Eli", "Smudge", .grayTabby, .pirateHat),
            ]
            party.members += names.enumerated().map { index, entry in
                let code = "CRWD\(index + 2)ABZ"
                let profile = profile(code: code, name: entry.0, pet: PetProfile(name: entry.1, breed: entry.2, accessories: [entry.3]))
                var member = party.members[1]
                member.profile = profile
                member.host = false
                member.presence?.status = index.isMultiple(of: 2) ? .idle : .studying
                member.presence?.phaseEndsAt = index.isMultiple(of: 2) ? nil : now.addingTimeInterval(Double(10 + index) * 60)
                return member
            }
            return PartyState(profile: me, friends: base.friends, party: party, incoming: base.incomingRequests)
        case .lobby:
            return PartyState(profile: me, friends: base.friends, party: nil, incoming: base.incomingRequests)
        case .requests:
            let kai = profile(code: "K4AZ9TMW", name: "Kai", pet: PetProfile(name: "Tango", breed: .dachshund, accessories: [.backwardsCap]))
            return PartyState(profile: me, friends: [], party: nil, incoming: base.incomingRequests,
                              outgoing: [PartyFriendRequest(profile: kai, since: now.addingTimeInterval(-26 * 3600))])
        case .noFriends:
            return PartyState(profile: me, friends: [], party: nil)
        case .connecting:
            return PartyState(settings: oldEnough, at: now)
        case .unreachable:
            var state = PartyState(settings: oldEnough, at: now)
            state.didFailToConnect(.unreachable)
            return state
        case .invalidServer:
            return PartyState(settings: PartySettings(serverText: "http://tabbi.example.com"))
        case .banned:
            var state = PartyState(settings: oldEnough, at: now)
            state.didFailToConnect(.banned)
            return state
        case .ageCheck, .tooYoung:
            return PartyState(settings: PartySettings(ageEligibleFrom: demoAgeEligibleFrom(scenario, now: now)), at: now)
        }
    }

    private static let oldEnough = PartySettings(ageEligibleFrom: .distantPast)

    /// The age check's saved answer behind a demo screen: unanswered for
    /// `.ageCheck`, about a year and a half away for `.tooYoung`, and long
    /// past for every other screen.
    public static func demoAgeEligibleFrom(_ scenario: PartyDemoScenario, now: Date) -> Date? {
        switch scenario {
        case .ageCheck: nil
        case .tooYoung: now.addingTimeInterval(540 * 86_400)
        default: .distantPast
        }
    }
}

extension PartyProfile {
    /// Someone who isn't a friend in `PartyState.demo` yet, so the demo can
    /// show an invite link adding them.
    public static var demoInvitee: PartyProfile { PartyState.demoInvitee }
}

extension PartyTeamCelebration {
    /// The celebration the `celebrating` demo scenario shows: a 25-minute
    /// session with two friends, just finished.
    public static func demo(now: Date) -> PartyTeamCelebration {
        let completion = PartySessionCompletion(method: "pomodoro", joinedAt: now.addingTimeInterval(-25 * 60),
                                                endedAt: now, friendCount: 2, hostName: "Maya")
        return PartyTeamCelebration(completion: completion,
                                    points: PetPointsRules.sharedPoints(forMinutes: 25, friends: 2),
                                    petName: "Mochi", date: now)
    }
}

extension PartyBlockedUser {
    /// The Blocked list for `TABBI_DEMO=1` and snapshots: one person,
    /// blocked a few days ago, so the list and its Unblock button show.
    public static func demo(now: Date) -> [PartyBlockedUser] {
        [PartyBlockedUser(code: "R7LEY5TV", name: "Riley", petName: "Noodle", since: now.addingTimeInterval(-3 * 86_400))]
    }
}
