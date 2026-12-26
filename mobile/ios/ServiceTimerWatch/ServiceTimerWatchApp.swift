import SwiftUI
import WatchConnectivity

private struct WatchSnapshot: Codable {
    let identity: String, kioskName: String, service: String, title: String, revision: String
    let timingMode: String?
    let next: String?, cue: String?, running: Bool, held: Bool, remainingMs: Int64, deadlineMs: Int64?
    let index: Int, itemCount: Int, controlsEnabled: Bool, synchronizedAtMs: Int64
    func remaining(at now: Date) -> Int64 { running && deadlineMs != nil ? deadlineMs! - Int64(now.timeIntervalSince1970 * 1000) : remainingMs }
    func fresh(at now: Date) -> Bool { now.timeIntervalSince1970 * 1000 - Double(synchronizedAtMs) <= 15000 }
}

private final class WatchLink: NSObject, ObservableObject, WCSessionDelegate {
    @Published var snapshot: WatchSnapshot?
    @Published var status = "Open Service Timer on your phone"
    @Published var pending = false
    @Published var reachable = false
    private var command = 0
    override init() { super.init(); if WCSession.isSupported() { WCSession.default.delegate=self; WCSession.default.activate() } }
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        receive(session.receivedApplicationContext)
        DispatchQueue.main.async { self.reachable=session.isReachable }
    }
    func sessionReachabilityDidChange(_ session: WCSession) { DispatchQueue.main.async { self.reachable=session.isReachable } }
    func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String:Any]) { receive(applicationContext) }
    private func receive(_ context: [String:Any]) {
        guard let value=context["snapshot"] as? String else { return }
        let data=value.data(using:.utf8).flatMap { try? JSONDecoder().decode(WatchSnapshot.self,from:$0) }
        DispatchQueue.main.async { self.snapshot=data; if self.pending { return }; self.status=data == nil ? "Open Service Timer on your phone" : "Synced from phone" }
    }
    func send(_ action: String) {
        guard let value=snapshot, !pending, reachable, value.controlsEnabled, !value.held, value.fresh(at:Date()) else { return }
        pending=true;status="Sending…";command+=1
        let sent=command
        // A late answer or time limit must not release the next command.
        func finish(_ result: String) { DispatchQueue.main.async { if self.command==sent && self.pending { self.pending=false;self.status=result } } }
        WCSession.default.sendMessage(["action":action,"identity":value.identity,"revision":value.revision,"index":value.index],replyHandler:{ reply in
            finish((reply["ok"] as? Bool ?? false) ? "Command confirmed" : "Refresh on phone")
        },errorHandler:{ _ in finish("Phone unavailable") })
        DispatchQueue.main.asyncAfter(deadline:.now()+5) { finish("Refresh on phone") }
    }
}

private struct WatchConsole: View {
    @StateObject private var link=WatchLink()
    private let accent=Color(red:0.67,green:0.71,blue:1)
    var body: some View {
        TimelineView(.periodic(from:.now,by:1)) { context in
            ScrollView {
                VStack(spacing:5) {
                    Text(link.snapshot?.kioskName ?? "Service Timer").font(.caption2.bold()).foregroundStyle(accent).lineLimit(1)
                    if let timer=link.snapshot {
                        Text(timer.title).font(.caption).lineLimit(2).multilineTextAlignment(.center)
                        if let mode = timer.timingMode {
                            Text(mode).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                        }
                        let ms=timer.remaining(at:context.date), s=abs(ms)/1000
                        Text(String(format:"%@%02lld:%02lld",ms<0 ? "+" : "",s/60,s%60)).font(.system(size:39,weight:.bold,design:.monospaced)).minimumScaleFactor(0.5).foregroundStyle(timer.held || ms<0 ? .red : accent)
                        if let cue=timer.cue { Text(cue).font(.caption2).lineLimit(2) }
                        else if let next=timer.next { Text("Next: \(next)").font(.caption2).lineLimit(1) }
                        let enabled=link.reachable && !link.pending && timer.controlsEnabled && !timer.held && timer.fresh(at:context.date)
                        Button(timer.running ? "Pause" : "Start") { link.send(timer.running ? "pause" : "start") }.buttonStyle(.borderedProminent).tint(accent).disabled(!enabled)
                        HStack { Button("Back") { link.send("previous") }.disabled(!enabled || timer.index<=0);Button("Next") { link.send("next") }.disabled(!enabled || timer.index+1>=timer.itemCount) }.font(.caption2)
                        Text(timer.held ? "Emergency hold" : enabled ? link.status : "Last synced • Open phone").font(.caption2).foregroundStyle(.secondary).lineLimit(2)
                    } else { Text("--:--").font(.system(size:36,weight:.bold,design:.monospaced)); Text(link.status).font(.caption2).multilineTextAlignment(.center) }
                }.frame(maxWidth:.infinity).padding(.horizontal,6)
            }
        }
    }
}
@main
struct ServiceTimerWatchApp: App { var body: some Scene { WindowGroup { WatchConsole() } } }
