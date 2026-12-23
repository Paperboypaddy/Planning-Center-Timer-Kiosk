import ActivityKit
import SwiftUI
import WidgetKit

@available(iOSApplicationExtension 16.1, *)
struct ServiceTimerLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ServiceTimerActivityAttributes.self) { context in
            VStack(alignment:.leading,spacing:6) {
                Text(context.attributes.service).font(.caption.bold()).foregroundStyle(Color(red:0.67,green:0.71,blue:1)).lineLimit(1)
                Text(context.state.title).font(.headline).lineLimit(2)
                HStack { LiveCountdown(state:context.state).font(.system(size:40,weight:.bold,design:.monospaced)); Spacer(); if context.state.held { Text("HOLD").bold().foregroundStyle(.red) } }
                if let cue=context.state.cue { Text(cue).font(.caption).lineLimit(2) }
                else if let next=context.state.next { Text("Next: \(next)").font(.caption).lineLimit(1) }
                HStack { Text("Synced"); Text(context.state.synchronizedAt,style:.time); Text("• Open app to refresh") }.font(.caption2).foregroundStyle(.secondary)
            }.padding().activityBackgroundTint(Color(red:0.05,green:0.055,blue:0.09)).activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { Text(context.attributes.kioskName).font(.caption).lineLimit(1) }
                DynamicIslandExpandedRegion(.trailing) { LiveCountdown(state:context.state).font(.headline.monospacedDigit()) }
                DynamicIslandExpandedRegion(.center) { Text(context.state.held ? "Emergency hold" : context.state.title).lineLimit(1) }
                DynamicIslandExpandedRegion(.bottom) { Text(context.state.cue ?? context.state.next ?? "Open app to refresh").font(.caption).lineLimit(1) }
            } compactLeading: { Image(systemName:context.state.held ? "pause.circle.fill" : "clock") }
            compactTrailing: { LiveCountdown(state:context.state).monospacedDigit().frame(maxWidth:60) }
            minimal: { Image(systemName:context.state.held ? "pause.circle.fill" : "clock") }
        }
    }
}
@available(iOSApplicationExtension 16.1, *)
private struct LiveCountdown: View {
    let state: ServiceTimerActivityAttributes.ContentState
    var body: some View {
        Group {
            if state.running, let deadline=state.deadline {
                if deadline>Date() { Text(timerInterval:Date()...deadline,countsDown:true) }
                else { HStack(spacing:0){Text("+");Text(deadline,style:.timer)} }
            } else {
                let seconds=Int(abs(state.remainingMs)/1000)
                Text(String(format:"%@%02d:%02d",state.remainingMs<0 ? "+" : "",seconds/60,seconds%60))
            }
        }.foregroundStyle(state.held ? Color.red : Color(red:0.44,green:0.88,blue:0.77)).lineLimit(1).minimumScaleFactor(0.5)
    }
}
