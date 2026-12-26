import SwiftUI
import CompanionCore

enum AppTheme {
    static let accentGold = Color(red: 0.90, green: 0.65, blue: 0.14)

    static func namedColor(_ name: String) -> Color {
        switch name.lowercased() {
        case "green": return .green
        case "indigo": return .indigo
        case "orange": return .orange
        case "teal": return .teal
        case "blue": return .blue
        case "purple": return .purple
        case "red": return .red
        case "pink": return .pink
        case "yellow": return .yellow
        default: return accentGold
        }
    }

    static func priorityColor(_ priority: TodoPriority) -> Color {
        switch priority {
        case .high: return .red
        case .medium: return .orange
        case .low: return .blue
        case .none: return .secondary
        }
    }

    static var editorBackground: Color {
        #if os(macOS)
        Color(nsColor: .textBackgroundColor)
        #else
        Color(uiColor: .systemBackground)
        #endif
    }

    static var cardBackground: Color {
        #if os(macOS)
        Color(nsColor: .controlBackgroundColor)
        #else
        Color(uiColor: .secondarySystemGroupedBackground)
        #endif
    }

    static var subtleBorder: Color {
        Color.primary.opacity(0.08)
    }

    static func relativeDateString(from iso: String) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        guard let date = formatter.date(from: iso) else {
            return String(iso.prefix(10))
        }
        let rel = RelativeDateTimeFormatter()
        rel.unitsStyle = .abbreviated
        return rel.localizedString(for: date, relativeTo: Date())
    }
}
