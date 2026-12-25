import AppKit
import Combine
import SwiftUI
import XCTest
import TabbiKitCore
import TabbiKit
@testable import Tabbi

/// Today's card for another tab's timer ("Running in Timer") through the end
/// of a block, with Today the only panel open: a hosted card, already on
/// screen when the block runs out, must end up drawing what a card opened
/// afterwards draws.
@MainActor
final class SharedFocusCardTests: XCTestCase {
    /// Stands in for the Timer tab, under its id, with a clock the test sets.
    private final class ClockModule: NotchModule {
        nonisolated static let descriptor = StudyModule.descriptor
        let subject: CurrentValueSubject<ModuleProvision, Never>

        init(_ focus: ProvidedFocus?) { subject = CurrentValueSubject(ModuleProvision(focus: focus)) }
        convenience init(context: ModuleContext) { self.init(nil) }

        func makePanel() -> AnyView { AnyView(EmptyView()) }
        var provision: AnyPublisher<ModuleProvision, Never>? { subject.eraseToAnyPublisher() }
    }

    private var windows: [NSWindow] = []

    override func tearDown() async throws {
        windows.forEach { $0.orderOut(nil) }
        windows = []
    }

    func testABlockThatEndsWithNothingNextOffersANewTimer() async throws {
        try await checkCard(movesTo: nil)
    }

    func testABlockThatEndsMovesToThePausedPhase() async throws {
        try await checkCard(movesTo: ProvidedFocus(source: .study, phase: .rest, label: "Break",
                                                   clock: .paused(shown: 300), phaseLength: 300))
    }

    func testABlockThatEndsCountsTheNextPhaseDown() async throws {
        try await checkCard(movesTo: ProvidedFocus(source: .study, phase: .rest, label: "Break",
                                                   clock: .countdown(endsAt: Date().addingTimeInterval(303.5)),
                                                   phaseLength: 300))
    }

    private func checkCard(movesTo next: ProvidedFocus?) async throws {
        let running = ProvidedFocus(source: .study, phase: .focus, clock: .countdown(endsAt: Date().addingTimeInterval(1.5)),
                                    phaseLength: 25 * 60)
        let module = ClockModule(running)
        let hub = ProviderHub(registry: ModuleRegistry([module]))
        hub.update(enabled: [module.id])
        let watched = host(hub)
        try await Task.sleep(for: .milliseconds(1700))
        module.subject.send(ModuleProvision(focus: next))
        try await Task.sleep(for: .milliseconds(1800))
        let fresh = host(hub)
        try await Task.sleep(for: .milliseconds(700))
        XCTAssertEqual(try pixels(of: watched), try pixels(of: fresh),
                       "the card on screen shows the same as one opened now")
    }

    private func host(_ hub: ProviderHub) -> NSView {
        let geometry = NotchGeometry(notchSize: CGSize(width: 185, height: 32), hasHardwareNotch: true,
                                     screenFrame: CGRect(x: 0, y: 0, width: 1512, height: 982), centerX: 756)
        let notch = NotchViewModel(geometry: geometry, layout: ModuleLayout(catalog: ModuleList.catalog))
        let view = NSHostingView(rootView: SharedFocusCard(owner: .study, providers: hub)
            .frame(width: 180, height: 44)
            .background(Color.black)
            .environmentObject(notch)
            .environment(\.moduleCatalog, ModuleList.catalog))
        let window = NSWindow(contentRect: CGRect(x: -4000, y: -4000, width: 180, height: 44),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.orderFrontRegardless()
        windows.append(window)
        return view
    }

    private func pixels(of view: NSView) throws -> Data {
        view.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: rep)
        // The clock and its labels only: the ring moves by fractions of a
        // pixel between two renders of the same second.
        let scale = rep.pixelsWide / Int(view.bounds.width)
        let text = CGRect(x: 42 * scale, y: 0, width: rep.pixelsWide - 42 * scale, height: rep.pixelsHigh)
        let image = try XCTUnwrap(rep.cgImage?.cropping(to: text))
        return try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
    }
}
