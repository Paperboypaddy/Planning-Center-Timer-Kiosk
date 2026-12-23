import Flutter
import Foundation
import UIKit
import UserNotifications
import ActivityKit
import WatchConnectivity

final class ProductionBridge: NSObject, WCSessionDelegate {
    private var channel: FlutterMethodChannel?
    private var companionPayload = "null"
    private var activityTask: Task<Void, Never>?

    func register(_ messenger: FlutterBinaryMessenger) {
        let channel = FlutterMethodChannel(name: "servicetimer/production", binaryMessenger: messenger)
        self.channel = channel
        channel.setMethodCallHandler { [weak self] call, result in
            guard let self else { result(FlutterError(code:"production",message:"Device unavailable",details:nil)); return }
            switch call.method {
            case "notificationsAvailable":
                UNUserNotificationCenter.current().getNotificationSettings { settings in
                    DispatchQueue.main.async { result([.authorized,.provisional,.ephemeral].contains(settings.authorizationStatus)) }
                }
            case "requestNotifications":
                UNUserNotificationCenter.current().requestAuthorization(options: [.alert,.sound,.badge]) { granted,_ in DispatchQueue.main.async { result(granted) } }
            case "requestLiveActivity":
                if #available(iOS 16.1, *) { result(ActivityAuthorizationInfo().areActivitiesEnabled) } else { result(false) }
            case "scheduleReminder":
                guard let data = call.arguments as? [String:Any], let id = data["id"] as? String,
                      let title = data["title"] as? String, let timeMs = data["fireAtMs"] as? NSNumber else {
                    result(FlutterError(code:"reminder",message:"Invalid reminder",details:nil)); return
                }
                let interval = Date(timeIntervalSince1970: timeMs.doubleValue/1000).timeIntervalSinceNow
                guard interval > 0 else { result(FlutterError(code:"reminder",message:"Reminder time has passed",details:nil)); return }
                let content = UNMutableNotificationContent(); content.title = "Upcoming service"; content.body = String(title.prefix(160)); content.sound = .default
                let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1,interval), repeats:false)
                UNUserNotificationCenter.current().add(UNNotificationRequest(identifier:id,content:content,trigger:trigger)) { error in
                    DispatchQueue.main.async { if error == nil { result(nil) } else { result(FlutterError(code:"reminder",message:"Could not schedule reminder",details:nil)) } }
                }
            case "cancelReminder":
                guard let id = call.arguments as? String else { result(FlutterError(code:"reminder",message:"Invalid reminder",details:nil)); return }
                UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers:[id])
                UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers:[id]); result(nil)
            case "updateLiveActivity":
                if #available(iOS 16.1, *) { self.updateActivity(call.arguments as? [String:Any]); result(nil) }
                else { result(nil) }
            case "updateCompanion":
                let payload: String
                if let data = call.arguments as? [String:Any], let bytes = try? JSONSerialization.data(withJSONObject:data), let value = String(data:bytes,encoding:.utf8) { payload=value }
                else { payload="null" }
                self.companionPayload=payload; self.publishWatch(); result(nil)
            case "shareDiagnostics":
                guard let report = call.arguments as? String else { result(FlutterError(code:"share",message:"Invalid report",details:nil)); return }
                guard var presenter = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).flatMap(\.windows).first(where: { $0.isKeyWindow })?.rootViewController else {
                    result(FlutterError(code:"share",message:"Share interface unavailable",details:nil)); return
                }
                while let current = presenter.presentedViewController { presenter=current }
                let share = UIActivityViewController(activityItems:[report],applicationActivities:nil)
                if let popover = share.popoverPresentationController { popover.sourceView=presenter.view; popover.sourceRect=CGRect(x:presenter.view.bounds.midX,y:presenter.view.bounds.midY,width:1,height:1) }
                presenter.present(share,animated:true); result(nil)
            default: result(FlutterMethodNotImplemented)
            }
        }
        if WCSession.isSupported() { WCSession.default.delegate = self; WCSession.default.activate() }
    }

    @available(iOS 16.1, *)
    private func updateActivity(_ data: [String:Any]?) {
        let previous = activityTask
        // Serialize updates so an opt-out/lock cannot be overtaken by an earlier request.
        activityTask = Task { @MainActor in
            await previous?.value
            let activities = Activity<ServiceTimerActivityAttributes>.activities
            guard let data, let title = data["title"] as? String,
                  let kiosk = data["kioskName"] as? String, let service = data["service"] as? String,
                  let remaining = data["remainingMs"] as? NSNumber, let synced = data["synchronizedAtMs"] as? NSNumber else {
                for activity in activities {
                    if #available(iOS 16.2, *) { await activity.end(nil,dismissalPolicy:.immediate) }
                    else { await activity.end(dismissalPolicy:.immediate) }
                }
                return
            }
            guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
            let state = ServiceTimerActivityAttributes.ContentState(title:title,next:data["next"] as? String,cue:data["cue"] as? String,
                running:data["running"] as? Bool ?? false,held:data["held"] as? Bool ?? false,
                deadlineMs:(data["deadlineMs"] as? NSNumber)?.int64Value,remainingMs:remaining.int64Value,synchronizedAtMs:synced.int64Value)
            let attributes = ServiceTimerActivityAttributes(kioskName:kiosk,service:service)
            let matching = activities.first { $0.attributes.kioskName == kiosk && $0.attributes.service == service }
            for activity in activities where activity.id != matching?.id {
                if #available(iOS 16.2, *) { await activity.end(nil,dismissalPolicy:.immediate) }
                else { await activity.end(dismissalPolicy:.immediate) }
            }
            if #available(iOS 16.2, *) {
                let content = ActivityContent(state:state,staleDate:state.synchronizedAt.addingTimeInterval(90))
                if let matching { await matching.update(content) }
                else if UIApplication.shared.applicationState == .active { _ = try? Activity.request(attributes:attributes,content:content,pushType:nil) }
            } else {
                if let matching { await matching.update(using:state) }
                else if UIApplication.shared.applicationState == .active { _ = try? Activity.request(attributes:attributes,contentState:state,pushType:nil) }
            }
        }
    }

    private func publishWatch() {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated else { return }
        try? WCSession.default.updateApplicationContext(["snapshot":companionPayload])
    }
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        DispatchQueue.main.async { self.publishWatch() }
    }
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }
    func session(_ session: WCSession, didReceiveMessage message: [String:Any], replyHandler: @escaping ([String:Any]) -> Void) {
        guard let action=message["action"] as? String, let identity=message["identity"] as? String,
              let revision=message["revision"] as? String, let index=message["index"] as? Int,
              action.count < 32, identity.count < 100, revision.count < 100 else { replyHandler(["ok":false]); return }
        DispatchQueue.main.async {
            guard let channel = self.channel else { replyHandler(["ok":false]); return }
            channel.invokeMethod("companionCommand",arguments:["action":action,"identity":identity,"revision":revision,"index":index]) { value in
                replyHandler(value as? [String:Any] ?? ["ok":false])
            }
        }
    }
}
