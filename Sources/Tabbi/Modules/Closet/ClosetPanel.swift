import AppKit
import SwiftUI
import TabbiKitCore
import TabbiKit

/// The Closet tab: the study pet large and animated on the left, and on the
/// right a chart of the days studied, its wardrobe (wear, take off, or unlock items with study points),
/// its limited edition items, its goals (monthly quests, mastery outfits
/// and badges), the study streak with its freezes, its look (species,
/// breed, fur color), or its past weekly recaps.
struct ClosetPanel: View {
    @ObservedObject var store: ClosetStore
    /// The weekly recaps; their section hides while recaps are off.
    @ObservedObject var recaps: RecapStore

    var body: some View {
        HStack(spacing: Theme.Spacing.m) {
            ClosetPetCard(store: store)
                .frame(width: 164)
            Card {
                VStack(alignment: .leading, spacing: Theme.Spacing.s) {
                    // The Compact panel has no room for "pts" beside the pills,
                    // nor for the titles of the sections not open.
                    ViewThatFits(in: .horizontal) {
                        header(showsUnit: true)
                        header(showsUnit: false)
                        header(showsUnit: false, titlesAll: false)
                        header(showsUnit: false, titlesAll: false, isTight: true)
                        // A four-digit balance: the open section is the tinted
                        // symbol, so the points still fit.
                        header(showsUnit: false, titlesAll: false, isTight: true, titlesOpen: false)
                    }
                    switch shownSection {
                    case .activity: ClosetHeatmapSection(store: store)
                    case .wardrobe: ClosetWardrobe(store: store)
                    case .limited: ClosetLimited(store: store)
                    case .goals: ClosetGoals(store: store)
                    case .streak: ClosetStreak(store: store)
                    case .look: ClosetLook(store: store)
                    case .weeks: RecapHistoryList(store: recaps)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
    }

    private var sections: [ClosetSection] {
        ClosetSection.allCases.filter { $0 != .weeks || recaps.isEnabled }
    }

    private var shownSection: ClosetSection {
        sections.contains(store.section) ? store.section : .activity
    }

    private func header(showsUnit: Bool, titlesAll: Bool = true, isTight: Bool = false,
                        titlesOpen: Bool = true) -> some View {
        HStack(spacing: isTight ? Theme.Spacing.xs : Theme.Spacing.s) {
            ClosetSectionPicker(sections: sections, selection: shownSection, titlesAll: titlesAll,
                                titlesOpen: titlesOpen, isTight: isTight,
                                marked: store.hasUnseenGoals ? [.goals] : []) {
                store.section = $0
            }
            Spacer(minLength: 0)
            ClosetPointsChip(balance: store.closet.balance, showsUnit: showsUnit)
        }
    }
}

enum ClosetSection: String, CaseIterable {
    case activity = "Activity"
    case wardrobe = "Wardrobe"
    case limited = "Limited"
    case goals = "Goals"
    case streak = "Streak"
    case look = "Look"
    case weeks = "Weeks"

    var symbol: String {
        switch self {
        case .activity: "square.grid.3x3.fill"
        case .wardrobe: "tshirt.fill"
        case .limited: "sparkles"
        case .goals: "rosette"
        case .streak: "flame.fill"
        case .look: "paintpalette.fill"
        case .weeks: "calendar"
        }
    }

    var title: String {
        switch self {
        case .activity: String(localized: "Activity", bundle: .tabbi)
        case .wardrobe: String(localized: "Wardrobe", bundle: .tabbi)
        case .limited: String(localized: "Limited", bundle: .tabbi)
        case .goals: String(localized: "Goals", bundle: .tabbi)
        case .streak: String(localized: "Streak", bundle: .tabbi)
        case .look: String(localized: "Look", bundle: .tabbi)
        case .weeks: String(localized: "Weeks", bundle: .tabbi)
        }
    }

    var help: String {
        switch self {
        case .activity: String(localized: "Your study day by day, with the time studied on each", bundle: .tabbi)
        case .wardrobe: String(localized: "Outfits and accessories to unlock with study points", bundle: .tabbi)
        case .limited: String(localized: "Limited edition items, earned by studying, never sold", bundle: .tabbi)
        case .goals: String(localized: "Monthly quests, badges and outfits earned from long goals", bundle: .tabbi)
        case .streak: String(localized: "Your study streak and the freezes that protect it", bundle: .tabbi)
        case .look: String(localized: "Species, breed and fur color", bundle: .tabbi)
        case .weeks: String(localized: "Your weekly recaps with your pet", bundle: .tabbi)
        }
    }
}

private var accent: Color { ClosetModule.descriptor.accentColor }

// MARK: - Pet

/// The pet large and animated, its name (click to rename), and its breed or
/// the item being tried on.
private struct ClosetPetCard: View {
    @ObservedObject var store: ClosetStore
    @State private var isRenaming = false
    @State private var draft = ""
    @FocusState private var nameFocused: Bool

    var body: some View {
        // The content is centered, so the slim padding changes nothing on a
        // roomy panel and keeps the 96 pt pet whole on a short one (Compact).
        Card(padding: Theme.Spacing.s) {
            // Where there is room (Large), the pet's latest adventure (or its
            // breed before the first) and the bond both show; otherwise one
            // line: the item tried on, the nudge to name the pet, or the
            // bond. The Look section names the breed too.
            ViewThatFits(in: .vertical) {
                content(showsBreed: true)
                content(showsBreed: false)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func content(showsBreed: Bool) -> some View {
        // Centered by its frame rather than by spacers, which would add the
        // stack's spacing twice more and leave a two-line adventure no room.
        VStack(spacing: Theme.Spacing.xs) {
            PetView(player: store.preview, pixelSize: 3)
                .padding(.bottom, Theme.Spacing.xs)
                .help(store.latestAdventureDetail.map { String(localized: "Latest adventure: \($0)", bundle: .tabbi) } ?? "")
            nameRow
            if let subtitle = subtitle(showsBreed: showsBreed) {
                Group {
                    if subtitle == store.latestAdventure {
                        ClosetAdventureLine(text: subtitle, help: String(
                            localized: "Latest adventure: \(store.latestAdventureDetail ?? subtitle)", bundle: .tabbi))
                    } else {
                        // The item tried on can have a long name in some
                        // languages, so the line scrolls rather than cut it off.
                        MarqueeText(subtitle)
                    }
                }
                .font(Theme.Typography.caption)
                .foregroundStyle(store.tryingOn == nil ? Theme.Palette.tertiaryText : accent)
                .motion(Theme.Motion.snappy, value: subtitle)
            }
            if store.tryingOn == nil && (showsBreed || !isUnnamed) {
                ClosetBondRow(bond: store.bond)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// A pet still called by its breed.
    private var isUnnamed: Bool { store.profile.name == store.profile.breed.displayName }

    private func subtitle(showsBreed: Bool) -> String? {
        if let item = store.tryingOn { return String(localized: "Trying on \(item.displayName)", bundle: .tabbi) }
        // A pet still called by its breed would show the breed twice.
        if isUnnamed {
            return store.profile.species == .cat
                ? String(localized: "Give your cat a name", bundle: .tabbi)
                : String(localized: "Give your dog a name", bundle: .tabbi)
        }
        return showsBreed ? store.latestAdventure ?? store.profile.breed.displayName : nil
    }

    // A pet's name can be 16 letters long, so it scrolls rather than cut off.
    @ViewBuilder private var nameRow: some View {
        if isRenaming {
            TextField(String(localized: "Name", bundle: .tabbi), text: $draft)
                .textFieldStyle(.plain)
                .font(Theme.Typography.title)
                .foregroundStyle(Theme.Palette.primaryText)
                .multilineTextAlignment(.center)
                .focused($nameFocused)
                .onAppear { nameFocused = true }
                .onSubmit(commit)
                .onExitCommand { isRenaming = false }
                .onChange(of: nameFocused) { _, focused in if !focused { commit() } }
                .padding(.horizontal, Theme.Spacing.s)
                .frame(height: 20)
                .background(
                    RoundedRectangle(cornerRadius: Theme.Radius.s, style: .continuous)
                        .fill(Theme.Palette.surfaceHover)
                )
        } else {
            // The Study Level sits beside the name ("Mochi  Lv 12 Ember"):
            // the rank's name goes first, then "Lv", and only a name too
            // long for the card scrolls, so nothing is ever cut off. A pet
            // still called by a long breed name ("British Shorthair") keeps
            // the row to itself until it is named, so a new user reads it whole.
            ViewThatFits(in: .horizontal) {
                ForEach(StudyLevelLabel.Length.allCases, id: \.self) { length in
                    nameLine(length: length, scrolls: false)
                }
                if isUnnamed { nameButton(scrolls: false) }
                nameLine(length: .number, scrolls: true)
            }
        }
    }

    private func nameLine(length: StudyLevelLabel.Length, scrolls: Bool) -> some View {
        HStack(spacing: Theme.Spacing.xxs) {
            nameButton(scrolls: scrolls)
            StudyLevelLabel(store.progression.standing, length: length)
        }
        .motion(Theme.Motion.content, value: store.progression.studyLevel)
    }

    private func nameButton(scrolls: Bool) -> some View {
        ClosetNameButton(name: store.profile.name, nameplate: store.progression.nameplate, scrolls: scrolls) {
            draft = store.profile.name
            isRenaming = true
        }
    }

    private func commit() {
        guard isRenaming else { return }
        store.rename(draft)
        isRenaming = false
    }
}

/// The pet's latest adventure: a sentence on up to two centered lines, or
/// one line that scrolls when even two can't hold it (a long name in a
/// long language).
private struct ClosetAdventureLine: View {
    let text: String
    let help: String

    /// Two lines of caption type, the most the card gives the sentence.
    private static let twoLines = ceil(2 * NSLayoutManager().defaultLineHeight(
        for: .systemFont(ofSize: 10.5, weight: .medium)))

    var body: some View {
        ViewThatFits(in: .vertical) {
            Text(text)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .help(help)
            MarqueeText(text, help: help)
        }
        .frame(maxHeight: Self.twoLines)
    }
}

/// The pet's name in its nameplate color, with a pencil that appears on
/// hover; click to rename. `scrolls` lets a name too long for the card
/// scroll instead of pushing the level out.
private struct ClosetNameButton: View {
    let name: String
    let nameplate: Nameplate
    let scrolls: Bool
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.xs) {
                Group {
                    if scrolls {
                        MarqueeText(name, help: String(localized: "Rename your pet", bundle: .tabbi))
                    } else {
                        Text(name).lineLimit(1).fixedSize()
                    }
                }
                .font(Theme.Typography.title)
                .nameplate(nameplate)
                Image(systemName: "pencil")
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundStyle(hovering ? Theme.Palette.secondaryText : Theme.Palette.tertiaryText)
            }
            .padding(.horizontal, Theme.Spacing.s)
            .frame(height: 20)
            .background(
                RoundedRectangle(cornerRadius: Theme.Radius.s, style: .continuous)
                    .fill(hovering ? Theme.Palette.surfaceHover : .clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(String(localized: "Rename your pet", bundle: .tabbi))
        .onHover { hovering = $0 }
        .motion(Theme.Motion.snappy, value: hovering)
    }
}

/// The bond level and its tier name beside a small ring that fills toward
/// the next level ("Bond 4 · Best friends"). The tooltip says what the next
/// level unlocks. The bond only ever grows, so there is nothing to lose here.
private struct ClosetBondRow: View {
    let bond: PetBond

    var body: some View {
        HStack(spacing: Theme.Spacing.xs) {
            ProgressRing(progress: bond.progressInLevel, tint: accent, lineWidth: 2)
                .frame(width: 10, height: 10)
            // A tier name runs long in some languages, so the line scrolls.
            Marquee("\(String(localized: "Bond \(bond.level)", bundle: .tabbi)) · \(bond.tierName)", help: help) {
                Text("Bond \(bond.level)", bundle: .tabbi).foregroundStyle(Theme.Palette.secondaryText)
                    + Text(verbatim: " · \(bond.tierName)").foregroundStyle(Theme.Palette.tertiaryText)
            }
            .font(Theme.Typography.caption.monospacedDigit())
        }
        .motion(Theme.Motion.content, value: bond.level)
        .help(help)
    }

    private var help: String {
        let (level, top) = (bond.level, PetBond.maxLevel)
        guard let missing = bond.pointsToNextLevel else {
            return String(localized: "Bond \(level) of \(top), as close as it gets. Every focused minute still counts.",
                          bundle: .tabbi)
        }
        let next = level + 1
        let points = String(localized: "\(missing) points", bundle: .tabbi)
        guard let unlock = PetBondLook.unlock(atLevel: next) else {
            return String(localized: "Bond \(level) of \(top): \(points) to Bond \(next). Every focused minute and every study day bring you closer.", bundle: .tabbi)
        }
        return String(localized: "Bond \(level) of \(top): \(points) to Bond \(next), which brings the \(unlock). Every focused minute and every study day bring you closer.", bundle: .tabbi)
    }
}

// MARK: - Header

private struct ClosetSectionPicker: View {
    let sections: [ClosetSection]
    let selection: ClosetSection
    /// Off, only the open section shows its title; the others show their
    /// symbol, with the title in the tooltip.
    var titlesAll = true
    /// Off, the open section shows only its symbol too.
    var titlesOpen = true
    /// Narrower pills, for the Compact panel with every section on.
    var isTight = false
    /// Sections with something new to see, which wear a small dot.
    var marked: Set<ClosetSection> = []
    let select: (ClosetSection) -> Void

    var body: some View {
        HStack(spacing: Theme.Spacing.xxs) {
            ForEach(sections, id: \.self) { section in
                ClosetPill(title: section.title, symbol: section.symbol,
                           showsTitle: titlesAll || (titlesOpen && selection == section),
                           isSelected: selection == section,
                           isTight: isTight,
                           isMarked: marked.contains(section) && selection != section,
                           help: section.help) {
                    withMotion(Theme.Motion.content) { select(section) }
                }
            }
        }
    }
}

/// A capsule toggle: accent-tinted when selected, with a hover state.
private struct ClosetPill: View {
    let title: String
    let symbol: String
    var showsTitle = true
    let isSelected: Bool
    var isTight = false
    /// Shows a small accent dot: something new waits in this section.
    var isMarked = false
    let help: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.xs) {
                Image(systemName: symbol).font(.system(size: 9.5, weight: .bold))
                    .overlay(alignment: .topTrailing) {
                        if isMarked {
                            Circle().fill(accent).frame(width: 5, height: 5).offset(x: 3, y: -2)
                                .allowsHitTesting(false)
                        }
                    }
                if showsTitle { Text(title).lineLimit(1).fixedSize() }
            }
            .font(Theme.Typography.caption)
            .foregroundStyle(isSelected ? accent : hovering ? Theme.Palette.primaryText : Theme.Palette.secondaryText)
            // A symbol alone needs less room, and tight pills less still,
            // which keeps every section and the balance on one line in the
            // Compact panel.
            .padding(.horizontal, horizontalPadding)
            .frame(height: 22)
            .background(Capsule().fill(isSelected ? accent.opacity(0.16) : hovering ? Theme.Palette.surfaceHover : .clear))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help(isMarked ? String(localized: "\(title): \(help). Something new since you last looked.", bundle: .tabbi)
              : showsTitle ? help : "\(title): \(help)")
        .onHover { hovering = $0 }
        .motion(Theme.Motion.snappy, value: hovering)
    }

    private var horizontalPadding: CGFloat {
        switch (showsTitle, isTight) {
        case (true, false): Theme.Spacing.s + Theme.Spacing.xxs
        case (true, true), (false, false): Theme.Spacing.s
        case (false, true): Theme.Spacing.xs + Theme.Spacing.xxs
        }
    }
}

/// The study-points balance.
private struct ClosetPointsChip: View {
    let balance: Int
    var showsUnit = true

    var body: some View {
        HStack(spacing: Theme.Spacing.xs) {
            Image(systemName: "star.fill").font(.system(size: 9, weight: .bold))
                .foregroundStyle(accent)
            // The number is what the chip is for, so it never truncates.
            Text("\(balance)")
                .font(Theme.Typography.caption.monospacedDigit())
                .fixedSize()
                .foregroundStyle(Theme.Palette.primaryText)
                .contentTransition(.numericText())
            if showsUnit {
                Text("pts", bundle: .tabbi)
                    .font(Theme.Typography.caption)
                    .foregroundStyle(Theme.Palette.tertiaryText)
            }
        }
        .padding(.horizontal, Theme.Spacing.s)
        .frame(height: 22)
        .background(Capsule().fill(Theme.Palette.surface))
        .overlay(Capsule().strokeBorder(Theme.Palette.stroke, lineWidth: 0.5))
        .help(String(localized: "Points: 1 for every focused minute, plus a bonus for finishing a session", bundle: .tabbi))
        .motion(Theme.Motion.snappy, value: balance)
    }
}

// MARK: - Wardrobe

private struct ClosetWardrobe: View {
    @ObservedObject var store: ClosetStore
    @State private var hovered: PetItem?
    /// The tile the grid scrolls to when the footer's next unlock is clicked.
    @State private var shown: PetItem?
    @Environment(\.closetSnapshotShowsEnd) private var showsEndForSnapshot

    private let columns = Array(repeating: GridItem(.flexible(), spacing: Theme.Spacing.s - Theme.Spacing.xxs),
                                count: 5)

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.s - Theme.Spacing.xxs) {
            if let item = store.radiantSheet {
                ClosetRadiantSheet(store: store, item: item)
                    .transition(.opacity)
            } else {
                scrollingGrid
                footer
            }
        }
        // A try-on started from the footer ends when the pointer leaves.
        .onHover { inside in
            guard !inside, hovered != nil else { return }
            hovered = nil
            store.tryOn(nil)
        }
        // Closing the notch or switching to Look mid-hover sends no hover
        // exit, so drop the try-on here or it would greet the next visit.
        .onDisappear {
            hovered = nil
            store.tryOn(nil)
            store.showRadiant(nil)
        }
    }

    /// One shelf per theme: a small title, then its items cheapest first.
    private var grid: some View {
        LazyVStack(alignment: .leading, spacing: Theme.Spacing.s) {
            ForEach(PetCloset.shelves, id: \.theme) { shelf in
                VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                    ClosetShelfTitle(theme: shelf.theme)
                    LazyVGrid(columns: columns, spacing: Theme.Spacing.s - Theme.Spacing.xxs) {
                        ForEach(shelf.items, id: \.id) { item in tile(item).id(item.id) }
                    }
                }
            }
        }
    }

    private func tile(_ item: PetItem) -> some View {
        ClosetItemTile(item: item, state: store.closet.state(of: item), isNew: store.closet.isNew(item),
                       radiant: store.closet.radiantState(of: item), model: thumbnailModel(for: item)) {
            withMotion(Theme.Motion.snappy) { _ = store.tap(item) }
        } onHover: { inside in
            if inside { hovered = item } else if hovered == item { hovered = nil }
            store.tryOn(hovered)
        } onRadiant: {
            hovered = nil
            store.tryOn(nil)
            withMotion(Theme.Motion.content) { store.showRadiant(item) }
        }
    }

    /// The wardrobe grows with every new item, so it scrolls, and the rows
    /// fade out at the bottom edge to say so. `ImageRenderer` draws a
    /// `ScrollView` blank, so snapshots show the top rows clipped.
    @ViewBuilder private var scrollingGrid: some View {
        Group {
            if RunMode.current.isSnapshot {
                Color.clear
                    // From the end, the last row keeps the scroll view's
                    // bottom margin, the edge fade's length, so it shows
                    // whole and unfaded, as it does scrolled to the end.
                    .overlay(alignment: showsEndForSnapshot ? .bottom : .top) {
                        grid.padding(.bottom, showsEndForSnapshot ? Theme.Spacing.m : 0)
                    }
                    .clipped()
            } else {
                ScrollViewReader { proxy in
                    ScrollView(.vertical) { grid }
                        .scrollIndicators(.automatic)
                        .scrollBounceBehavior(.basedOnSize)
                        .contentMargins(.bottom, Theme.Spacing.m, for: .scrollContent)
                        .onChange(of: shown) { _, item in
                            guard let item else { return }
                            withMotion(Theme.Motion.content) { proxy.scrollTo(item.id, anchor: .center) }
                            shown = nil
                        }
                }
            }
        }
        .edgeFade(.bottom)
    }

    /// Thumbnails show each item alone on the pet, so the item reads
    /// clearly: a Radiant one with the still of its effect, as set.
    private func thumbnailModel(for item: PetItem) -> PetProfile {
        let model = PetProfile(name: store.profile.name, breed: store.profile.breed,
                               paletteOverrides: store.profile.paletteOverrides, furTint: store.profile.furTint)
        guard case .radiant(let intensity) = store.closet.radiantState(of: item), intensity != .off else { return model }
        return PetCloset.radiantPreview(item, intensity: intensity, on: model)
    }

    /// Names the hovered item, or points to the next unlock.
    private var footer: some View {
        HStack(spacing: Theme.Spacing.xs) {
            if let hovered = store.tryingOn {
                ClosetFooterDetail(name: hovered.displayName, detail: detail(for: hovered))
            } else if let goal = store.closet.radiantGoalProgress {
                // A pinned Radiant goal takes the next unlock's place.
                ClosetRadiantGoalLine(goal: goal) {
                    withMotion(Theme.Motion.content) { store.showRadiant(goal.item) }
                }
            } else if let next = store.closet.nextUnlock, store.closet.save.ledger.earned == 0 {
                // A brand-new pet: explain where points come from.
                Text("Focus to earn points", bundle: .tabbi).foregroundStyle(Theme.Palette.secondaryText)
                showButton(next.item) {
                    ViewThatFits(in: .horizontal) {
                        Text("\(next.item.displayName) unlocks after \(PetEconomy.studyToEarn(next.item.cost))", bundle: .tabbi)
                        Text("\(next.item.displayName) unlocks at \(next.item.cost)", bundle: .tabbi)
                    }
                    .foregroundStyle(Theme.Palette.tertiaryText)
                }
            } else if let next = store.closet.nextUnlock {
                // The Compact panel drops the "Next unlock" label, then the
                // study time, before the item name or its status would clip.
                showButton(next.item) {
                    ViewThatFits(in: .horizontal) {
                        nextUnlock(next, labeled: true, inStudyTime: true)
                        nextUnlock(next, labeled: false, inStudyTime: true)
                        nextUnlock(next, labeled: false, inStudyTime: false)
                    }
                }
            } else {
                MarqueeText(String(localized: "Everything unlocked. Dress up as you like.", bundle: .tabbi))
                    .foregroundStyle(Theme.Palette.tertiaryText)
            }
        }
        .font(Theme.Typography.caption)
        .lineLimit(1)
        .frame(height: 12)
    }

    /// The next unlock can sit on a shelf out of view, so clicking it in
    /// the footer scrolls its tile into view and tries it on the pet.
    private func showButton(_ item: PetItem, @ViewBuilder label: () -> some View) -> some View {
        ClosetFooterLink(label: label(), help: "Show \(item.displayName) and try it on") {
            hovered = item
            store.tryOn(item)
            shown = item
        }
    }

    /// Says what the next item asks of you: the points still missing and,
    /// when there is room, the study that earns them at a typical pace.
    private func nextUnlock(_ next: (item: PetItem, missing: Int), labeled: Bool,
                            inStudyTime: Bool) -> some View {
        HStack(spacing: Theme.Spacing.xs) {
            if labeled { Text("Next unlock", bundle: .tabbi).foregroundStyle(Theme.Palette.tertiaryText) }
            Text(next.item.displayName).foregroundStyle(Theme.Palette.secondaryText)
            Group {
                if next.missing == 0 {
                    Text("ready to unlock", bundle: .tabbi)
                } else if inStudyTime {
                    Text("\(next.missing) pts, \(PetEconomy.studyToEarn(next.missing)) to go", bundle: .tabbi)
                } else {
                    Text("\(next.missing) pts to go", bundle: .tabbi)
                }
            }
            .foregroundStyle(next.missing == 0 ? accent : Theme.Palette.tertiaryText)
            .monospacedDigit()
        }
        .help(next.missing == 0 ? "\(next.item.displayName) is ready to unlock"
              : "\(next.missing) more points: \(PetEconomy.studyToEarn(next.missing)) at a typical study pace")
    }

    private func detail(for item: PetItem) -> String {
        switch (store.closet.state(of: item), store.closet.radiantState(of: item)) {
        case (.wearing, .radiant):
            String(localized: "Radiant. Click to take off, or the star to set its effect", bundle: .tabbi)
        case (.owned, .radiant): String(localized: "Radiant. Click to wear, or the star to set its effect", bundle: .tabbi)
        case (.wearing, .affordable), (.wearing, .locked):
            String(localized: "Click to take off, or the star to make it Radiant", bundle: .tabbi)
        case (.owned, .affordable), (.owned, .locked):
            String(localized: "Click to wear, or the star to make it Radiant", bundle: .tabbi)
        default: plainDetail(for: item)
        }
    }

    private func plainDetail(for item: PetItem) -> String {
        switch store.closet.state(of: item) {
        case .wearing: String(localized: "Click to take off", bundle: .tabbi)
        case .owned: String(localized: "Click to wear", bundle: .tabbi)
        case .affordable: String(localized: "Unlock for \(item.cost) pts", bundle: .tabbi)
        case .locked(let missing):
            String(localized: "\(item.cost) pts, \(PetEconomy.studyToEarn(missing)) to go", bundle: .tabbi)
        case .unearned: item.limitedEdition?.howToEarn ?? String(localized: "Limited edition", bundle: .tabbi)
        }
    }
}

/// The footer line for the item on the pet: its name, then what clicking
/// does or how to earn it. Both can run long, the sentence of how to earn a
/// limited item most of all, so the line scrolls to show the rest.
struct ClosetFooterDetail: View {
    let name: String
    let detail: String

    var body: some View {
        Marquee("\(name) \(detail)") {
            HStack(spacing: Theme.Spacing.xs) {
                Text(name).foregroundStyle(Theme.Palette.secondaryText)
                Text(detail).foregroundStyle(Theme.Palette.tertiaryText)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A footer line that acts as a quiet link: it brightens on hover.
private struct ClosetFooterLink<Label: View>: View {
    let label: Label
    let help: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) { label }
            .buttonStyle(.plain)
            .brightness(hovering ? 0.25 : 0)
            .help(help)
            .onHover { hovering = $0 }
            .motion(Theme.Motion.snappy, value: hovering)
    }
}

/// A shelf's theme name.
private struct ClosetShelfTitle: View {
    let theme: PetItemTheme

    var body: some View {
        Text(theme.displayName)
            .foregroundStyle(Theme.Palette.secondaryText)
            .font(.system(size: 10, weight: .semibold, design: .rounded))
            .frame(height: 12)
            .padding(.leading, Theme.Spacing.xxs)
    }
}

private struct ClosetItemTile: View {
    let item: PetItem
    let state: PetClosetItemState
    /// Fresh in the catalog and not unlocked yet.
    let isNew: Bool
    /// Where the item stands for a Radiant upgrade: the tile's pip.
    let radiant: PetRadiantState
    let model: PetProfile
    let action: () -> Void
    let onHover: (Bool) -> Void
    let onRadiant: () -> Void
    @State private var hovering = false

    private var isLocked: Bool {
        if case .locked = state { true } else { false }
    }

    var body: some View {
        Button(action: action) {
            VStack(spacing: 0) {
                PetSpriteView(profile: PetCloset.wearing(item, on: model))
                    .opacity(state.isOwned ? 1 : isLocked ? 0.35 : 0.6)
                    .saturation(isLocked ? 0.2 : 1)
                label
            }
            .frame(maxWidth: .infinity)
            .frame(height: 50)
            .overlay(alignment: .topTrailing) {
                if isNew { ClosetNewBadge().padding(Theme.Spacing.xxs) }
            }
            .background(
                RoundedRectangle(cornerRadius: Theme.Radius.s, style: .continuous)
                    .fill(state == .wearing ? accent.opacity(0.14)
                          : hovering ? Theme.Palette.surfaceHover : Theme.Palette.surface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: Theme.Radius.s, style: .continuous)
                    .strokeBorder(state == .wearing ? accent.opacity(0.7) : Theme.Palette.stroke,
                                  lineWidth: state == .wearing ? 1 : 0.5)
            )
            .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.s, style: .continuous))
        }
        .buttonStyle(.plain)
        // The pip sits over the tile's button, so it takes its own clicks.
        .overlay(alignment: .topTrailing) {
            ClosetRadiantTileButton(item: item, state: radiant, isTileHovered: hovering, action: onRadiant)
        }
        .contextMenu {
            switch radiant {
            case .radiant: Button(String(localized: "Radiant Effect", bundle: .tabbi), action: onRadiant)
            case .affordable, .locked: Button(String(localized: "Make Radiant", bundle: .tabbi), action: onRadiant)
            case .notEligible, .needsItem: EmptyView()
            }
        }
        .help(help)
        // The tile shows only a sprite and a price, so name the item for VoiceOver.
        .accessibilityLabel(item.displayName)
        .accessibilityValue(accessibilityState)
        .onHover { inside in
            hovering = inside
            onHover(inside)
        }
        .motion(Theme.Motion.snappy, value: hovering)
    }

    @ViewBuilder private var label: some View {
        Group {
            switch state {
            case .wearing:
                Label(String(localized: "On", bundle: .tabbi), systemImage: "checkmark").foregroundStyle(accent)
            case .owned:
                Text("Owned", bundle: .tabbi).foregroundStyle(Theme.Palette.tertiaryText)
            case .affordable:
                Label("\(item.cost)", systemImage: "star.fill").foregroundStyle(accent)
            case .locked:
                Label("\(item.cost)", systemImage: "lock.fill").foregroundStyle(Theme.Palette.tertiaryText)
            case .unearned:
                Label(String(localized: "Limited", bundle: .tabbi), systemImage: "lock.fill").foregroundStyle(Theme.Palette.tertiaryText)
            }
        }
        .font(.system(size: 10, weight: .semibold, design: .rounded).monospacedDigit())
        .labelStyle(ClosetTightLabelStyle())
        .lineLimit(1)
        // A price is a count, so in the Compact panel's narrow tiles it
        // shrinks a little rather than cut off.
        .minimumScaleFactor(0.75)
        .padding(.horizontal, Theme.Spacing.xxs)
        .frame(height: 12)
    }

    private var accessibilityState: String {
        if radiant.isRadiant { return String(localized: "Radiant, \(plainAccessibilityState)", bundle: .tabbi) }
        return plainAccessibilityState
    }

    private var plainAccessibilityState: String {
        switch state {
        case .wearing: String(localized: "Wearing", bundle: .tabbi)
        case .owned: String(localized: "Owned", bundle: .tabbi)
        case .affordable: "\(isNew ? "New, " : "")unlock for \(item.cost) points"
        case .locked(let missing): "\(isNew ? "New, " : "")\(item.cost) points, \(missing) more to go"
        case .unearned: "Limited edition, not earned yet. \(item.limitedEdition?.howToEarn ?? "")"
        }
    }

    private var help: String {
        switch state {
        case .wearing: "\(item.displayName): click to take off"
        case .owned: "\(item.displayName): click to wear"
        case .affordable: "\(isNew ? "New: " : "")\(item.displayName): unlock for \(item.cost) points"
        case .locked(let missing): "\(isNew ? "New: " : "")\(item.displayName): \(item.cost) points, \(missing) more to go (\(PetEconomy.studyToEarn(missing)))"
        case .unearned: "\(item.displayName), limited edition: \(item.limitedEdition?.howToEarn ?? "")"
        }
    }
}

/// A small accent dot on items fresh in the catalog, like an unread mark;
/// the tile's tooltip says "New".
private struct ClosetNewBadge: View {
    var body: some View {
        Circle()
            .fill(accent)
            .frame(width: 6, height: 6)
            .padding(Theme.Spacing.xxs)
            .allowsHitTesting(false)
    }
}

/// Icon and title close together, for tiny tile labels.
struct ClosetTightLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: Theme.Spacing.xxs) {
            configuration.icon.font(.system(size: 8, weight: .bold))
            configuration.title
        }
    }
}

// MARK: - Limited

/// The limited edition items: never sold, earned from study milestones,
/// by focusing during seasonal events, or given at events. They sit on
/// shelves (`SeasonalEventCatalog.limitedShelves(at:)`): the event going on
/// now or the next one first, then the milestones, then the rest of the
/// year's events. Each tile shows how far along its goal is, and the footer
/// says how to earn the hovered item.
private struct ClosetLimited: View {
    @ObservedObject var store: ClosetStore
    @State private var hovered: PetItem?

    private let columns = Array(repeating: GridItem(.flexible(), spacing: Theme.Spacing.s - Theme.Spacing.xxs),
                                count: 5)

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.s - Theme.Spacing.xxs) {
            scrollingGrid
            footer
        }
        .onDisappear {
            hovered = nil
            store.tryOn(nil)
        }
    }

    private var grid: some View {
        LazyVStack(alignment: .leading, spacing: Theme.Spacing.s) {
            ForEach(SeasonalEventCatalog.bundled.limitedShelves(at: store.seasonNow), id: \.self) { shelf in
                VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                    if let run = runningEvent(shelf.kind) {
                        ClosetEventBanner(run: run)
                    } else {
                        ClosetLimitedShelfTitle(kind: shelf.kind)
                    }
                    LazyVGrid(columns: columns, spacing: Theme.Spacing.s - Theme.Spacing.xxs) {
                        ForEach(shelf.items, id: \.id) { item in tile(item, on: shelf.kind) }
                    }
                }
            }
        }
    }

    /// Like the wardrobe, the shelves outgrow the panel, so they scroll and
    /// fade out at the bottom edge. `ImageRenderer` draws a `ScrollView`
    /// blank, so snapshots show the top rows clipped.
    @ViewBuilder private var scrollingGrid: some View {
        Group {
            if RunMode.current.isSnapshot {
                Color.clear
                    .overlay(alignment: .top) { grid }
                    .clipped()
            } else {
                ScrollView(.vertical) { grid }
                    .scrollIndicators(.automatic)
                    .scrollBounceBehavior(.basedOnSize)
                    .contentMargins(.bottom, Theme.Spacing.m, for: .scrollContent)
            }
        }
        .edgeFade(.bottom)
    }

    /// The featured event's focus so far while it runs, which its banner
    /// shows in place of the shelf title.
    private func runningEvent(_ kind: PetLimitedShelf.Kind) -> SeasonalEventProgress? {
        guard case .event(let occurrence, true) = kind else { return nil }
        return store.seasons.active(at: store.seasonNow).first { $0.occurrence == occurrence }
    }

    private func tile(_ item: PetItem, on shelf: PetLimitedShelf.Kind) -> some View {
        let progress = item.limitedEdition.flatMap { store.milestones.progress(of: $0, today: .now) }
            ?? store.seasons.progress(of: item, at: store.seasonNow)
        return ClosetLimitedTile(item: item, state: store.closet.state(of: item), progress: progress,
                                 waiting: waiting(for: item, on: shelf), model: thumbnailModel) {
            withMotion(Theme.Motion.snappy) { _ = store.tap(item) }
        } onHover: { inside in
            if inside { hovered = item } else if hovered == item { hovered = nil }
            store.tryOn(hovered)
        }
    }

    /// What an unearned seasonal item waits for between runs: on the
    /// upcoming event's shelf, whose title gives the start, its focus goal;
    /// further out, the day its event comes back.
    private func waiting(for item: PetItem, on shelf: PetLimitedShelf.Kind) -> ClosetLimitedWait? {
        guard let event = SeasonalEventCatalog.bundled.event(offering: item) else { return nil }
        if case .event = shelf, let reward = event.rewards.first(where: { $0.item == item }) {
            return .goal(reward.goalLabel)
        }
        return event.nextOccurrence(after: store.seasonNow).map { .returns($0.start) }
    }

    private var thumbnailModel: PetProfile {
        PetProfile(name: store.profile.name, breed: store.profile.breed,
                   paletteOverrides: store.profile.paletteOverrides, furTint: store.profile.furTint)
    }

    /// How to earn the hovered item, or what the shelf is.
    private var footer: some View {
        HStack(spacing: Theme.Spacing.xs) {
            if let hovered = store.tryingOn, let edition = hovered.limitedEdition {
                ClosetFooterDetail(name: hovered.displayName,
                                   detail: store.closet.state(of: hovered).isOwned ? hint(for: hovered) : edition.howToEarn)
            } else {
                // The count never cuts off; the line beside it scrolls instead.
                MarqueeText(String(localized: "Earned by studying, never sold", bundle: .tabbi))
                    .foregroundStyle(Theme.Palette.secondaryText)
                Text("\(earnedCount) of \(PetCloset.limitedShelf.count) earned", bundle: .tabbi)
                    .foregroundStyle(Theme.Palette.tertiaryText)
                    .monospacedDigit()
                    .fixedSize()
                Spacer(minLength: 0)
            }
        }
        .font(Theme.Typography.caption)
        .lineLimit(1)
        .frame(height: 12)
    }

    private var earnedCount: Int {
        PetCloset.limitedShelf.filter { store.closet.state(of: $0).isOwned }.count
    }

    private func hint(for item: PetItem) -> String {
        store.closet.state(of: item) == .wearing
            ? String(localized: "Earned. Click to take off.", bundle: .tabbi)
            : String(localized: "Earned. Click to wear.", bundle: .tabbi)
    }
}

/// The event going on now, at the top of the Limited section: its name,
/// last day and line of copy, and the focus logged toward its next item.
/// It sits only here, so the event never gets in the way of the wardrobe.
private struct ClosetEventBanner: View {
    let run: SeasonalEventProgress

    var body: some View {
        HStack(spacing: Theme.Spacing.s) {
            Image(systemName: "sparkles")
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(accent)
            VStack(alignment: .leading, spacing: Theme.Spacing.xxs) {
                // The goal's progress never cuts off; the name and the line
                // of copy scroll when a narrow panel or a long language
                // leaves them too little room.
                HStack(spacing: Theme.Spacing.xs) {
                    let until = String(localized: "until \(lastDay)", bundle: .tabbi)
                    Marquee("\(run.occurrence.event.displayName) \(until)", help: help) {
                        HStack(spacing: Theme.Spacing.xs) {
                            Text(run.occurrence.event.displayName)
                                .font(.system(size: 10, weight: .semibold, design: .rounded))
                                .foregroundStyle(Theme.Palette.primaryText)
                            Text(until)
                                .font(Theme.Typography.caption)
                                .foregroundStyle(Theme.Palette.tertiaryText)
                        }
                    }
                    Spacer(minLength: Theme.Spacing.s)
                    goal.fixedSize()
                }
                MarqueeText(run.occurrence.event.displayTagline, help: help)
                    .font(Theme.Typography.caption)
                    .foregroundStyle(Theme.Palette.secondaryText)
            }
            .lineLimit(1)
        }
        .padding(.horizontal, Theme.Spacing.s)
        .frame(height: 36)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: Theme.Radius.s, style: .continuous)
                .fill(accent.opacity(0.10))
        )
        .overlay(
            RoundedRectangle(cornerRadius: Theme.Radius.s, style: .continuous)
                .strokeBorder(accent.opacity(0.28), lineWidth: 0.5)
        )
        .help(help)
    }

    /// The next item's progress with a thin bar, or a check once the run
    /// has earned everything.
    @ViewBuilder private var goal: some View {
        if let reward = run.nextReward {
            let progress = run.progress(of: reward)
            HStack(spacing: Theme.Spacing.xs) {
                Text(progress.label)
                    .font(.system(size: 10, weight: .semibold, design: .rounded).monospacedDigit())
                    .foregroundStyle(Theme.Palette.secondaryText)
                Capsule()
                    .fill(Theme.Palette.surfaceHover)
                    .overlay(alignment: .leading) {
                        GeometryReader { proxy in
                            Capsule().fill(accent).frame(width: proxy.size.width * progress.fraction)
                        }
                    }
                    .frame(width: 32, height: 3)
            }
        } else {
            Label(String(localized: "All earned", bundle: .tabbi), systemImage: "checkmark")
                .font(.system(size: 10, weight: .semibold, design: .rounded))
                .labelStyle(ClosetTightLabelStyle())
                .foregroundStyle(accent)
        }
    }

    private var help: String {
        guard let reward = run.nextReward else {
            return String(localized: "\(run.occurrence.event.displayName): you earned every item. They stay yours after the event.", bundle: .tabbi)
        }
        return String(localized: "\(run.occurrence.event.displayName) runs until \(lastDay). Next item, \(reward.item.displayName): \(run.progress(of: reward).label) focused.", bundle: .tabbi)
    }

    /// The run's end is the midnight after its last day.
    private var lastDay: String {
        run.occurrence.end.addingTimeInterval(-1).formatted(.dateTime.month(.abbreviated).day())
    }
}

/// A Limited shelf's title. The featured event's says when it ends, or when
/// it starts, and its tooltip carries the event's line of copy.
private struct ClosetLimitedShelfTitle: View {
    let kind: PetLimitedShelf.Kind

    var body: some View {
        HStack(spacing: Theme.Spacing.xs) {
            switch kind {
            case .event(let run, let isActive):
                Text(run.event.displayName).foregroundStyle(isActive ? accent : Theme.Palette.secondaryText)
                Text(isActive ? String(localized: "until \(day(lastDay(of: run)))", bundle: .tabbi)
                     : String(localized: "starts \(day(run.start))", bundle: .tabbi))
                    .foregroundStyle(Theme.Palette.tertiaryText)
            case .milestones:
                Text("Milestones", bundle: .tabbi).foregroundStyle(Theme.Palette.secondaryText)
            case .laterEvents:
                Text("More events", bundle: .tabbi).foregroundStyle(Theme.Palette.secondaryText)
            }
        }
        .font(.system(size: 10, weight: .semibold, design: .rounded))
        .lineLimit(1)
        .frame(height: 12)
        .padding(.leading, Theme.Spacing.xxs)
        .help(help)
    }

    private var help: String {
        switch kind {
        case .event(let run, _): run.event.displayTagline
        case .milestones: String(localized: "Earned by reaching study milestones", bundle: .tabbi)
        case .laterEvents: String(localized: "Items from the year's other events, earned by focusing while each one runs", bundle: .tabbi)
        }
    }

    /// The run's end is the midnight after its last day.
    private func lastDay(of run: SeasonalEventOccurrence) -> Date {
        run.end.addingTimeInterval(-1)
    }

    private func day(_ date: Date) -> String {
        date.formatted(.dateTime.month(.abbreviated).day())
    }
}

/// What an unearned seasonal tile shows while its event is not on.
private enum ClosetLimitedWait {
    /// The focus goal, for the upcoming event.
    case goal(String)
    /// The day its event next starts.
    case returns(Date)
}

/// A limited edition tile: the item on the pet, a sparkle badge, and below
/// it either On, Owned, the goal's progress with a thin bar, or the day its
/// event comes back.
private struct ClosetLimitedTile: View {
    let item: PetItem
    let state: PetClosetItemState
    let progress: PetLimitedProgress?
    /// What an unearned seasonal item waits for while its event is not on;
    /// nil for items not from an event.
    let waiting: ClosetLimitedWait?
    let model: PetProfile
    let action: () -> Void
    let onHover: (Bool) -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            VStack(spacing: Theme.Spacing.xxs) {
                sprite(pixelSize: 1)
                label
                bar
            }
            .frame(maxWidth: .infinity)
            .frame(height: 60)
            .overlay(alignment: .topTrailing) {
                Image(systemName: "sparkles")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundStyle(state.isOwned ? accent : Theme.Palette.tertiaryText)
                    .padding(Theme.Spacing.xs)
                    .allowsHitTesting(false)
            }
            .background(
                RoundedRectangle(cornerRadius: Theme.Radius.s, style: .continuous)
                    .fill(state == .wearing ? accent.opacity(0.14)
                          : hovering ? Theme.Palette.surfaceHover : Theme.Palette.surface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: Theme.Radius.s, style: .continuous)
                    .strokeBorder(state == .wearing ? accent.opacity(0.7) : Theme.Palette.stroke,
                                  lineWidth: state == .wearing ? 1 : 0.5)
            )
            .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.s, style: .continuous))
        }
        .buttonStyle(.plain)
        .help(help)
        .accessibilityLabel(item.displayName)
        .onHover { inside in
            hovering = inside
            onHover(inside)
        }
        .motion(Theme.Motion.snappy, value: hovering)
    }

    private func sprite(pixelSize: CGFloat) -> some View {
        PetSpriteView(profile: PetCloset.wearing(item, on: model), pixelSize: pixelSize)
            .opacity(state.isOwned ? 1 : 0.45)
            .saturation(state.isOwned ? 1 : 0.3)
    }

    @ViewBuilder private var label: some View {
        Group {
            switch state {
            case .wearing:
                Label(String(localized: "On", bundle: .tabbi), systemImage: "checkmark").foregroundStyle(accent)
            case .owned:
                Text("Owned", bundle: .tabbi).foregroundStyle(Theme.Palette.secondaryText)
            default:
                if let progress {
                    Text(progress.label).foregroundStyle(Theme.Palette.secondaryText)
                } else if case .goal(let goal) = waiting {
                    Label(goal, systemImage: "timer").foregroundStyle(Theme.Palette.tertiaryText)
                } else if case .returns(let day) = waiting {
                    Label(day.formatted(.dateTime.month(.abbreviated).day()), systemImage: "calendar")
                        .foregroundStyle(Theme.Palette.tertiaryText)
                } else {
                    Label(String(localized: "Event", bundle: .tabbi), systemImage: "calendar").foregroundStyle(Theme.Palette.tertiaryText)
                }
            }
        }
        .font(.system(size: 10, weight: .semibold, design: .rounded).monospacedDigit())
        .labelStyle(ClosetTightLabelStyle())
        .lineLimit(1)
        // A goal ("60/90 min") is a count, so in the Compact panel's
        // narrow tiles it shrinks a little rather than cut off.
        .minimumScaleFactor(0.75)
        .padding(.horizontal, Theme.Spacing.xxs)
        .frame(height: 12)
    }

    /// The milestone's progress; an empty slot of the same height otherwise,
    /// so every label in the row lines up.
    private var bar: some View {
        Capsule()
            .fill(Theme.Palette.surfaceHover)
            .overlay(alignment: .leading) {
                GeometryReader { proxy in
                    Capsule().fill(accent)
                        .frame(width: proxy.size.width * (progress?.fraction ?? 0))
                }
            }
            .frame(width: 40, height: 3)
            .opacity(!state.isOwned && progress != nil ? 1 : 0)
    }

    private var help: String {
        let howToEarn = item.limitedEdition?.howToEarn ?? ""
        return switch state {
        case .wearing: String(localized: "\(item.displayName), limited edition: click to take off", bundle: .tabbi)
        case .owned: String(localized: "\(item.displayName), limited edition: click to wear", bundle: .tabbi)
        default:
            if progress == nil, case .returns(let day) = waiting {
                String(localized: "\(item.displayName), limited edition: \(howToEarn) Its event starts \(day.formatted(.dateTime.month(.wide).day())).", bundle: .tabbi)
            } else {
                String(localized: "\(item.displayName), limited edition: \(howToEarn)", bundle: .tabbi)
            }
        }
    }
}

// MARK: - Streak

/// Snowflakes mark frozen days in an icy blue that reads on every theme.
private let frostColor = Color(red: 0.56, green: 0.82, blue: 1.0)

/// The study streak: its length, the last seven days (a snowflake on each
/// day a freeze protected) and the freezes ready, with a button to buy an
/// extra one with points.
private struct ClosetStreak: View {
    @ObservedObject var store: ClosetStore

    var body: some View {
        let streak = store.streak
        VStack(alignment: .leading, spacing: Theme.Spacing.s) {
            summary(streak)
            ClosetStreakStrip(days: streak.recentDays(7))
            Spacer(minLength: 0)
            footer(streak)
        }
    }

    private func summary(_ streak: StudyStreak) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.xs) {
            Text("\(streak.length)")
                .font(Theme.Typography.metric)
                .foregroundStyle(streak.isActive ? Theme.Palette.primaryText : Theme.Palette.tertiaryText)
                .contentTransition(.numericText())
            Text(streak.length == 1 ? "day" : "days", bundle: .tabbi)
                .font(Theme.Typography.bodyEmphasis)
                .foregroundStyle(Theme.Palette.secondaryText)
            MarqueeText(status(streak))
                .font(Theme.Typography.caption)
                .foregroundStyle(Theme.Palette.tertiaryText)
                .padding(.leading, Theme.Spacing.xs)
        }
        .motion(Theme.Motion.snappy, value: streak.length)
    }

    private func status(_ streak: StudyStreak) -> String {
        if streak.studiedToday { return String(localized: "Studied today", bundle: .tabbi) }
        if streak.isActive { return String(localized: "Focus today to keep it going", bundle: .tabbi) }
        return String(localized: "Focus \(Int(PetMilestoneProgress.minutesForStudyDay)) min to start one", bundle: .tabbi)
    }

    private func footer(_ streak: StudyStreak) -> some View {
        HStack(spacing: Theme.Spacing.xs) {
            Image(systemName: "snowflake")
                .font(.system(size: 9.5, weight: .bold))
                .foregroundStyle(streak.freezesReady > 0 ? frostColor : Theme.Palette.tertiaryText)
            // The button never cuts off; this line shortens, then scrolls.
            let help = Sentences.join([
                String(localized: "A missed day uses a freeze, so the streak keeps going.", bundle: .tabbi),
                String(localized: "You get one free freeze each week, and can hold \(StreakFreezeRules.maxHeld) extra.",
                       bundle: .tabbi),
            ])
            ViewThatFits(in: .horizontal) {
                Text(freezes(streak, short: false))
                MarqueeText(freezes(streak, short: true), help: help)
            }
            .font(Theme.Typography.caption)
            .foregroundStyle(Theme.Palette.secondaryText)
            .lineLimit(1)
            .monospacedDigit()
            .help(help)
            Spacer(minLength: Theme.Spacing.s)
            ClosetBuyFreezeButton(streak: streak, balance: store.closet.balance) {
                withMotion(Theme.Motion.snappy) { _ = store.buyStreakFreeze() }
            }
            .fixedSize()
        }
    }

    private func freezes(_ streak: StudyStreak, short: Bool) -> String {
        let free = streak.freeFreezeAvailable
            ? (short ? String(localized: "1 free", bundle: .tabbi) : String(localized: "1 free this week", bundle: .tabbi))
            : (short ? String(localized: "Free used", bundle: .tabbi) : String(localized: "Free freeze used", bundle: .tabbi))
        guard streak.extraFreezes > 0 else { return free }
        return String(localized: "\(free), \(streak.extraFreezes) extra", bundle: .tabbi)
    }
}

/// The last days, oldest first: a filled dot for a study day, a snowflake
/// for a frozen one, a faint ring for a miss, and a dashed ring for today
/// while it is still open.
private struct ClosetStreakStrip: View {
    let days: [StreakDay]

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(days.enumerated()), id: \.element.day) { index, day in
                if index > 0 { Spacer(minLength: Theme.Spacing.xs) }
                VStack(spacing: Theme.Spacing.xxs) {
                    mark(day.state)
                        .frame(width: 24, height: 24)
                    Text(letter(day.day))
                        .font(Theme.Typography.caption)
                        .foregroundStyle(index == days.count - 1 ? Theme.Palette.secondaryText : Theme.Palette.tertiaryText)
                        .frame(height: 12)
                }
                .help(help(day))
            }
        }
        .padding(.horizontal, Theme.Spacing.xxs)
    }

    @ViewBuilder private func mark(_ state: StreakDay.State) -> some View {
        switch state {
        case .studied:
            Circle().fill(accent)
                .overlay(Image(systemName: "checkmark").font(.system(size: 10, weight: .heavy))
                    .foregroundStyle(Theme.Palette.onAccent))
        case .frozen:
            Circle().fill(frostColor.opacity(0.18))
                .overlay(Circle().strokeBorder(frostColor.opacity(0.5), lineWidth: 1))
                .overlay(Image(systemName: "snowflake").font(.system(size: 11, weight: .bold))
                    .foregroundStyle(frostColor))
        case .missed:
            Circle().strokeBorder(Theme.Palette.stroke, lineWidth: 1)
        case .today:
            Circle().strokeBorder(accent.opacity(0.7), style: StrokeStyle(lineWidth: 1.5, dash: [3, 2.5]))
        }
    }

    private func letter(_ day: PlannerDayKey) -> String {
        let calendar = Calendar.current
        let weekday = calendar.component(.weekday, from: day.startDate(calendar: calendar))
        return calendar.veryShortStandaloneWeekdaySymbols[weekday - 1]
    }

    private func help(_ day: StreakDay) -> String {
        let date = day.day.startDate().formatted(.dateTime.weekday(.wide).month().day())
        return switch day.state {
        case .studied: "\(date): studied"
        case .frozen: "\(date): missed, a streak freeze kept the streak"
        case .missed: "\(date): no study"
        case .today: "Today: no study yet"
        }
    }
}

/// Buys an extra streak freeze for its price in points. Disabled, with a
/// tooltip that says why, when the points are short or the most extras are
/// already held.
private struct ClosetBuyFreezeButton: View {
    let streak: StudyStreak
    let balance: Int
    let action: () -> Void
    @State private var hovering = false

    private var enabled: Bool { streak.canBuyFreeze && balance >= StreakFreezeRules.price }

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.xs) {
                Text("Buy freeze", bundle: .tabbi)
                HStack(spacing: Theme.Spacing.xxs) {
                    Image(systemName: "star.fill").font(.system(size: 8, weight: .bold))
                    Text("\(StreakFreezeRules.price)").monospacedDigit()
                }
                .foregroundStyle(enabled ? accent : Theme.Palette.tertiaryText)
            }
            .font(Theme.Typography.caption)
            .foregroundStyle(enabled ? Theme.Palette.primaryText : Theme.Palette.tertiaryText)
            .padding(.horizontal, Theme.Spacing.s + Theme.Spacing.xxs)
            .frame(height: 22)
            .background(Capsule().fill(enabled && hovering ? accent.opacity(0.24) : enabled ? accent.opacity(0.14)
                                       : Theme.Palette.surface))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .help(help)
        .onHover { hovering = $0 }
        .motion(Theme.Motion.snappy, value: hovering)
    }

    private var help: String {
        if !streak.canBuyFreeze {
            return "You hold \(StreakFreezeRules.maxHeld) extra freezes, the most at once"
        }
        let missing = StreakFreezeRules.price - balance
        if missing > 0 {
            return "An extra freeze costs \(StreakFreezeRules.price) points: \(missing) more, "
                + "\(PetEconomy.studyToEarn(missing)) at a typical study pace"
        }
        return "Buy an extra freeze for \(StreakFreezeRules.price) points. It protects a missed day "
            + "once this week's free freeze is used."
    }
}

// MARK: - Look

private struct ClosetLook: View {
    @ObservedObject var store: ClosetStore
    @Environment(\.rareFurs) private var rareFurs

    var body: some View {
        // The labels take the width of the longest one in the language. The
        // Compact panel has no room for them beside every fur swatch, so
        // there the rows go without (the controls say what they are, and the
        // rare furs keep a sparkle), and the swatches and rows sit closer,
        // before anything could be cut off or pushed out of the panel.
        ViewThatFits(in: [.horizontal, .vertical]) {
            rows(labeled: true, rowSpacing: Theme.Spacing.m, swatchSpacing: Theme.Spacing.s - Theme.Spacing.xxs)
            rows(labeled: true, rowSpacing: Theme.Spacing.s, swatchSpacing: Theme.Spacing.s - Theme.Spacing.xxs)
            rows(labeled: true, rowSpacing: Theme.Spacing.s, swatchSpacing: Theme.Spacing.xs)
            rows(labeled: false, rowSpacing: Theme.Spacing.s, swatchSpacing: Theme.Spacing.s - Theme.Spacing.xxs)
            rows(labeled: false, rowSpacing: Theme.Spacing.s, swatchSpacing: Theme.Spacing.xxs)
        }
        .frame(maxHeight: .infinity)
    }

    private func rows(labeled: Bool, rowSpacing: CGFloat, swatchSpacing: CGFloat) -> some View {
        Grid(alignment: .leading, horizontalSpacing: Theme.Spacing.s, verticalSpacing: rowSpacing) {
            row(String(localized: "Pet", bundle: .tabbi), labeled: labeled) {
                HStack(spacing: Theme.Spacing.xxs) {
                    ForEach(PetSpecies.allCases, id: \.self) { species in
                        ClosetPill(title: species.displayName,
                                   symbol: species == .cat ? "cat.fill" : "dog.fill",
                                   isSelected: store.profile.species == species,
                                   help: "Make your pet a \(species.displayName.lowercased())") {
                            withMotion(Theme.Motion.snappy) { store.setSpecies(species) }
                        }
                    }
                }
            }
            row(String(localized: "Breed", bundle: .tabbi), labeled: labeled) {
                HStack(spacing: Theme.Spacing.s) {
                    IconButton(symbol: "chevron.backward", size: 22, help: "Previous breed") {
                        store.cycleBreed(by: -1)
                    }
                    MarqueeText(store.profile.breed.displayName)
                        .font(Theme.Typography.bodyEmphasis)
                        .foregroundStyle(Theme.Palette.primaryText)
                        .frame(width: 120)
                    IconButton(symbol: "chevron.forward", size: 22, help: "Next breed") {
                        store.cycleBreed(by: 1)
                    }
                }
            }
            row(String(localized: "Fur", bundle: .tabbi), labeled: labeled) {
                HStack(spacing: swatchSpacing) {
                    ClosetSwatch(color: nil, isSelected: store.closet.furTint == nil) {
                        store.tintFur(nil)
                    }
                    ForEach(PetCloset.furSwatches, id: \.self) { color in
                        ClosetSwatch(color: color, isSelected: store.closet.furTint == color) {
                            store.tintFur(color)
                        }
                    }
                }
            }
            // Rare furs come only as surprise gifts, so the row shows once one is found.
            if !rareFurs.isEmpty {
                let title = String(localized: "Rare", bundle: .tabbi)
                row(title, labeled: labeled) {
                    HStack(spacing: swatchSpacing) {
                        if !labeled {
                            Image(systemName: "sparkles")
                                .font(.system(size: 9.5, weight: .bold))
                                .foregroundStyle(Theme.Palette.tertiaryText)
                                .frame(width: 22, height: 22)
                                .help(title)
                        }
                        ForEach(rareFurs) { fur in
                            ClosetSwatch(color: fur.color, isSelected: store.closet.furTint == fur.color) {
                                store.tintFur(fur.color)
                            }
                        }
                    }
                }
            }
        }
    }

    private func row(_ title: String, labeled: Bool, @ViewBuilder content: () -> some View) -> some View {
        GridRow {
            if labeled {
                Text(title)
                    .font(Theme.Typography.caption)
                    .foregroundStyle(Theme.Palette.tertiaryText)
                    .lineLimit(1)
                    .fixedSize()
            }
            content()
                .frame(height: 22)
        }
    }
}

/// A round fur-color swatch; `nil` is the breed's own colors. Onboarding's
/// pet step shows the same swatches.
struct ClosetSwatch: View {
    let color: PetColor?
    let isSelected: Bool
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            ZStack {
                if let color {
                    Circle().fill(Color(red: Double(color.red) / 255, green: Double(color.green) / 255,
                                        blue: Double(color.blue) / 255))
                } else {
                    Circle().fill(Theme.Palette.surfaceHover)
                    Image(systemName: "arrow.counterclockwise")
                        .font(.system(size: 8, weight: .bold))
                        .foregroundStyle(Theme.Palette.secondaryText)
                }
            }
            .frame(width: 18, height: 18)
            .overlay(Circle().strokeBorder(Theme.Palette.stroke, lineWidth: 0.5))
            .padding(2)
            .overlay(
                Circle().strokeBorder(isSelected ? accent : hovering ? Theme.Palette.secondaryText : .clear,
                                      lineWidth: 1.5)
            )
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .help(color.map { PetCloset.name(ofSwatch: $0) ?? String(localized: "Fur color \($0.hex)", bundle: .tabbi) }
              ?? String(localized: "Breed colors", bundle: .tabbi))
        .onHover { hovering = $0 }
        .motion(Theme.Motion.snappy, value: hovering)
        .motion(Theme.Motion.snappy, value: isSelected)
    }
}
