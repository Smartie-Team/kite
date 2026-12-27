//! Location from macOS itself, because web views on the Mac don't offer it.
//! Emits `location` events: `{ lat, lon, accuracy }` or `{ error: "DENIED" | "FAILED" }`.
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_core_location::{CLAuthorizationStatus, CLLocation, CLLocationManager, CLLocationManagerDelegate};
use objc2_foundation::{NSArray, NSError, NSObject, NSObjectProtocol};
use std::cell::RefCell;
use tauri::{AppHandle, Emitter};

#[derive(Clone, serde::Serialize)]
#[serde(untagged)]
enum Update {
    Found { lat: f64, lon: f64, accuracy: f64 },
    Failed { error: &'static str },
}

struct Ivars {
    app: AppHandle,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Ivars]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl CLLocationManagerDelegate for Delegate {
        #[unsafe(method(locationManagerDidChangeAuthorization:))]
        fn changed(&self, manager: &CLLocationManager) {
            self.start(manager);
        }

        #[unsafe(method(locationManager:didUpdateLocations:))]
        fn updated(&self, _manager: &CLLocationManager, locations: &NSArray<CLLocation>) {
            let Some(l) = locations.lastObject() else { return };
            let (at, accuracy) = unsafe { (l.coordinate(), l.horizontalAccuracy()) };
            if accuracy >= 0.0 {
                self.emit(Update::Found { lat: at.latitude, lon: at.longitude, accuracy });
            }
        }

        #[unsafe(method(locationManager:didFailWithError:))]
        fn failed(&self, _manager: &CLLocationManager, error: &NSError) {
            // kCLErrorDomain: 0 means still looking, 1 means denied.
            match error.code() {
                0 => {}
                1 => self.emit(Update::Failed { error: "DENIED" }),
                _ => self.emit(Update::Failed { error: "FAILED" }),
            }
        }
    }
);

impl Delegate {
    fn new(mtm: MainThreadMarker, app: AppHandle) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(Ivars { app });
        unsafe { msg_send![super(this), init] }
    }
    fn start(&self, manager: &CLLocationManager) {
        match unsafe { manager.authorizationStatus() } {
            CLAuthorizationStatus::NotDetermined => unsafe { manager.requestWhenInUseAuthorization() },
            CLAuthorizationStatus::Denied | CLAuthorizationStatus::Restricted => self.emit(Update::Failed { error: "DENIED" }),
            _ => unsafe { manager.startUpdatingLocation() },
        }
    }
    fn emit(&self, update: Update) {
        let _ = self.ivars().app.emit("location", update);
    }
}

thread_local! {
    static ACTIVE: RefCell<Option<(Retained<CLLocationManager>, Retained<Delegate>)>> = const { RefCell::new(None) };
}

#[tauri::command]
pub fn location_start(app: AppHandle) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else { return };
        ACTIVE.with_borrow_mut(|active| {
            // A second watcher waits for the next update of the running manager.
            if let Some((manager, delegate)) = active {
                delegate.start(manager);
                return;
            }
            let delegate = Delegate::new(mtm, handle);
            let manager = unsafe { CLLocationManager::new() };
            // Setting the delegate reports the current permission straight away.
            unsafe { manager.setDelegate(Some(ProtocolObject::from_ref(&*delegate))) };
            *active = Some((manager, delegate));
        });
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn location_stop(app: AppHandle) -> Result<(), String> {
    app.run_on_main_thread(|| {
        ACTIVE.with_borrow_mut(|active| {
            if let Some((manager, _)) = active.take() {
                unsafe { manager.stopUpdatingLocation() };
            }
        });
    })
    .map_err(|e| e.to_string())
}
