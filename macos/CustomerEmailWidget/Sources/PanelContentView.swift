import SwiftUI

struct PanelContentView: View {
    @ObservedObject var model: MailStatusStore

    private var accent: Color {
        switch model.status.notice {
        case "error":
            return Color(red: 1.0, green: 0.35, blue: 0.32)
        case "arrived", "processing":
            return Color(red: 1.0, green: 0.82, blue: 0.25)
        case "done":
            return Color(red: 0.40, green: 0.86, blue: 0.52)
        default:
            return Color(red: 0.45, green: 0.62, blue: 0.85)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Circle()
                    .fill(accent)
                    .frame(width: 10, height: 10)
                Text(model.status.headline)
                    .font(.system(size: 14, weight: .bold, design: .rounded))
                    .foregroundColor(.white)
                Spacer()
            }
            Text(model.status.detail)
                .font(.system(size: 12, weight: .medium, design: .rounded))
                .foregroundColor(.white.opacity(0.82))
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)
            if !model.status.stopReason.isEmpty {
                Text(model.status.stopReason)
                    .font(.system(size: 11, weight: .semibold, design: .rounded))
                    .foregroundColor(accent)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(width: 320, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color(red: 0.07, green: 0.08, blue: 0.10).opacity(0.96))
                .overlay(
                    RoundedRectangle(cornerRadius: 12)
                        .stroke(accent.opacity(model.flashing ? 0.95 : 0.45), lineWidth: model.flashing ? 2.5 : 1.2)
                )
        )
        .animation(.easeInOut(duration: 0.18), value: model.flashing)
    }
}
