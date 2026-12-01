import { describe, expect, it, vi } from "vitest";
import {
  captureHighAccuracyLocation,
  formatGeolocationError,
  GATE_GPS_ACCURACY_WARN_METRES,
  GATE_GPS_POSITION_OPTIONS,
} from "./geolocation";

describe("gate configuration GPS geolocation", () => {
  it("requests high-accuracy GPS with maximumAge: 0 and returns formatted coordinates", async () => {
    const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>(
      (success) => {
        success({
          coords: {
            latitude: 28.6139123,
            longitude: 77.2090456,
            accuracy: 14.4,
            altitude: null,
            altitudeAccuracy: null,
            heading: null,
            speed: null,
            toJSON: () => ({}),
          },
          timestamp: Date.now(),
          toJSON: () => ({}),
        });
      },
    );

    const result = await captureHighAccuracyLocation({
      isSecureContext: true,
      geolocation: { getCurrentPosition },
    });

    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(getCurrentPosition.mock.calls[0]?.[2]).toEqual(
      GATE_GPS_POSITION_OPTIONS,
    );
    expect(GATE_GPS_POSITION_OPTIONS).toEqual({
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 15000,
    });
    expect(result).toEqual({
      ok: true,
      latitude: "28.613912",
      longitude: "77.209046",
      accuracyM: 14,
      isLowAccuracy: false,
    });
  });

  it("flags low accuracy when accuracy exceeds 50 metres", async () => {
    const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>(
      (success) => {
        success({
          coords: {
            latitude: 19.076,
            longitude: 72.8777,
            accuracy: GATE_GPS_ACCURACY_WARN_METRES + 12,
            altitude: null,
            altitudeAccuracy: null,
            heading: null,
            speed: null,
            toJSON: () => ({}),
          },
          timestamp: Date.now(),
          toJSON: () => ({}),
        });
      },
    );

    const result = await captureHighAccuracyLocation({
      isSecureContext: true,
      geolocation: { getCurrentPosition },
    });

    expect(result).toEqual({
      ok: true,
      latitude: "19.076000",
      longitude: "72.877700",
      accuracyM: 62,
      isLowAccuracy: true,
    });
  });

  it("rejects non-HTTPS insecure contexts without calling geolocation", async () => {
    const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>();

    const result = await captureHighAccuracyLocation({
      isSecureContext: false,
      geolocation: { getCurrentPosition },
    });

    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      title: "HTTPS Required",
    });
  });

  it("rejects when browser geolocation is unavailable", async () => {
    const result = await captureHighAccuracyLocation({
      isSecureContext: true,
      geolocation: null,
    });

    expect(result).toMatchObject({
      ok: false,
      title: "Geolocation Unavailable",
    });
  });

  it("maps permission denied, unavailable, and timeout errors clearly", async () => {
    for (const [code, expectedTitle] of [
      [1, "Location Permission Denied"],
      [2, "GPS Location Unavailable"],
      [3, "Location Request Timed Out"],
    ] as const) {
      const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>(
        (_success, error) => {
          error?.({
            code,
            message: "browser error",
            PERMISSION_DENIED: 1,
            POSITION_UNAVAILABLE: 2,
            TIMEOUT: 3,
          });
        },
      );

      const result = await captureHighAccuracyLocation({
        isSecureContext: true,
        geolocation: { getCurrentPosition },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.title).toBe(expectedTitle);
        expect(result.description.length).toBeGreaterThan(20);
      }
    }

    expect(formatGeolocationError({ message: "Custom failure" })).toEqual({
      title: "GPS Error",
      description: "Custom failure",
    });
  });
});
