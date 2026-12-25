import AppKit
import Combine
import Foundation
import SwiftUI
import TabbiKitCore
import TabbiKit

/// The study pet's look and points, persisted as one `PetSave`, plus the
/// animated preview the Closet tab shows. It is the only reader and writer
/// of the pet's save: modules share it as `context.studyPet` and follow
/// `profiles`, so the Closet, the coach, Study's corner pet and Party all
/// show the same pet.
///
/// With `TABBI_DEMO=1` it starts from `PetCloset.demo` and never writes,
/// so demos and snapshots can't touch a real save.
@MainActor
final class ClosetStore: ObservableObject {
    @Published private(set) var closet: PetCloset {
        // Points and unlocks change the closed notch's near-unlock hint.
        didSet {
            let unlock = UnlockProgress(closet: closet)
            if presence.nextUnlock != unlock { presence.nextUnlock = unlock }
        }
    }
    /// An item the pointer rests on, shown on the big preview ("try it on")
    /// without changing the save.
    @Published private(set) var tryingOn: PetItem?
    /// The closet a snapshot run started with, while `showForSnapshot`
    /// shows another.
    private var snapshotBase: PetCloset?
    /// The Goals section a snapshot run started with, while
    /// `showForSnapshot` shows a tier as new.
    private var snapshotProgression: PetProgression?
    /// The Closet tab's open section, kept while the notch closes.
    @Published var section: ClosetSection = .activity
    /// The item whose Radiant sheet is open in the wardrobe (to upgrade it,
    /// or to set its effect), or nil.
    @Published private(set) var radiantSheet: PetItem?
    /// The intensity the Radiant sheet previews on the big pet.
    @Published private(set) var radiantPreview: PetRadiantIntensity = .bold
    /// The large preview in the Closet tab.
    let preview: PetPlayer
    /// A snapshot run draws the study chart already filled in, since a
    /// still image can't play its entrance.
    let isSnapshot: Bool
    /// The saved pet plus when a study session last ran, which the closed
    /// notch uses to show the pet awake or asleep.
    @Published private(set) var presence: PetPresence

    /// When the user last changed the pet's look on this Mac, so Sign in
    /// with Apple sync can tell the newest look across Macs. Nil until an
    /// edit since launch.
    private(set) var lookChangedAt: Date?

    /// Progress toward the limited edition milestones, from the whole
    /// activity log (`follow(activity:history:)`).
    @Published private(set) var milestones: PetMilestoneProgress {
        didSet { bondMayHaveGrown() }
    }

    /// Focus logged during each seasonal event run, which earns that
    /// event's limited items (`follow(activity:history:)`).
    @Published private(set) var seasons = SeasonalEventTally()

    /// The Goals section: badge tiers, monthly quests and the mastery
    /// outfits they unlock, from the whole activity log
    /// (`follow(activity:history:)`) and `Pet/progression.json`.
    @Published private(set) var progression: PetProgression

    /// The moment the Closet reads seasonal events at: now, or in a demo a
    /// pinned moment inside the featured event (`SeasonalEventDemo`), so a
    /// demo always shows an event going on.
    var seasonNow: Date { pinnedSeasonMoment ?? .now }
    private let pinnedSeasonMoment: Date?

    /// Points earned from study sessions, as they are credited, so the
    /// coach can send the pet out to celebrate.
    let awards = PassthroughSubject<PetStudyAward, Never>()

    /// The pet's adventure journal ("Mochi explored the bookshelf"), a line
    /// for each focus block it went off exploring in (`PetAdventure`).
    @Published private(set) var journal: PetJournal

    /// Gift integration point: one value each time the pet comes back from
    /// an adventure as a focus block ends, with the journal line it brought
    /// back. `SurpriseGiftKeeper` follows it, so a surprise gift rolled for
    /// that session is the thing the pet carries home
    /// (`recordGift(_:broughtBackFrom:)`).
    let adventureReturns = PassthroughSubject<PetJournal.Entry, Never>()

    /// Whether Reduce Motion is on, which keeps the pet home (and so out of
    /// the journal). Read when a block ends; tests replace it.
    var reduceMotion: () -> Bool = { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    private var focusSubscription: AnyCancellable?
    private var activitySubscription: AnyCancellable?
    private var kitSubscription: AnyCancellable?
    private var notchSubscription: AnyCancellable?
    private var lastFocus: ProvidedFocus?
    private let saveURL: URL?
    private let journalURL: URL?
    private let progressionURL: URL?
    /// Set when `progression.json` could not be read, so it is never
    /// overwritten.
    private let progressionIsUnreadable: Bool
    /// Set when the journal on disk could not be read, so it is never
    /// overwritten.
    private let journalIsUnreadable: Bool
    /// Plays a sparkle milestone over the panel when an item is bought or
    /// study points make a new one affordable (a level up).
    private let celebrations: CelebrationCenter?
    /// Set when the save on disk could not be read: the closet then runs on
    /// a fresh pet but never overwrites the file, so nothing is lost.
    private let saveIsUnreadable: Bool

    /// False until the pet is saved (a rename, a new outfit, the first
    /// points). Until then the pet is the kit's starter and follows kit
    /// switches, so the kit picked on first run decides the first pet.
    private var hasSave: Bool

    /// - Parameters:
    ///   - starter: the pet to start someone with no saved pet on, usually
    ///     the kit's (`PetProfile.starter(kit:)`).
    ///   - celebrations: plays a sparkle milestone on a purchase or a level up;
    ///     nil in tests.
    init(storage: EditionStorage, runMode: RunMode, starter: PetProfile = .starter(.cat),
         celebrations: CelebrationCenter? = nil) {
        let isDemo = runMode.isDemo
        isSnapshot = runMode.isSnapshot
        // A snapshot run neither reads nor writes the save on this Mac, so
        // it shows a fresh install's starter pet wherever it runs.
        let url = isDemo || runMode.isSnapshot ? nil : ClosetStore.saveURL(in: storage)
        var unreadable = false
        var saved = true
        var closet = PetCloset.demo
        if !isDemo {
            do {
                let save = try url.flatMap { try PetSave.load(from: $0) }
                saved = save != nil
                closet = PetCloset(save: save ?? PetSave(profile: starter))
            } catch {
                unreadable = true
                closet = PetCloset(save: PetSave(profile: starter))
            }
        }
        let progressionURL = url.map { _ in ClosetStore.progressionURL(in: storage) }
        var progressionUnreadable = false
        var progression = isDemo ? PetProgression.demo(today: .now) : PetProgression()
        if let progressionURL {
            do {
                if let saved = try ProgressionSave.load(from: progressionURL) { progression = PetProgression(save: saved) }
            } catch {
                progressionUnreadable = true
            }
        }
        if isDemo { closet.unlockMastery(progression) }
        self.closet = closet
        saveURL = url
        self.progression = progression
        self.progressionURL = progressionURL
        progressionIsUnreadable = progressionUnreadable
        let journalURL = url.map { _ in ClosetStore.journalURL(in: storage) }
        var journalUnreadable = false
        var journal = isDemo ? PetJournal.demo(now: .now) : PetJournal(seed: .random(in: .min ... .max))
        if let journalURL {
            do {
                if let saved = try PetJournal.load(from: journalURL) { journal = saved }
            } catch {
                journalUnreadable = true
            }
        }
        self.journal = journal
        self.journalURL = journalURL
        journalIsUnreadable = journalUnreadable
        self.celebrations = celebrations
        saveIsUnreadable = unreadable
        hasSave = saved
        let progress = isDemo ? PetMilestoneProgress.demo(today: .now) : PetMilestoneProgress()
        milestones = progress
        let demoSeason = isDemo ? SeasonalEventDemo(today: .now) : nil
        pinnedSeasonMoment = demoSeason?.moment
        if let demoSeason { seasons = demoSeason.tally }
        var grown = closet.profile
        grown.bondLook = PetBond(progress: progress).look
        preview = PetPlayer(profile: grown)
        // A snapshot renders the same pet whatever the hour, so only real
        // and demo runs doze at night.
        presence = PetPresence(profile: grown, lastActive: .now, nextUnlock: UnlockProgress(closet: closet),
                               night: runMode.isSnapshot ? nil : .standard)
    }

    /// Follows the notch opening and closing (one value each time), which
    /// wakes a pet dozing late at night (`PetPresence.wake(at:)`). Closing
    /// counts too: the dozing pet only shows on the closed notch, so a wake
    /// spell that started when the notch opened could run out unseen.
    func follow(notchToggled: AnyPublisher<Void, Never>) {
        notchSubscription = notchToggled
            .sink { [weak self] in
                MainActor.assumeIsolated { self?.presence.wake(at: .now) }
            }
    }

    /// Follows the shared focus timer, so the notch pet stays awake through
    /// sessions and dozes off a while after the last one, and finished
    /// sessions earn points (`PetCloset.credit`).
    func follow(focus: AnyPublisher<ProvidedFocus?, Never>) {
        focusSubscription = focus
            .removeDuplicates()
            .sink { [weak self] timer in
                MainActor.assumeIsolated { self?.focusChanged(timer) }
            }
    }

    /// Follows new activity records, so focus time cut short (Stop, Skip,
    /// or the Mac sleeping or Tabbi quitting mid-session) earns points
    /// (`PetCloset.credit(_:)`), once per record, and study milestones and
    /// focus during seasonal events unlock their limited edition items.
    /// `history` is the log so far, which counts toward both without paying
    /// points again; a goal it already reached unlocks quietly.
    func follow(activity: AnyPublisher<ActivityRecord, Never>, history: [ActivityRecord] = []) {
        var progression = progression
        for record in history {
            milestones.add(record)
            seasons.add(record)
            progression.add(record)
        }
        // Goals and Study Levels the log had already reached count quietly:
        // they are saved, the Goals pill shows its dot, and nothing
        // celebrates, so a long-time user lands at their real level calmly.
        let saved = self.progression.save
        progression.refresh(at: .now, freezePurchases: closet.save.ledger.streakFreezes)
        self.progression = progression
        if progression.save != saved { persistProgression() }
        if !unlockLimited().isEmpty { persist() }
        activitySubscription = activity
            .sink { [weak self] record in
                MainActor.assumeIsolated { self?.recorded(record) }
            }
    }

    private func recorded(_ record: ActivityRecord) {
        milestones.add(record)
        seasons.add(record)
        var progression = progression
        progression.add(record)
        let saved = self.progression.save
        let goals = progression.refresh(at: .now, freezePurchases: closet.save.ledger.streakFreezes)
        self.progression = progression
        // Every new best is kept, not only new tiers, so deleting day files
        // never takes back focus minutes or the Study Level they reached.
        if progression.save != saved { persistProgression() }
        // Study points come from the study alone (`PetPointsRules`); a
        // level gained adds nothing to the ledger.
        let award = closet.credit(record)
        let unlocked = unlockLimited()
        guard award != nil || !unlocked.isEmpty || !goals.isEmpty else { return }
        if award != nil || !unlocked.isEmpty { persist() }
        if let award { celebrate(award) }
        if !unlocked.isEmpty || !goals.badges.isEmpty || !goals.months.isEmpty || goals.unlocksSomething {
            celebrateLimited()
        } else if !goals.levels.isEmpty {
            // A plain level up: the pet celebrates, the panel stays calm.
            preview.send(.celebrate)
        }
    }

    /// Grants the limited items the milestones, seasonal events and badge
    /// tiers have earned and returns the new ones.
    private func unlockLimited() -> [PetItem] {
        closet.unlockMilestones(milestones) + closet.unlockSeasonal(seasons) + closet.unlockMastery(progression)
    }

    /// Badge tiers reached since the Goals section was last open, for the
    /// dot on its pill.
    var hasUnseenGoals: Bool { !progression.unseen.isEmpty || progression.hasUnseenLevel }

    /// The Study Level and nameplate color, for Party to share with friends.
    var standings: AnyPublisher<StudyStanding, Never> {
        $progression.map(\.standing).removeDuplicates().eraseToAnyPublisher()
    }

    /// Picks the nameplate color the pet's name wears here and in Party.
    func pick(_ nameplate: Nameplate) {
        var progression = progression
        guard progression.pick(nameplate) else { return }
        withMotion(Theme.Motion.snappy) { self.progression = progression }
        persistProgression()
    }

    /// The Goals section is showing: every tier reached so far is seen.
    func markGoalsSeen() {
        guard progression.markSeen() else { return }
        persistProgression()
    }

    private func persistProgression() {
        guard let progressionURL, !progressionIsUnreadable else { return }
        try? progression.save.write(to: progressionURL)
    }

    /// A limited edition item just became the user's: the pet celebrates
    /// and the panel sparkles, like a purchase.
    private func celebrateLimited() {
        preview.send(.celebrate)
        celebrateUnlock(hasOwnSound: false)
    }

    /// Takes the limited edition items the Tabbi server granted (event items
    /// such as the launch week cap, by item id) and celebrates new ones.
    /// Returns the items that are new.
    @discardableResult
    func applyGrants(_ ids: some Sequence<String>) -> [PetItem] {
        let granted = closet.applyGrants(ids)
        guard !granted.isEmpty else { return [] }
        persist()
        celebrateLimited()
        return granted
    }

    private func focusChanged(_ timer: ProvidedFocus?) {
        let now = Date()
        presence.observe(timer, at: now)
        let old = lastFocus
        lastFocus = timer
        if let adventure = PetAdventure.finished(from: old, to: timer, at: now, reduceMotion: reduceMotion()) {
            adventureEnded(adventure)
        }
        let before = closet.save
        let award = closet.credit(from: old, to: timer, at: now)
        // A starter pet that only saw an idle clock stays unsaved, so it
        // keeps following kit switches (the first-run kit pick comes after
        // the first timer the pet sees). Once a clock runs, the pet and its
        // baseline are saved, so a session that ends while Tabbi is closed
        // is still paid on the next launch.
        if hasSave ? closet.save != before : award != nil || timer?.isActive == true { persist() }
        guard let award else { return }
        celebrate(award)
    }

    /// The pet is back from its adventure: a line goes into the journal and
    /// out to `adventureReturns`.
    private func adventureEnded(_ adventure: PetAdventure) {
        let entry = journal.record(at: adventure.endsAt)
        if let journalURL, !journalIsUnreadable { try? journal.write(to: journalURL) }
        adventureReturns.send(entry)
    }

    /// The newest journal line with the pet's name ("Mochi explored the
    /// bookshelf"), or nil before its first adventure.
    var latestAdventure: String? {
        journal.latest?.text(petName: profile.name)
    }

    /// The newest journal line with the gift it brought home, if any, for
    /// tooltips ("Mochi explored the bookshelf and brought back 15 bonus
    /// points").
    var latestAdventureDetail: String? {
        journal.latest?.detail(petName: profile.name)
    }

    /// Writes a surprise gift onto the journal line of the adventure it was
    /// carried home from, and returns that line. Nil when the line is gone
    /// or already has a gift.
    @discardableResult
    func recordGift(_ gift: SurpriseGift, broughtBackFrom entry: PetJournal.Entry) -> PetJournal.Entry? {
        guard let updated = journal.attach(gift, to: entry) else { return nil }
        if let journalURL, !journalIsUnreadable { try? journal.write(to: journalURL) }
        return updated
    }

    private func celebrate(_ award: PetStudyAward) {
        preview.send(.celebrate)
        if award.isLevelUp { celebrateUnlock(hasOwnSound: award.completedSessions > 0) }
        awards.send(award)
    }

    /// Pays a Party shared session that ran to its end with the user in it
    /// and makes the pet celebrate. Party shows the award in its own
    /// celebration, so the coach is not told. Nil when nothing was earned.
    @discardableResult
    func credit(_ session: PartySessionCompletion) -> PetStudyAward? {
        guard let award = closet.credit(session) else { return nil }
        persist()
        preview.send(.celebrate)
        return award
    }

    /// Credits a surprise gift's bonus points (`SurpriseGiftKeeper`).
    func receiveGift(points: Int) {
        closet.receiveGift(points: points)
        persist()
    }

    /// `~/Library/Application Support/<edition>/Pet/pet.json`.
    static func saveURL(in storage: EditionStorage) -> URL {
        storage.file("pet.json", in: "Pet")
    }

    /// `~/Library/Application Support/<edition>/Pet/journal.json`, beside
    /// the save but its own file, so it never syncs.
    static func journalURL(in storage: EditionStorage) -> URL {
        storage.file("journal.json", in: "Pet")
    }

    /// `~/Library/Application Support/<edition>/Pet/progression.json`, the
    /// Goals section's own file, which never syncs.
    static func progressionURL(in storage: EditionStorage) -> URL {
        storage.file("progression.json", in: "Pet")
    }

    /// The pet as shown everywhere: the saved look plus what it has grown
    /// into with the bond (`PetBondLook`), which is never saved.
    var profile: PetProfile { grown(closet.profile) }

    private func grown(_ profile: PetProfile) -> PetProfile {
        var copy = profile
        copy.bondLook = bond.look
        return copy
    }

    /// Puts on a collar or sparkle the bond just unlocked, on the Closet
    /// preview and the closed notch's pet.
    private func bondMayHaveGrown() {
        guard presence.profile.bondLook != bond.look else { return }
        presence.profile = profile
        refreshPreview()
    }

    /// How close the pet and the user have grown (`PetBond`), from the same
    /// focused minutes and study days as the milestones, so it follows new
    /// study without tracking anything of its own.
    var bond: PetBond { PetBond(progress: milestones) }

    /// The pet's look now and on every change, for modules that show it.
    var profiles: AnyPublisher<PetProfile, Never> {
        $closet.combineLatest($milestones)
            .map { closet, milestones in
                var profile = closet.profile
                profile.bondLook = PetBond(progress: milestones).look
                return profile
            }
            .removeDuplicates().eraseToAnyPublisher()
    }

    // MARK: Streak

    /// The study streak today, with its freezes (`StudyStreak`). Computed on
    /// read, so it follows new study, purchases and a new day without a
    /// timer of its own.
    var streak: StudyStreak { closet.streak(milestones, today: .now) }

    /// Buys an extra streak freeze with points and saves it. The button
    /// that calls this is disabled when the purchase can't go through.
    @discardableResult
    func buyStreakFreeze() -> Bool {
        do {
            try closet.buyStreakFreeze(milestones, at: .now)
        } catch {
            return false
        }
        persist()
        preview.send(.celebrate)
        return true
    }

    // MARK: Editing

    /// Wears, takes off, or buys `item`. A purchase makes the pet celebrate
    /// and sparkles over the panel.
    @discardableResult
    func tap(_ item: PetItem) -> PetClosetTapResult {
        let result = edit { $0.tap(item) }
        if result == .boughtAndWore {
            preview.send(.celebrate)
            celebrateUnlock(hasOwnSound: false)
        }
        return result
    }

    // MARK: Radiant

    /// Opens the Radiant sheet for `item` (previewing its Bold effect, or
    /// the effect as set when it is upgraded), or closes it with nil.
    func showRadiant(_ item: PetItem?) {
        radiantSheet = item.flatMap { PetRadiant.isEligible($0) ? $0 : nil }
        if let item = radiantSheet {
            radiantPreview = profile.radiance(of: item).map { $0 == .off ? .bold : $0 } ?? .bold
        }
        refreshPreview()
    }

    /// Previews the other intensity on the big pet while the sheet is open.
    func previewRadiance(_ intensity: PetRadiantIntensity) {
        guard radiantSheet != nil, intensity != .off else { return }
        radiantPreview = intensity
        refreshPreview()
    }

    /// Upgrades `item` to Radiant. The pet celebrates and the panel
    /// sparkles; the item is put on so the effect shows right away.
    @discardableResult
    func upgradeToRadiant(_ item: PetItem) -> Bool {
        let done: Bool = edit { closet in
            do {
                try closet.upgradeToRadiant(item)
            } catch {
                return false
            }
            return true
        }
        guard done else { return false }
        radiantPreview = .bold
        refreshPreview()
        preview.send(.celebrate)
        celebrateUnlock(hasOwnSound: false)
        return true
    }

    /// Sets how strongly an upgraded item shows its effect.
    func setRadiance(_ intensity: PetRadiantIntensity, for item: PetItem) {
        edit { $0.setRadiance(intensity, for: item) }
        if intensity != .off { radiantPreview = intensity }
        refreshPreview()
    }

    /// Pins (or with nil, unpins) a Radiant upgrade as the wardrobe's goal.
    func pinRadiantGoal(_ item: PetItem?) {
        edit { $0.pinRadiantGoal(item) }
    }

    private func celebrateUnlock(hasOwnSound: Bool) {
        celebrations?.celebrate(.milestone, style: .sparkles, accent: ClosetModule.descriptor.accentColor,
                                from: ClosetModule.descriptor.id, hasOwnSound: hasOwnSound)
    }

    func rename(_ name: String) { edit { $0.rename(name) } }
    func setSpecies(_ species: PetSpecies) { edit { $0.setSpecies(species) } }
    func cycleBreed(by offset: Int) { edit { $0.cycleBreed(by: offset) } }
    func setBreed(_ breed: PetBreed) { edit { $0.setBreed(breed) } }
    func tintFur(_ color: PetColor?) { edit { $0.tintFur(color) } }

    /// Starts or ends a hover preview of `item` on the big pet.
    func tryOn(_ item: PetItem?) {
        guard tryingOn != item else { return }
        tryingOn = item
        refreshPreview()
    }

    /// Snapshot runs only: shows the pet as someone who never got the
    /// Founder's Pin, or under another name, so the Closet's longest lines
    /// can be reviewed; the defaults put the starting closet back.
    func showForSnapshot(foundingMember: Bool = true, name: String? = nil, newGoal: Bool = false,
                         studyLevel: Int? = nil, radiant: RadiantSnapshot? = nil) {
        guard isSnapshot else { return }
        showGoalForSnapshot(new: newGoal, studyLevel: studyLevel)
        let base = snapshotBase ?? closet
        snapshotBase = base
        var save = base.save
        if let radiant { save = radiant.save(from: save) }
        if !foundingMember {
            let ledger = save.ledger
            save.ledger = PetPointsLedger(earned: ledger.earned, spent: ledger.spent, purchased: ledger.purchased,
                                          granted: ledger.granted.subtracting([PetLimitedEdition.foundingMember.item]),
                                          streakFreezes: ledger.streakFreezes)
        }
        if let name { save.profile.rename(name) }
        let sheet = radiant?.sheet
        guard save != closet.save || sheet != radiantSheet else { return }
        closet = PetCloset(save: save)
        if sheet != radiantSheet { showRadiant(sheet) } else { refreshPreview() }
    }

    /// The Radiant states the snapshot run shows: an upgrade about to be
    /// bought, a pinned goal part of the way, and an upgraded item's setting.
    enum RadiantSnapshot {
        case upgrade
        case goal
        case setting

        /// The item each shot is about.
        static let upgradeItem = PetItem.accessory(.wizardHat)
        static let goalItem = PetItem.accessory(.blindfoldedSorcerer)

        var sheet: PetItem? {
            switch self {
            case .upgrade: Self.upgradeItem
            case .goal: nil
            case .setting: Self.goalItem
            }
        }

        /// A wardrobe weeks in: the showpieces these shots use owned, and
        /// a balance that covers the Wizard Hat's upgrade (5,750) but is
        /// part of the way to the sorcerer's (9,750).
        func save(from base: PetSave) -> PetSave {
            let owned: [PetItem] = [Self.upgradeItem, Self.goalItem, .outfit(.whiteCoat), .accessory(.tinyCrown)]
            let spent = base.ledger.spent + owned.reduce(0) { $0 + $1.cost }
            var ledger = PetPointsLedger(earned: spent + 6_120, spent: spent, purchased: base.ledger.purchased.union(owned),
                                         granted: base.ledger.granted, streakFreezes: base.ledger.streakFreezes)
            var profile = base.profile
            switch self {
            case .upgrade:
                profile = PetCloset.wearing(Self.upgradeItem, on: profile)
            case .goal:
                ledger = PetPointsLedger(earned: spent + 4_210, spent: spent, purchased: ledger.purchased,
                                         granted: ledger.granted, streakFreezes: ledger.streakFreezes)
                profile = PetCloset.wearing(Self.goalItem, on: profile)
            case .setting:
                // Upgraded weeks ago: its price is spent, the rest is left.
                ledger = PetPointsLedger(earned: spent + 6_120 + PetRadiant.price(of: Self.goalItem), spent: spent,
                                         purchased: ledger.purchased, granted: ledger.granted,
                                         streakFreezes: ledger.streakFreezes)
                try? ledger.upgradeToRadiant(Self.goalItem)
                profile = PetCloset.wearing(.outfit(.whiteCoat), on: PetCloset.wearing(Self.goalItem, on: profile))
            }
            var save = PetSave(profile: profile, ledger: ledger)
            if self == .goal { save.radiantGoal = Self.goalItem }
            save.creditedFocusCount = base.creditedFocusCount
            return save
        }
    }

    /// Snapshot runs only: shows the highest tier reached as just earned
    /// and not seen yet, so the Goals pill's dot and the medallion's mark
    /// can be reviewed; `new: false` puts everything back as seen.
    private func showGoalForSnapshot(new: Bool, studyLevel: Int?) {
        let base = snapshotProgression ?? progression
        snapshotProgression = base
        var save = base.save
        if new, let latest = save.reached.keys.max() { save.seen.remove(latest) }
        if let studyLevel {
            // Part of the way to the next level, wearing the newest color.
            let start = StudyLevel.minutesToReach(studyLevel), end = StudyLevel.minutesToReach(studyLevel + 1)
            save.best[.focusHours] = start + (end - start) * 45 / 100
            save.level = studyLevel
            save.levelSeen = studyLevel
            save.nameplate = Nameplate.unlocked(at: StudyLevel(studyLevel)).last
        }
        guard save != progression.save else { return }
        // A level shot counts its focus from the save alone; the demo log
        // would otherwise lift every shot to the demo's own level.
        var shown = PetProgression(save: save, tally: studyLevel == nil ? base.tally : ProgressTally())
        shown.refresh(at: .now, freezePurchases: closet.save.ledger.streakFreezes)
        progression = shown
    }

    private func edit<Result>(_ change: (inout PetCloset) -> Result) -> Result {
        let before = closet.profile
        let result = change(&closet)
        if closet.profile != before { lookChangedAt = .now }
        if presence.profile != profile { presence.profile = profile }
        refreshPreview()
        persist()
        return result
    }

    private func refreshPreview() {
        var shown = tryingOn.map { PetCloset.wearing($0, on: profile) } ?? profile
        // The Radiant sheet shows the effect it is about, worn, at the
        // intensity picked (an item not upgraded yet shows what it would get).
        if let item = radiantSheet {
            shown = PetCloset.radiantPreview(item, intensity: radiantPreview, on: shown)
        }
        preview.update(profile: shown)
    }

    /// Until the pet is saved, it is the active kit's starter pet.
    func follow(kits: AnyPublisher<SettingsStore.KitApplication, Never>) {
        kitSubscription = kits.sink { [weak self] in self?.useStarter(.starter(kit: $0.kit.defaults)) }
    }

    /// Swaps a pet that was never saved for a new kit's starter.
    func useStarter(_ starter: PetProfile) {
        guard !hasSave, !saveIsUnreadable, closet.profile != starter else { return }
        var save = PetSave(profile: starter)
        save.creditedFocusCount = closet.save.creditedFocusCount
        save.creditedFocusSource = closet.save.creditedFocusSource
        closet = PetCloset(save: save)
        presence.profile = profile
        refreshPreview()
    }

    /// The save on every change, for Sign in with Apple sync.
    var saves: AnyPublisher<PetSave, Never> {
        $closet.map(\.save).removeDuplicates().eraseToAnyPublisher()
    }

    /// Takes on the save a sync merged (the account's look, points and
    /// unlocks) and keeps it, like any edit.
    func adoptSynced(_ save: PetSave) {
        guard save != closet.save else { return }
        closet = PetCloset(save: save)
        if presence.profile != profile { presence.profile = profile }
        refreshPreview()
        persist()
    }

    private func persist() {
        guard let saveURL, !saveIsUnreadable else { return }
        if (try? closet.save.write(to: saveURL)) != nil { hasSave = true }
    }
}
