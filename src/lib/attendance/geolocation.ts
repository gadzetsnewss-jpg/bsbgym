export const GATE_GPS_ACCURACY_WARN_METRES = 50;

export const GATE_GPS_POSITION_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  maximumAge: 0,
  timeout: 15000,
};

export interface GeolocationErrorLike {
  code?: number;
  message?: string;
}

export interface CapturedGateLocation {
  ok: true;
  latitude: string;
  longitude: string;
  accuracyM: number;
  isLowAccuracy: boolean;
}

export interface FailedGateLocation {
  ok: false;
  title: string;
  description: string;
}

export type GateLocationResult = CapturedGateLocation | FailedGateLocation;

export interface GeolocationEnv {
  isSecureContext?: boolean;
  geolocation?: Pick<Geolocation, "getCurrentPosition"> | null;
}

export function formatGeolocationError(err: GeolocationErrorLike): {
  title: string;
  description: string;
} {
  switch (err.code) {
    case 1:
      return {
        title: "Location Permission Denied",
        description:
          "Location access was denied. Allow location permission for this site in your browser settings and retry, or enter coordinates manually.",
      };
    case 2:
      return {
        title: "GPS Location Unavailable",
        description:
          "Unable to determine your GPS position. Ensure GPS / Location Services are turned on for this device and retry, or enter coordinates manually.",
      };
    case 3:
      return {
        title: "Location Request Timed Out",
        description:
          "High-accuracy GPS timed out before locking onto a position. Move near a window or outdoors and retry, or enter coordinates manually.",
      };
    default:
      return {
        title: "GPS Error",
        description:
          err.message?.trim() ||
          "Could not capture your GPS location. Please retry or enter coordinates manually.",
      };
  }
}

export function captureHighAccuracyLocation(
  env?: GeolocationEnv,
): Promise<GateLocationResult> {
  const isSecureContext =
    env?.isSecureContext !== undefined
      ? env.isSecureContext
      : typeof window !== "undefined"
        ? window.isSecureContext
        : false;

  if (!isSecureContext) {
    return Promise.resolve({
      ok: false,
      title: "HTTPS Required",
      description:
        "Browser geolocation is only supported over HTTPS (or localhost). Open this page via HTTPS or enter coordinates manually.",
    });
  }

  const geolocation =
    env?.geolocation !== undefined
      ? env.geolocation
      : typeof navigator !== "undefined"
        ? navigator.geolocation
        : null;

  if (!geolocation || typeof geolocation.getCurrentPosition !== "function") {
    return Promise.resolve({
      ok: false,
      title: "Geolocation Unavailable",
      description:
        "Browser geolocation is not supported on this device or browser. Enter coordinates manually.",
    });
  }

  return new Promise<GateLocationResult>((resolve) => {
    geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        if (
          !Number.isFinite(latitude) ||
          !Number.isFinite(longitude) ||
          !Number.isFinite(accuracy)
        ) {
          resolve({
            ok: false,
            title: "GPS Location Unavailable",
            description:
              "Received invalid GPS coordinates from the device. Please retry or enter coordinates manually.",
          });
          return;
        }

        const accuracyM = Math.round(accuracy);
        resolve({
          ok: true,
          latitude: latitude.toFixed(6),
          longitude: longitude.toFixed(6),
          accuracyM,
          isLowAccuracy: accuracy > GATE_GPS_ACCURACY_WARN_METRES,
        });
      },
      (err) => {
        const formatted = formatGeolocationError(err);
        resolve({
          ok: false,
          ...formatted,
        });
      },
      GATE_GPS_POSITION_OPTIONS,
    );
  });
}
