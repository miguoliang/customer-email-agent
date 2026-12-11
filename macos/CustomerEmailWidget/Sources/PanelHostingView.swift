import AppKit
import SwiftUI

/// Drags the borderless panel and keeps the whole window inside the screen.
final class PanelHostingView: NSHostingView<PanelContentView> {
    private weak var store: MailStatusStore?
    private var didDrag = false
    private let dragSlop: CGFloat = 4
    private var downScreen: NSPoint?
    private var lastScreen: NSPoint?

    init(store: MailStatusStore) {
        self.store = store
        super.init(rootView: PanelContentView(model: store))
    }

    @MainActor required init(rootView: PanelContentView) {
        super.init(rootView: rootView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var mouseDownCanMoveWindow: Bool { false }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        didDrag = false
        downScreen = NSEvent.mouseLocation
        lastScreen = downScreen
    }

    override func mouseDragged(with event: NSEvent) {
        guard let window else { return }
        if let start = downScreen {
            let current = NSEvent.mouseLocation
            if hypot(current.x - start.x, current.y - start.y) >= dragSlop {
                didDrag = true
            }
        } else {
            didDrag = true
        }
        let now = NSEvent.mouseLocation
        let previous = lastScreen ?? now
        lastScreen = now
        var origin = window.frame.origin
        origin.x += now.x - previous.x
        origin.y += now.y - previous.y
        window.setFrameOrigin(clampedOrigin(origin, size: window.frame.size, window: window))
    }

    override func mouseUp(with event: NSEvent) {
        defer {
            didDrag = false
            downScreen = nil
        }
        if let window {
            window.setFrameOrigin(clampedOrigin(window.frame.origin, size: window.frame.size, window: window))
        }
        guard !didDrag else { return }
        store?.openSettings()
    }

    static func clampedOrigin(_ origin: NSPoint, size: NSSize, window: NSWindow?) -> NSPoint {
        let center = NSPoint(x: origin.x + size.width / 2, y: origin.y + size.height / 2)
        let screen = NSScreen.screens.first(where: { NSMouseInRect(center, $0.frame, false) })
            ?? window?.screen
            ?? NSScreen.main
        guard let screen else { return origin }
        let visible = screen.visibleFrame
        let maxX = max(visible.minX, visible.maxX - size.width)
        let maxY = max(visible.minY, visible.maxY - size.height)
        return NSPoint(
            x: min(max(origin.x, visible.minX), maxX),
            y: min(max(origin.y, visible.minY), maxY)
        )
    }

    private func clampedOrigin(_ origin: NSPoint, size: NSSize, window: NSWindow) -> NSPoint {
        PanelHostingView.clampedOrigin(origin, size: size, window: window)
    }
}
