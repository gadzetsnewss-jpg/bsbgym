import UIKit
import Capacitor

class FitForgeBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(GateAttendancePlugin())
    }
}
