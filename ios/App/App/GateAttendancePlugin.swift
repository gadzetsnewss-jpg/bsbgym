import Foundation
import Capacitor
import CoreLocation
import CoreBluetooth
import Security

@objc(GateAttendancePlugin)
public class GateAttendancePlugin: CAPPlugin, CAPBridgedPlugin, CLLocationManagerDelegate, CBCentralManagerDelegate {
    public let identifier = "GateAttendancePlugin"
    public let jsName = "GateAttendancePlugin"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "checkPermissions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPermissions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configureMonitoring", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopMonitoring", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "flushOfflineQueue", returnType: CAPPluginReturnPromise)
    ]

    private let locationManager = CLLocationManager()
    private var centralManager: CBCentralManager?
    private var pendingExitWorkItem: DispatchWorkItem?

    private static let configDefaultsKey = "bsb_fitforge_gate_config_v1"
    private static let queueDefaultsKey = "bsb_fitforge_gate_queue_v1"
    private static let serverUrlDefaultsKey = "bsb_fitforge_gate_server_url_v1"
    private static let keychainService = "com.bsbfitforge.app.gate"
    private static let keychainAccount = "supabase_access_token"

    public override func load() {
        locationManager.delegate = self
        locationManager.allowsBackgroundLocationUpdates = true
        locationManager.pausesLocationUpdatesAutomatically = false

        // Device restart / background location relaunch recovery
        if let saved = UserDefaults.standard.dictionary(forKey: Self.configDefaultsKey) {
            registerRegions(from: saved)
            flushQueueInternal()
        }
    }

    @objc func checkPermissions(_ call: CAPPluginCall) {
        call.resolve(buildPermissionStatus())
    }

    @objc func requestPermissions(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.centralManager == nil {
                self.centralManager = CBCentralManager(delegate: self, queue: nil, options: [CBCentralManagerOptionShowPowerAlertKey: true])
            }
            let status = self.locationManager.authorizationStatus
            if status == .notDetermined {
                self.locationManager.requestWhenInUseAuthorization()
            } else if status == .authorizedWhenInUse {
                self.locationManager.requestAlwaysAuthorization()
            }
            call.resolve(self.buildPermissionStatus())
        }
    }

    @objc func configureMonitoring(_ call: CAPPluginCall) {
        let data = call.options as? [String: Any] ?? [:]
        if let serverUrl = data["serverUrl"] as? String, !serverUrl.isEmpty {
            UserDefaults.standard.set(serverUrl, forKey: Self.serverUrlDefaultsKey)
        }
        if let token = data["accessToken"] as? String, !token.isEmpty {
            saveTokenToKeychain(token)
        }

        // Persist non-secret gate config for background / restart recovery
        var sanitized = data
        sanitized.removeValue(forKey: "accessToken")
        UserDefaults.standard.set(sanitized, forKey: Self.configDefaultsKey)

        let active = registerRegions(from: sanitized)
        call.resolve(["active": active])
    }

    @objc func stopMonitoring(_ call: CAPPluginCall) {
        for region in locationManager.monitoredRegions {
            locationManager.stopMonitoring(for: region)
        }
        for constraint in locationManager.rangedBeaconConstraints {
            locationManager.stopRangingBeacons(satisfying: constraint)
        }
        pendingExitWorkItem?.cancel()
        UserDefaults.standard.removeObject(forKey: Self.configDefaultsKey)
        UserDefaults.standard.removeObject(forKey: Self.queueDefaultsKey)
        UserDefaults.standard.removeObject(forKey: "bsb_fitforge_gate_last_event_v1")
        deleteTokenFromKeychain()
        call.resolve()
    }

    @objc func flushOfflineQueue(_ call: CAPPluginCall) {
        flushQueueInternal { flushed in
            call.resolve(["flushed": flushed])
        }
    }

    // MARK: - CLLocationManagerDelegate

    public func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if manager.authorizationStatus == .authorizedWhenInUse {
            manager.requestAlwaysAuthorization()
        }
    }

    public func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) {
        pendingExitWorkItem?.cancel()
        guard let config = UserDefaults.standard.dictionary(forKey: Self.configDefaultsKey),
              let beacons = config["beacons"] as? [[String: Any]], !beacons.isEmpty else {
            dispatchEvent(eventType: "entry", beaconUuid: nil, major: nil, minor: nil, rssi: nil)
            return
        }

        for b in beacons {
            guard let active = b["isActive"] as? Bool, active,
                  let uuidStr = b["beaconUuid"] as? String,
                  let uuid = UUID(uuidString: uuidStr) else { continue }
            let constraint = CLBeaconIdentityConstraint(uuid: uuid)
            locationManager.startRangingBeacons(satisfying: constraint)
        }
    }

    public func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) {
        let config = UserDefaults.standard.dictionary(forKey: Self.configDefaultsKey)
        let gate = config?["gate"] as? [String: Any]
        let exitDwell = TimeInterval(gate?["exitDwellSeconds"] as? Int ?? 45)

        pendingExitWorkItem?.cancel()
        let item = DispatchWorkItem { [weak self] in
            self?.dispatchEvent(eventType: "exit", beaconUuid: nil, major: nil, minor: nil, rssi: nil)
        }
        pendingExitWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + exitDwell, execute: item)
    }

    public func locationManager(_ manager: CLLocationManager, didRange beacons: [CLBeacon], satisfying beaconConstraint: CLBeaconIdentityConstraint) {
        guard let config = UserDefaults.standard.dictionary(forKey: Self.configDefaultsKey),
              let registered = config["beacons"] as? [[String: Any]] else { return }

        for detected in beacons where detected.rssi != 0 {
            let uuidStr = detected.uuid.uuidString.lowercased()
            let major = detected.major.intValue
            let minor = detected.minor.intValue

            for b in registered {
                guard let active = b["isActive"] as? Bool, active,
                      let expectedUuid = (b["beaconUuid"] as? String)?.lowercased(),
                      expectedUuid == uuidStr else { continue }
                let rssiThreshold = b["rssiThreshold"] as? Int ?? -78
                let majorOk = (b["major"] as? Int) == nil || (b["major"] as? Int) == major
                let minorOk = (b["minor"] as? Int) == nil || (b["minor"] as? Int) == minor

                if majorOk && minorOk && detected.rssi >= rssiThreshold {
                    manager.stopRangingBeacons(satisfying: beaconConstraint)
                    dispatchEvent(eventType: "entry", beaconUuid: uuidStr, major: major, minor: minor, rssi: detected.rssi)
                    return
                }
            }
        }
    }

    // MARK: - CBCentralManagerDelegate

    public func centralManagerDidUpdateState(_ central: CBCentralManager) {
        // State inspected dynamically in buildPermissionStatus()
    }

    // MARK: - Helpers & Offline Queue

    @discardableResult
    private func registerRegions(from config: [String: Any]) -> Bool {
        let status = locationManager.authorizationStatus
        guard status == .authorizedAlways || status == .authorizedWhenInUse else { return false }
        guard let gate = config["gate"] as? [String: Any],
              let enabled = gate["autoAttendanceEnabled"] as? Bool, enabled,
              let lat = gate["latitude"] as? Double,
              let lng = gate["longitude"] as? Double else { return false }

        let radius = min(max(gate["geofenceRadiusM"] as? Double ?? 100.0, 25.0), 1000.0)
        let branchId = config["branchId"] as? String ?? "branch-gate"

        let region = CLCircularRegion(center: CLLocationCoordinate2D(latitude: lat, longitude: lng), radius: radius, identifier: branchId)
        region.notifyOnEntry = true
        region.notifyOnExit = true
        locationManager.startMonitoring(for: region)
        return true
    }

    private func dispatchEvent(eventType: String, beaconUuid: String?, major: Int?, minor: Int?, rssi: Int?) {
        let nowMs = Date().timeIntervalSince1970 * 1000.0
        if let last = UserDefaults.standard.dictionary(forKey: "bsb_fitforge_gate_last_event_v1"),
           let lastType = last["type"] as? String,
           let lastAt = last["atMs"] as? Double,
           lastType == eventType, (nowMs - lastAt) < 30_000.0 {
            return
        }
        UserDefaults.standard.set(["type": eventType, "atMs": nowMs], forKey: "bsb_fitforge_gate_last_event_v1")

        guard let config = UserDefaults.standard.dictionary(forKey: Self.configDefaultsKey),
              let orgId = config["organizationId"] as? String,
              let branchId = config["branchId"] as? String else { return }

        let gate = config["gate"] as? [String: Any]
        let role = config["actorRole"] as? String ?? "member"
        let loc = locationManager.location
        let dwell = eventType == "entry"
            ? (gate?["entryDwellSeconds"] as? Int ?? 15)
            : (gate?["exitDwellSeconds"] as? Int ?? 45)

        var payload: [String: Any] = [
            "organizationId": orgId,
            "branchId": branchId,
            "actorRole": role,
            "eventType": eventType,
            "idempotencyKey": "\(role)-\(eventType)-\(UUID().uuidString)",
            "latitude": loc?.coordinate.latitude ?? (gate?["latitude"] as? Double ?? 0.0),
            "longitude": loc?.coordinate.longitude ?? (gate?["longitude"] as? Double ?? 0.0),
            "gpsAccuracyM": loc?.horizontalAccuracy ?? 50.0,
            "dwellSeconds": dwell,
            "isTest": gate?["testMode"] as? Bool ?? false,
            "_queuedAtMs": nowMs,
            "_retryCount": 0
        ]
        if let beaconUuid = beaconUuid { payload["beaconUuid"] = beaconUuid }
        if let major = major { payload["beaconMajor"] = major }
        if let minor = minor { payload["beaconMinor"] = minor }
        if let rssi = rssi { payload["bleRssi"] = rssi }

        var queue = (UserDefaults.standard.array(forKey: Self.queueDefaultsKey) as? [[String: Any]]) ?? []
        if queue.count >= 50 { queue.removeFirst() }
        queue.append(payload)
        UserDefaults.standard.set(queue, forKey: Self.queueDefaultsKey)

        flushQueueInternal()
    }

    private func flushQueueInternal(completion: ((Int) -> Void)? = nil) {
        guard let serverUrl = UserDefaults.standard.string(forKey: Self.serverUrlDefaultsKey), !serverUrl.isEmpty,
              let token = readTokenFromKeychain(), !token.isEmpty,
              let endpoint = URL(string: serverUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/api/attendance/gate-event") else {
            completion?(0)
            return
        }

        let queue = (UserDefaults.standard.array(forKey: Self.queueDefaultsKey) as? [[String: Any]]) ?? []
        guard !queue.isEmpty else {
            completion?(0)
            return
        }

        let nowMs = Date().timeIntervalSince1970 * 1000.0
        let group = DispatchGroup()
        var remaining: [[String: Any]] = []
        var sentCount = 0
        var authRevoked = false
        let lock = NSLock()

        for item in queue {
            let queuedAt = item["_queuedAtMs"] as? Double ?? nowMs
            let retries = item["_retryCount"] as? Int ?? 0
            if (nowMs - queuedAt) > 900_000.0 || retries >= 5 {
                continue
            }
            var outbound = item
            outbound.removeValue(forKey: "_queuedAtMs")
            outbound.removeValue(forKey: "_retryCount")

            guard let body = try? JSONSerialization.data(withJSONObject: outbound) else { continue }
            var req = URLRequest(url: endpoint)
            req.httpMethod = "POST"
            req.timeoutInterval = 10
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            req.httpBody = body

            group.enter()
            URLSession.shared.dataTask(with: req) { _, response, _ in
                let code = (response as? HTTPURLResponse)?.statusCode ?? -1
                lock.lock()
                if code >= 200 && code < 300 {
                    sentCount += 1
                } else if code == 401 || code == 403 {
                    authRevoked = true
                } else if code != 400 && code != 413 {
                    var updated = item
                    updated["_retryCount"] = retries + 1
                    remaining.append(updated)
                }
                lock.unlock()
                group.leave()
            }.resume()
        }

        group.notify(queue: .main) {
            if authRevoked {
                self.deleteTokenFromKeychain()
                UserDefaults.standard.removeObject(forKey: Self.queueDefaultsKey)
            } else {
                UserDefaults.standard.set(remaining, forKey: Self.queueDefaultsKey)
            }
            completion?(sentCount)
        }
    }

    private func buildPermissionStatus() -> [String: String] {
        let locStatus = locationManager.authorizationStatus
        let location = (locStatus == .authorizedAlways || locStatus == .authorizedWhenInUse) ? "granted" : (locStatus == .denied || locStatus == .restricted ? "denied" : "prompt")
        let bgLocation = locStatus == .authorizedAlways ? "granted" : (locStatus == .denied || locStatus == .restricted ? "denied" : "prompt")

        let bleAuth = CBCentralManager.authorization
        let bluetooth: String
        switch bleAuth {
        case .allowedAlways: bluetooth = "granted"
        case .denied, .restricted: bluetooth = "denied"
        default: bluetooth = "prompt"
        }

        return [
            "location": location,
            "backgroundLocation": bgLocation,
            "bluetooth": bluetooth
        ]
    }

    private func saveTokenToKeychain(_ token: String) {
        guard let data = token.data(using: .utf8) else { return }
        deleteTokenFromKeychain()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.keychainService,
            kSecAttrAccount as String: Self.keychainAccount,
            kSecValueData as String: data
        ]
        SecItemAdd(query as CFDictionary, nil)
    }

    private func readTokenFromKeychain() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.keychainService,
            kSecAttrAccount as String: Self.keychainAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func deleteTokenFromKeychain() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.keychainService,
            kSecAttrAccount as String: Self.keychainAccount
        ]
        SecItemDelete(query as CFDictionary)
    }
}
