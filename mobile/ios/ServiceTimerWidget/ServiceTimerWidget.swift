import SwiftUI
import WidgetKit

private let appGroup = "group.com.paperboypaddy.servicetimer"
private let snapshotKey = "ServiceTimerWidgetSnapshot"

// Match the phone console: round signed seconds up, then show overtime with a plus.
func formattedCountdown(_ milliseconds: Int64) -> String {
    let seconds = milliseconds / 1000 + (milliseconds % 1000 > 0 ? 1 : 0)
    let value = abs(seconds)
    let hours = value >= 3600 ? "\(value / 3600):" : ""
    let clock = String(format: "%02lld:%02lld", value / 60 % 60, value % 60)
    return (seconds < 0 ? "+" : "") + hours + clock
}

struct TimerWidgetSnapshot: Codable {
    let service: String
    let title: String
    let next: String?
    let running: Bool
    let remainingMs: Int64
    let deadlineMs: Int64?
    let synchronizedAtMs: Int64
    let warningSeconds: Int
    let connected: Bool
    let locale: String?

    var deadline: Date? { deadlineMs.map { Date(timeIntervalSince1970: Double($0) / 1000) } }
    var syncedAt: Date { Date(timeIntervalSince1970: Double(synchronizedAtMs) / 1000) }
    var korean: Bool { (locale ?? Locale.current.identifier).hasPrefix("ko") }
    func remaining(at date: Date) -> TimeInterval {
        if running, let deadline { return deadline.timeIntervalSince(date) }
        return Double(remainingMs) / 1000
    }
    static let example = Self(service: "Sunday Worship", title: "Pre-service countdown", next: "Welcome & prayer", running: false, remainingMs: 300000, deadlineMs: nil, synchronizedAtMs: 0, warningSeconds: 60, connected: true, locale: nil)
}

struct TimerEntry: TimelineEntry {
    let date: Date
    let snapshot: TimerWidgetSnapshot?
}

struct TimerProvider: TimelineProvider {
    func placeholder(in context: Context) -> TimerEntry { TimerEntry(date: Date(), snapshot: .example) }
    func getSnapshot(in context: Context, completion: @escaping (TimerEntry) -> Void) {
        completion(TimerEntry(date: Date(), snapshot: context.isPreview ? .example : currentSnapshot()))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<TimerEntry>) -> Void) {
        let now = Date()
        let snapshot = currentSnapshot()
        var dates = [now]
        if let snapshot, snapshot.running, let deadline = snapshot.deadline {
            let low = deadline.addingTimeInterval(-Double(snapshot.warningSeconds))
            if snapshot.warningSeconds > 0, low > now { dates.append(low) }
            if deadline > now { dates.append(deadline) }
            // An estimated countdown is meaningful for the current item only.
            // The next item requires a fresh snapshot from the actual kiosk.
        }
        completion(Timeline(entries: dates.sorted().map { TimerEntry(date: $0, snapshot: snapshot) }, policy: .after(now.addingTimeInterval(900))))
    }
    private func currentSnapshot() -> TimerWidgetSnapshot? {
        guard let raw = UserDefaults(suiteName: appGroup)?.string(forKey: snapshotKey), let data = raw.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(TimerWidgetSnapshot.self, from: data)
    }
}

struct ServiceTimerWidgetView: View {
    let entry: TimerEntry
    @Environment(\.widgetFamily) var family
    private let background = Color(red: 12/255, green: 14/255, blue: 23/255)
    private let primary = Color(red: 171/255, green: 180/255, blue: 255/255)
    private let foreground = Color(red: 246/255, green: 247/255, blue: 1)
    private var korean: Bool { entry.snapshot?.korean ?? Locale.current.identifier.hasPrefix("ko") }
    private func localized(_ en: String, _ ko: String) -> String { korean ? ko : en }
    private func timeColor(_ snapshot: TimerWidgetSnapshot) -> Color {
        let remaining = snapshot.remaining(at: entry.date)
        if remaining <= 0 { return Color(red: 1, green: 145/255, blue: 156/255) }
        if snapshot.warningSeconds > 0 && remaining <= Double(snapshot.warningSeconds) { return Color(red: 1, green: 202/255, blue: 119/255) }
        return snapshot.running ? Color(red: 113/255, green: 225/255, blue: 196/255) : foreground
    }
    @ViewBuilder private func countdown(_ snapshot: TimerWidgetSnapshot) -> some View {
        if snapshot.running, let deadline = snapshot.deadline {
            if deadline > entry.date {
                if #available(iOSApplicationExtension 16.0, *) {
                    Text(timerInterval: entry.date...deadline, countsDown: true, showsHours: true)
                } else {
                    Text(deadline, style: .timer)
                }
            } else {
                HStack(spacing: 0) {
                    Text("+").accessibilityLabel(localized("Overtime", "시간 초과"))
                    Text(deadline, style: .timer)
                }.accessibilityElement(children: .combine)
            }
        } else {
            Text(formattedCountdown(snapshot.remainingMs))
        }
    }
    private var contents: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(entry.snapshot?.service ?? localized("Service Timer", "서비스 타이머"), systemImage: "play.circle")
                .font(.caption.bold()).foregroundStyle(primary).lineLimit(1)
            if let snapshot = entry.snapshot {
                Text(snapshot.title).font(.caption.bold()).foregroundStyle(foreground).lineLimit(2)
                countdown(snapshot).font(.system(size: family == .systemSmall ? 28 : 36, weight: .bold, design: .monospaced))
                    .minimumScaleFactor(0.45).foregroundStyle(timeColor(snapshot)).lineLimit(1)
                    .accessibilityHint(localized("Estimated countdown", "예상 카운트다운"))
                if let next = snapshot.next { Text(localized("Next: ", "다음: ") + next).font(.caption2).foregroundStyle(foreground.opacity(0.85)).lineLimit(1) }
                Spacer(minLength: 0)
                HStack(spacing: 3) {
                    Text(localized("Synced", "동기화")); Text(snapshot.syncedAt, style: .time)
                }.font(.caption2).foregroundStyle(foreground.opacity(0.72)).lineLimit(1)
            } else {
                Spacer(minLength: 0)
                Text("--:--").font(.system(size: 32, weight: .bold, design: .monospaced)).foregroundStyle(foreground)
                Text(localized("Open Service Timer to enable widgets", "서비스 타이머에서 위젯을 활성화하세요"))
                    .font(.caption).foregroundStyle(foreground.opacity(0.8)).lineLimit(3)
                Spacer(minLength: 0)
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
    var body: some View {
        if #available(iOSApplicationExtension 17.0, *) {
            contents.containerBackground(background, for: .widget)
        } else { contents.padding(12).background(background) }
    }
}

struct ServiceTimerWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ServiceTimerWidget", provider: TimerProvider()) { entry in ServiceTimerWidgetView(entry: entry) }
            .configurationDisplayName("Service Timer")
            .description("See the latest synced countdown and next service item.")
            .supportedFamilies([.systemSmall, .systemMedium])
    }
}

@main
struct ServiceTimerWidgets: WidgetBundle {
    @WidgetBundleBuilder var body: some Widget {
        ServiceTimerWidget()
        if #available(iOSApplicationExtension 16.1, *) { ServiceTimerLiveActivity() }
    }
}
