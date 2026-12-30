import { initializeApp, getApps } from "firebase/app";
import {
  getToken,
  initializeAppCheck,
  ReCaptchaV3Provider,
  type AppCheck
} from "firebase/app-check";
import { initializeAnalytics, isSupported, logEvent, type Analytics } from "firebase/analytics";
import { getAuth } from "firebase/auth";
import { getFirestore, initializeFirestore } from "firebase/firestore";
import { getFunctions } from "firebase/functions";
import { getStorage } from "firebase/storage";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID
};

const forceMockFirebase = import.meta.env.VITE_E2E_MOCK_FIREBASE === "true";
const appCheckSiteKey =
  typeof import.meta.env.VITE_FIREBASE_APP_CHECK_SITE_KEY === "string"
    ? import.meta.env.VITE_FIREBASE_APP_CHECK_SITE_KEY.trim()
    : "";
const appCheckDebugToken =
  typeof import.meta.env.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN === "string"
    ? import.meta.env.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN.trim()
    : "";
const hasConfig = Boolean(
  !import.meta.env.SSR &&
    !forceMockFirebase &&
    firebaseConfig.apiKey &&
    firebaseConfig.authDomain &&
    firebaseConfig.projectId
);

export const app = hasConfig
  ? getApps().length
    ? getApps()[0]
    : initializeApp(firebaseConfig)
  : null;

export const auth = app ? getAuth(app) : null;
// WebKit can buffer a live Listen stream until its first keepalive. Let each
// response finish as soon as the server sends data on those browsers.
const usesWebKit = typeof navigator !== "undefined" && navigator.vendor === "Apple Computer, Inc.";
export const db = !app
  ? null
  : usesWebKit
    ? initializeFirestore(app, { experimentalForceLongPolling: true })
    : getFirestore(app);
export const functions = app ? getFunctions(app) : null;
export const storage = app ? getStorage(app) : null;

type AppCheckDebugWindow = Window &
  typeof globalThis & {
    FIREBASE_APPCHECK_DEBUG_TOKEN?: string | boolean;
  };

let appCheckInstance: AppCheck | null = null;

if (app && typeof window !== "undefined" && appCheckSiteKey) {
  try {
    if (import.meta.env.DEV && appCheckDebugToken) {
      (window as AppCheckDebugWindow).FIREBASE_APPCHECK_DEBUG_TOKEN =
        appCheckDebugToken === "true" ? true : appCheckDebugToken;
    }

    appCheckInstance = initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(appCheckSiteKey),
      isTokenAutoRefreshEnabled: true
    });
  } catch (error) {
    console.warn("Firebase App Check initialization failed", error);
  }
}

export const appCheck = appCheckInstance;

let analyticsPromise: Promise<Analytics | null> | null = null;

function getAnalyticsInstance() {
  if (!app || typeof window === "undefined" || !firebaseConfig.measurementId) {
    return Promise.resolve<Analytics | null>(null);
  }

  if (!analyticsPromise) {
    analyticsPromise = isSupported()
      .then((supported) => (supported ? initializeAnalytics(app, { config: { send_page_view: false } }) : null))
      .catch(() => null);
  }

  return analyticsPromise;
}

export function trackPageView(path: string) {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }

  void getAnalyticsInstance().then((analytics) => {
    if (!analytics) return;
    try {
      logEvent(analytics, "page_view", {
        page_location: window.location.origin + path,
        page_referrer: document.referrer ? new URL(document.referrer).origin : "",
        page_path: path,
        page_title: document.title
      });
    } catch (error) {
      console.warn("Firebase page analytics failed", error);
    }
  }).catch((error) => console.warn("Firebase page analytics failed", error));
}

export function trackCustomEvent(
  name: string,
  params?: Record<string, string | number | boolean | undefined>
) {
  void getAnalyticsInstance().then((analytics) => {
    if (!analytics) return;
    try {
      logEvent(analytics, name, params);
    } catch (error) {
      console.warn("Firebase custom analytics failed", { name, error });
    }
  }).catch((error) => console.warn("Firebase custom analytics failed", { name, error }));
}

export async function getAppCheckTokenValue() {
  if (!appCheckInstance) {
    return null;
  }

  try {
    const result = await getToken(appCheckInstance, false);
    return result.token || null;
  } catch (error) {
    console.warn("Failed to resolve Firebase App Check token", error);
    return null;
  }
}
