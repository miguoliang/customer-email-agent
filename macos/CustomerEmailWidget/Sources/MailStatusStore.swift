import AppKit
import Combine
import Foundation

struct MailStatus: Equatable {
    var notice: String = "idle"
    var headline: String = "客户邮件"
    var detail: String = "等待监视程序写入状态。"
    var stopReason: String = ""
    var draftPath: String = ""
    var settingsUrl: String = "http://127.0.0.1:47821/"
    var updatedAt: String = ""

    static func load(from url: URL) -> MailStatus? {
        guard let data = try? Data(contentsOf: url),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        var status = MailStatus()
        status.notice = json["notice"] as? String ?? "idle"
        status.headline = json["headline"] as? String ?? "客户邮件"
        status.detail = json["detail"] as? String ?? ""
        status.stopReason = json["stopReason"] as? String ?? ""
        status.draftPath = json["draftPath"] as? String ?? ""
        status.settingsUrl = json["settingsUrl"] as? String ?? status.settingsUrl
        status.updatedAt = json["updatedAt"] as? String ?? ""
        return status
    }
}

final class MailStatusStore: ObservableObject {
    @Published private(set) var status = MailStatus()
    @Published private(set) var flashing = false

    private let statusURL: URL
    private var timer: Timer?
    private var lastStamp = ""
    private weak var panel: NSPanel?
    private var flashWork: DispatchWorkItem?

    init() {
        let override = ProcessInfo.processInfo.environment["CUSTOMER_EMAIL_AGENT_HOME"]
        let support: URL
        if let override, !override.isEmpty {
            support = URL(fileURLWithPath: override, isDirectory: true)
        } else {
            support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("CustomerEmailAgent", isDirectory: true)
        }
        statusURL = support.appendingPathComponent("status.json")
    }

    func attach(panel: NSPanel) {
        self.panel = panel
    }

    func start() {
        reload()
        timer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            self?.reload()
        }
        if let timer {
            RunLoop.main.add(timer, forMode: .common)
        }
    }

    func reload() {
        guard let next = MailStatus.load(from: statusURL) else { return }
        let changed = next.updatedAt != lastStamp && !lastStamp.isEmpty
        status = next
        if changed && (next.notice == "arrived" || next.notice == "done" || next.notice == "error" || next.notice == "processing") {
            pulse()
            panel?.orderFrontRegardless()
        }
        lastStamp = next.updatedAt
        resize()
    }

    func showPanel() {
        panel?.orderFrontRegardless()
    }

    func hidePanel() {
        panel?.orderOut(nil)
    }

    func openSettings() {
        if let url = URL(string: status.settingsUrl) {
            NSWorkspace.shared.open(url)
        }
    }

    func openDraft() {
        guard !status.draftPath.isEmpty else { return }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: status.draftPath)])
    }

    private func pulse() {
        flashWork?.cancel()
        flashing = true
        let item = DispatchWorkItem { [weak self] in self?.flashing = false }
        flashWork = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.6, execute: item)
    }

    private func resize() {
        guard let panel, let hosting = panel.contentView else { return }
        hosting.layoutSubtreeIfNeeded()
        let fitted = hosting.fittingSize
        guard fitted.width > 0, fitted.height > 0 else { return }
        let size = NSSize(width: 320, height: max(72, fitted.height))
        if abs(panel.frame.size.height - size.height) > 0.5 {
            var frame = panel.frame
            let top = frame.origin.y + frame.size.height
            frame.size = size
            frame.origin.y = top - size.height
            frame.origin = PanelHostingView.clampedOrigin(frame.origin, size: size, window: panel)
            panel.setFrame(frame, display: true)
        }
    }
}
