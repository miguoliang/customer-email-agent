import AppKit
import SwiftUI

@main
enum CustomerEmailWidgetMain {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.run()
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var panel: NSPanel!
    private var store: MailStatusStore!
    private var statusItem: NSStatusItem?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        store = MailStatusStore()
        panel = makePanel()
        store.attach(panel: panel)
        store.start()
        positionPanel(panel)
        panel.orderFrontRegardless()

        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = item.button {
            button.title = "CE"
            button.toolTip = "客户邮件面板"
        }
        let menu = NSMenu()
        menu.addItem(NSMenuItem(title: "显示面板", action: #selector(showPanel), keyEquivalent: "s"))
        menu.addItem(NSMenuItem(title: "隐藏面板", action: #selector(hidePanel), keyEquivalent: "h"))
        menu.addItem(NSMenuItem(title: "打开设置", action: #selector(openSettings), keyEquivalent: ","))
        menu.addItem(NSMenuItem(title: "打开草稿", action: #selector(openDraft), keyEquivalent: "o"))
        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "退出面板", action: #selector(quit), keyEquivalent: "q"))
        item.menu = menu
        statusItem = item
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    @objc private func showPanel() { store.showPanel() }
    @objc private func hidePanel() { store.hidePanel() }
    @objc private func openSettings() { store.openSettings() }
    @objc private func openDraft() { store.openDraft() }
    @objc private func quit() { NSApp.terminate(nil) }

    private func makePanel() -> NSPanel {
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 88),
            styleMask: [.borderless, .nonactivatingPanel, .utilityWindow, .hudWindow],
            backing: .buffered,
            defer: false
        )
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.isMovableByWindowBackground = false
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.hasShadow = true
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true

        let hosting = PanelHostingView(store: store)
        hosting.frame = NSRect(x: 0, y: 0, width: 320, height: 88)
        panel.contentView = hosting
        return panel
    }

    private func positionPanel(_ panel: NSPanel) {
        guard let screen = NSScreen.main else { return }
        let visible = screen.visibleFrame
        let size = panel.frame.size
        let margin: CGFloat = 18
        panel.setFrameOrigin(NSPoint(
            x: visible.maxX - size.width - margin,
            y: visible.maxY - size.height - margin - 72
        ))
    }
}
