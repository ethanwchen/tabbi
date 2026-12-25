import Foundation

/// What friends and party members see of a user: a name, the pet and two
/// public numbers. Pet fields stay strings on the wire so a newer server
/// catalog never breaks decoding; the app maps them to `PetBreed` itself.
public struct PartyProfile: Codable, Hashable, Sendable {
    public var code: String
    public var name: String
    public var petName: String
    public var species: String
    public var breed: String
    public var colors: [String]
    public var costume: String
    public var accessories: [String]
    public var points: Int
    public var level: Int
    /// Badges the server shows next to the name, as entitlement ids
    /// (`PartyBadge.founding`). Friends lists and party rosters carry them;
    /// other replies, and older servers, leave them out, which reads as none.
    public var badges: [String]
    /// The Radiant effects the pet shows, `<item id>:<bold|subtle>` for each
    /// upgraded item it wears (`PartyPetAppearance.radiant`). Older servers
    /// and apps leave it out, which reads as none: the normal item.
    public var radiant: [String]
    /// The Study Level (`StudyLevel`, from 0), sent by apps from 1.0.6 on
    /// through servers that keep it (protocol 3). Nil from an older app or
    /// server, which shows no level rather than a wrong one. Only ever drawn;
    /// nothing counts on it.
    public var studyLevel: Int?
    /// The nameplate color id (`Nameplate`) beside `studyLevel`; nil, or an
    /// id this app does not know, draws plain.
    public var nameplate: String?

    public init(
        code: String,
        name: String,
        petName: String,
        species: String,
        breed: String,
        colors: [String] = [],
        costume: String = "none",
        accessories: [String] = [],
        points: Int = 0,
        level: Int = 1,
        badges: [String] = [],
        radiant: [String] = [],
        studyLevel: Int? = nil,
        nameplate: String? = nil
    ) {
        self.code = code
        self.name = name
        self.petName = petName
        self.species = species
        self.breed = breed
        self.colors = colors
        self.costume = costume
        self.accessories = accessories
        self.points = points
        self.level = level
        self.badges = badges
        self.radiant = radiant
        self.studyLevel = studyLevel
        self.nameplate = nameplate
    }

    private enum CodingKeys: String, CodingKey {
        case code, name, petName, species, breed, colors, costume, accessories, points, level, badges, studyLevel,
             nameplate, radiant
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        code = try container.decode(String.self, forKey: .code)
        name = try container.decode(String.self, forKey: .name)
        petName = try container.decode(String.self, forKey: .petName)
        species = try container.decode(String.self, forKey: .species)
        breed = try container.decode(String.self, forKey: .breed)
        colors = try container.decode([String].self, forKey: .colors)
        costume = try container.decode(String.self, forKey: .costume)
        accessories = try container.decode([String].self, forKey: .accessories)
        points = try container.decode(Int.self, forKey: .points)
        level = try container.decode(Int.self, forKey: .level)
        badges = try container.decodeIfPresent([String].self, forKey: .badges) ?? []
        radiant = (try? container.decodeIfPresent([String].self, forKey: .radiant)) ?? nil ?? []
        // Read leniently: a value of the wrong type or out of range from a
        // newer or broken server is left out instead of failing the reply.
        studyLevel = (try? container.decodeIfPresent(Int.self, forKey: .studyLevel)).flatMap { $0 }
            .flatMap { (0...StudyLevel.maxShared).contains($0) ? $0 : nil }
        nameplate = (try? container.decodeIfPresent(String.self, forKey: .nameplate)).flatMap { $0 }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(code, forKey: .code)
        try container.encode(name, forKey: .name)
        try container.encode(petName, forKey: .petName)
        try container.encode(species, forKey: .species)
        try container.encode(breed, forKey: .breed)
        try container.encode(colors, forKey: .colors)
        try container.encode(costume, forKey: .costume)
        try container.encode(accessories, forKey: .accessories)
        try container.encode(points, forKey: .points)
        try container.encode(level, forKey: .level)
        try container.encode(badges, forKey: .badges)
        try container.encodeIfPresent(studyLevel, forKey: .studyLevel)
        try container.encodeIfPresent(nameplate, forKey: .nameplate)
        // Left out when empty, so profiles without Radiant items encode as before.
        if !radiant.isEmpty { try container.encode(radiant, forKey: .radiant) }
    }

    /// The Study Level and nameplate to draw for this person, or nil when
    /// their app or the server does not share one (show no level at all).
    public var standing: StudyStanding? {
        guard let studyLevel else { return nil }
        return StudyStanding(level: StudyLevel(studyLevel),
                             nameplate: nameplate.flatMap(Nameplate.init(rawValue:)) ?? .plain)
    }

    /// Whether the user is a Founding Member: signed in during Tabbi's
    /// first 100 days.
    public var isFoundingMember: Bool { badges.contains(PartyBadge.founding) }
}

/// The badge ids the server can send in `PartyProfile.badges`
/// (`backend/shared/entitlements.json`). An id the app does not know yet is
/// ignored.
public enum PartyBadge {
    /// Founding Member: signed in with Apple in Tabbi's first 100 days.
    public static let founding = "founding"
}

/// The profile fields the app may write. Every field is optional: `nil`
/// keeps the server's value, so a partial edit never blanks the rest.
///
/// It deliberately has no room for anything about cards or decks.
public struct PartyProfileUpdate: Encodable, Hashable, Sendable {
    public var name: String?
    public var petName: String?
    public var species: String?
    public var breed: String?
    public var colors: [String]?
    public var costume: String?
    public var accessories: [String]?
    public var points: Int?
    public var level: Int?
    /// The Radiant effects the pet shows (`PartyProfile.radiant`); nil keeps
    /// the server's value. Older servers ignore it.
    public var radiant: [String]?
    /// The Study Level and nameplate color id, protocol 3 (`StudyStanding`).
    /// A server from before refuses them, so `PartyAccount` sends the
    /// profile again without them (`withoutStudyLevel()`).
    public var studyLevel: Int?
    public var nameplate: String?

    public init(
        name: String? = nil,
        petName: String? = nil,
        species: String? = nil,
        breed: String? = nil,
        colors: [String]? = nil,
        costume: String? = nil,
        accessories: [String]? = nil,
        points: Int? = nil,
        level: Int? = nil,
        radiant: [String]? = nil,
        studyLevel: Int? = nil,
        nameplate: String? = nil
    ) {
        self.radiant = radiant
        self.name = name
        self.petName = petName
        self.species = species
        self.breed = breed
        self.colors = colors
        self.costume = costume
        self.accessories = accessories
        self.points = points
        self.level = level
        self.studyLevel = studyLevel
        self.nameplate = nameplate
    }

    /// The update with `standing` to share: the level, capped at what the
    /// server keeps, and the nameplate's id.
    public func sharing(_ standing: StudyStanding) -> PartyProfileUpdate {
        var update = self
        update.studyLevel = min(standing.level.value, StudyLevel.maxShared)
        update.nameplate = standing.nameplate.rawValue
        return update
    }

    /// This update as a server from before protocol 3 takes it: without the
    /// Study Level fields, which it refuses as unknown.
    public func withoutStudyLevel() -> PartyProfileUpdate {
        var update = self
        update.studyLevel = nil
        update.nameplate = nil
        return update
    }
}

/// What a user is doing, as reported by heartbeats.
public enum PartyStatus: String, Codable, CaseIterable, Hashable, Sendable {
    case studying
    case onBreak = "break"
    case idle
    case offline
}

/// A user's presence from their last heartbeat. When they are not online
/// the server reports `offline` and clears the method and phase.
public struct PartyPresence: Codable, Hashable, Sendable {
    public var status: PartyStatus
    /// A catalog study method id, only while studying or on a break.
    public var method: String?
    /// When the current phase ends; count down locally from this.
    public var phaseEndsAt: Date?
    public var sessionMinutes: Int
    public var todayMinutes: Int
    public var streakDays: Int
    /// The local day `todayMinutes` belongs to, `YYYY-MM-DD`.
    public var day: String
    public var lastSeen: Date

    public init(
        status: PartyStatus,
        method: String? = nil,
        phaseEndsAt: Date? = nil,
        sessionMinutes: Int = 0,
        todayMinutes: Int = 0,
        streakDays: Int = 0,
        day: String,
        lastSeen: Date
    ) {
        self.status = status
        self.method = method
        self.phaseEndsAt = phaseEndsAt
        self.sessionMinutes = sessionMinutes
        self.todayMinutes = todayMinutes
        self.streakDays = streakDays
        self.day = day
        self.lastSeen = lastSeen
    }
}

/// A heartbeat body. Only status, timer and minute counters: nothing about
/// cards, decks or what is being studied ever leaves the Mac.
public struct PartyHeartbeat: Encodable, Hashable, Sendable {
    public var status: PartyStatus
    public var method: String?
    public var phaseEndsAt: Date?
    public var sessionMinutes: Int?
    public var todayMinutes: Int?
    public var streakDays: Int?
    public var day: String?

    public init(
        status: PartyStatus,
        method: String? = nil,
        phaseEndsAt: Date? = nil,
        sessionMinutes: Int? = nil,
        todayMinutes: Int? = nil,
        streakDays: Int? = nil,
        day: String? = nil
    ) {
        self.status = status
        self.method = method
        self.phaseEndsAt = phaseEndsAt
        self.sessionMinutes = sessionMinutes
        self.todayMinutes = todayMinutes
        self.streakDays = streakDays
        self.day = day
    }

    /// The `offline` heartbeat sent when quitting, sleeping or going invisible.
    public static let offline = PartyHeartbeat(status: .offline)
}

/// The server's reply to a heartbeat.
public struct PartyHeartbeatReply: Hashable, Sendable {
    public var presence: PartyPresence
    /// When to send the next heartbeat; `nil` after `offline` (stop sending).
    public var nextHeartbeat: TimeInterval?
    /// How many friend requests wait for me, so the Party tab can show a
    /// badge while its panel is closed; nil from a server without friend
    /// requests.
    public var incomingRequests: Int?
    /// Study Crews news riding along (protocol 3 and up): requests waiting
    /// for the crew I own, and the crew I am in; nil from older servers.
    public var crews: PartyCrewsPulse?

    public init(presence: PartyPresence, nextHeartbeat: TimeInterval?, incomingRequests: Int? = nil,
                crews: PartyCrewsPulse? = nil) {
        self.presence = presence
        self.nextHeartbeat = nextHeartbeat
        self.incomingRequests = incomingRequests
        self.crews = crews
    }
}

/// The heartbeat reply's `crews`: how many join requests wait for the crew I
/// own, and which crew I am in, so an approval shows without polling.
public struct PartyCrewsPulse: Codable, Hashable, Sendable {
    public var requests: Int
    public var crew: String?

    public init(requests: Int, crew: String?) {
        self.requests = requests
        self.crew = crew
    }
}

/// The party a friend is in, as seen from the friends list.
public struct PartyRef: Codable, Hashable, Sendable {
    public var code: String
    public var size: Int

    public init(code: String, size: Int) {
        self.code = code
        self.size = size
    }
}

/// One friend in `GET /v1/friends`.
public struct PartyFriend: Codable, Hashable, Sendable, Identifiable {
    public var profile: PartyProfile
    public var since: Date
    public var presence: PartyPresence?
    public var online: Bool
    public var party: PartyRef?

    public var id: String { profile.code }

    /// The contract offers "Join" only for an online friend in a party.
    public var canJoin: Bool { online && party != nil }

    public init(profile: PartyProfile, since: Date, presence: PartyPresence?, online: Bool, party: PartyRef?) {
        self.profile = profile
        self.since = since
        self.presence = presence
        self.online = online
        self.party = party
    }
}

/// A friend request in `GET /v1/friends`: someone who asked me
/// (`incoming`) or whom I asked (`outgoing`), and when. Nothing about a
/// person is shared beyond their profile until the request is accepted.
public struct PartyFriendRequest: Codable, Hashable, Sendable, Identifiable {
    public var profile: PartyProfile
    public var since: Date

    public var id: String { profile.code }

    public init(profile: PartyProfile, since: Date) {
        self.profile = profile
        self.since = since
    }
}

/// `GET /v1/friends`: my friends and the friend requests on either side.
/// A server from before friend requests sends only `friends`, which reads
/// as no requests.
public struct PartyFriendList: Codable, Hashable, Sendable {
    public var friends: [PartyFriend]
    /// Requests waiting for me to accept or decline, newest first.
    public var incoming: [PartyFriendRequest]
    /// Requests I sent that wait for the other person, newest first. One
    /// they declined stays here until it expires, so a decline is never
    /// announced.
    public var outgoing: [PartyFriendRequest]

    public init(friends: [PartyFriend], incoming: [PartyFriendRequest] = [], outgoing: [PartyFriendRequest] = []) {
        self.friends = friends
        self.incoming = incoming
        self.outgoing = outgoing
    }

    private enum CodingKeys: String, CodingKey {
        case friends, incoming, outgoing
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        friends = try container.decode([PartyFriend].self, forKey: .friends)
        incoming = try container.decodeIfPresent([PartyFriendRequest].self, forKey: .incoming) ?? []
        outgoing = try container.decodeIfPresent([PartyFriendRequest].self, forKey: .outgoing) ?? []
    }
}

/// What `POST /v1/friends` (asking someone by code) led to.
public enum PartyFriendAddition: Hashable, Sendable {
    /// We are friends: they had asked me first, or I just accepted.
    case friends(PartyProfile)
    /// We were friends already; nothing changed.
    case alreadyFriends(PartyProfile)
    /// My request waits for them to accept.
    case requested(PartyProfile)

    public var profile: PartyProfile {
        switch self {
        case .friends(let profile), .alreadyFriends(let profile), .requested(let profile): profile
        }
    }
}

/// The host's shared study session.
public struct PartySession: Codable, Hashable, Sendable {
    public var method: String
    public var phaseEndsAt: Date
    public var startedAt: Date

    public init(method: String, phaseEndsAt: Date, startedAt: Date) {
        self.method = method
        self.phaseEndsAt = phaseEndsAt
        self.startedAt = startedAt
    }
}

/// One party member, in join order.
public struct PartyMember: Codable, Hashable, Sendable, Identifiable {
    public var profile: PartyProfile
    public var joinedAt: Date
    public var host: Bool
    public var presence: PartyPresence?
    public var online: Bool

    public var id: String { profile.code }

    public init(profile: PartyProfile, joinedAt: Date, host: Bool, presence: PartyPresence?, online: Bool) {
        self.profile = profile
        self.joinedAt = joinedAt
        self.host = host
        self.presence = presence
        self.online = online
    }
}

/// A study party: up to eight people sharing a code and, optionally, the
/// host's session timer.
public struct Party: Codable, Hashable, Sendable, Identifiable {
    public var code: String
    /// The host's friend code.
    public var host: String
    public var createdAt: Date
    public var lastActive: Date
    public var expiresAt: Date
    public var maxMembers: Int
    public var session: PartySession?
    public var members: [PartyMember]

    public var id: String { code }

    public init(
        code: String,
        host: String,
        createdAt: Date,
        lastActive: Date,
        expiresAt: Date,
        maxMembers: Int,
        session: PartySession?,
        members: [PartyMember]
    ) {
        self.code = code
        self.host = host
        self.createdAt = createdAt
        self.lastActive = lastActive
        self.expiresAt = expiresAt
        self.maxMembers = maxMembers
        self.session = session
        self.members = members
    }

    /// Whether the user with this friend code hosts the party.
    public func isHost(_ code: String) -> Bool { host == code }

    public var isFull: Bool { members.count >= maxMembers }
}

/// One row of the weekly leaderboard. Ties share a rank.
public struct PartyLeaderboardEntry: Codable, Hashable, Sendable {
    public var rank: Int
    public var minutes: Int
    public var me: Bool
    public var profile: PartyProfile

    public init(rank: Int, minutes: Int, me: Bool, profile: PartyProfile) {
        self.rank = rank
        self.minutes = minutes
        self.me = me
        self.profile = profile
    }
}

/// This ISO week's study minutes for me and my friends.
public struct PartyLeaderboard: Codable, Hashable, Sendable {
    /// e.g. `2026-W40`.
    public var week: String
    public var from: String
    public var to: String
    public var entries: [PartyLeaderboardEntry]

    public init(week: String, from: String, to: String, entries: [PartyLeaderboardEntry]) {
        self.week = week
        self.from = from
        self.to = to
        self.entries = entries
    }
}

/// A fresh registration: the secret token (Keychain only) and the public
/// friend code to share.
public struct PartyRegistration: Hashable, Sendable {
    public var token: String
    public var code: String
    public var profile: PartyProfile

    public init(token: String, code: String, profile: PartyProfile) {
        self.token = token
        self.code = code
        self.profile = profile
    }
}

/// Friend and party codes: `A-Z` and `2-9` without the look-alikes
/// `I`, `O`, `0` and `1`. Friend codes have 8 characters, party codes 6.
public enum PartyCode {
    public static let alphabet = Set("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")
    public static let friendCodeLength = 8
    public static let partyCodeLength = 6

    /// Upper-cases and strips spaces and dashes so pasted codes like
    /// `k7qw-2mzd` work; returns `nil` unless the result is a valid code
    /// of `length` characters.
    public static func normalize(_ text: String, length: Int) -> String? {
        let cleaned = text.uppercased().filter { !$0.isWhitespace && $0 != "-" }
        guard cleaned.count == length, cleaned.allSatisfy(alphabet.contains) else { return nil }
        return cleaned
    }

    public static func friendCode(_ text: String) -> String? { normalize(text, length: friendCodeLength) }
    public static func partyCode(_ text: String) -> String? { normalize(text, length: partyCodeLength) }

    /// The code in pasted text, which is often a whole message such as
    /// "Add me on Tabbi: k7qw-2mzd." Tries the text itself, then each word,
    /// then each pair of neighboring words (a code split by a space).
    /// Returns `nil` unless exactly one distinct code of `length` is found,
    /// so a paste never guesses between two candidates.
    public static func find(in text: String, length: Int) -> String? {
        if let code = normalize(text, length: length) { return code }
        let words = text.split { !$0.isLetter && !$0.isNumber && $0 != "-" }.map(String.init)
        let pairs = zip(words, words.dropFirst()).map { $0 + $1 }
        let found = Set((words + pairs).compactMap { normalize($0, length: length) })
        return found.count == 1 ? found.first : nil
    }
}
