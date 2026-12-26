"use client";

/**
 * Web Push Provider
 * Replaces OneSignalProvider. Handles:
 * - Service Worker registration
 * - Push subscription (Web Push / VAPID)
 * - iOS PWA standalone detection
 * - In-app foreground notifications + sound
 * - Re-subscription on each app load (iOS reliability)
 */

import { useEffect, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { useSession } from "next-auth/react";
import { PushPermissionBanner } from "./PushPermissionBanner";
import { isTotemIOSAppUserAgent } from "@/lib/totem-ios-client";

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Convert base64url string to Uint8Array — required for applicationServerKey.
 * Base64url uses - and _ instead of + and /, and may lack padding.
 */
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

/**
 * Check if running as installed PWA (standalone mode).
 * On iOS, push only works in standalone mode.
 */
function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    (window.navigator as any).standalone === true ||
    window.matchMedia("(display-mode: standalone)").matches
  );
}

/**
 * Check if the current browser is iOS Safari (not Chrome iOS, not Android).
 */
function isIOSSafari(): boolean {
  if (typeof window === "undefined") return false;
  const ua = window.navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) && !(window as any).MSStream;
}

// ---------------------------------------------------------------------------
// In-app notification (shown when app is in foreground)
// ---------------------------------------------------------------------------

function showInAppNotification(title: string, body: string) {
  const existing = document.getElementById("webpush-inapp-notification");
  if (existing) existing.remove();

  const el = document.createElement("div");
  el.id = "webpush-inapp-notification";
  el.innerHTML = `
    <div style="
      position: fixed; top: 20px; right: 20px; left: 20px; max-width: 400px;
      margin: 0 auto; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white; padding: 16px 20px; border-radius: var(--radius-xl);
      box-shadow: 0 10px 40px rgba(0,0,0,0.3); z-index: 999999;
      animation: wpSlideDown 0.3s ease-out; cursor: pointer;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    ">
      <style>
        @keyframes wpSlideDown { from { transform: translateY(-100%); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
        @keyframes wpSlideUp { from { transform: translateY(0); opacity: 1; } to { transform: translateY(-100%); opacity: 0; } }
      </style>
      <div style="display: flex; align-items: flex-start; gap: 12px;">
        <div style="width:40px;height:40px;background:rgba(255,255,255,0.2);border-radius:var(--radius-control-sm);display:flex;align-items:center;justify-content:center;flex-shrink:0;"></div>
        <div style="flex:1;min-width:0;">
          <div data-notification-title style="font-weight:600;font-size:15px;margin-bottom:4px;"></div>
          <div data-notification-body style="font-size:14px;opacity:0.9;line-height:1.4;"></div>
        </div>
        <button style="background:rgba(255,255,255,0.2);border:none;color:white;width:24px;height:24px;border-radius:var(--radius-xs);cursor:pointer;font-size:14px;display:flex;align-items:center;justify-content:center;flex-shrink:0;" onclick="this.closest('#webpush-inapp-notification').remove()" aria-label="Cerrar">×</button>
      </div>
    </div>
  `;

  el.querySelector("[data-notification-title]")!.textContent = title;
  el.querySelector("[data-notification-body]")!.textContent = body;
  document.body.appendChild(el);

  setTimeout(() => {
    const notification = document.getElementById("webpush-inapp-notification");
    if (notification) {
      notification.style.animation = "wpSlideUp 0.3s ease-out forwards";
      setTimeout(() => notification.remove(), 300);
    }
  }, 5000);
}

function playNotificationSound() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 880;
    osc.type = "sine";
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.3);
  } catch {
    // Audio not available
  }
}

// ---------------------------------------------------------------------------
// Service Worker registration (separate from subscription)
// ---------------------------------------------------------------------------

async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  try {
    const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
    return reg;
  } catch (error) {
    console.error("[WebPush] SW registration failed:", error);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Subscribe logic — ONLY call when Notification.permission === "granted"
// ---------------------------------------------------------------------------

let subscriptionInFlight: Promise<boolean> | null = null;
function subscribeAndRegister(forceRenew = false): Promise<boolean> {
  if (!subscriptionInFlight) {
    subscriptionInFlight = performSubscription(forceRenew).finally(() => { subscriptionInFlight = null; });
  }
  return subscriptionInFlight;
}

export async function repairWebPushNotifications(): Promise<boolean> {
  if (typeof Notification === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) return false;
  // Called directly by the settings button, preserving Safari's user gesture.
  if (await Notification.requestPermission() !== "granted") return false;
  await subscriptionInFlight;
  return subscribeAndRegister(true);
}

async function performSubscription(forceRenew = false, mayRetry = true): Promise<boolean> {
  if (!VAPID_PUBLIC_KEY) {
    console.warn("[WebPush] NEXT_PUBLIC_VAPID_PUBLIC_KEY not set");
    return false;
  }

  try {
    const registration = await registerServiceWorker();
    if (!registration) return false;

    // Check existing subscription first (re-subscribe scenario)
    let subscription = await registration.pushManager.getSubscription();
    let existingSubscription = Boolean(subscription);
    // An existing OneSignal subscription may use another VAPID key. Reusing
    // it with Totem's private key is rejected by the push service (401/403).
    if (subscription) {
      const expected = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
      const previous = subscription.options.applicationServerKey;
      const bytes = previous ? new Uint8Array(previous) : null;
      if (forceRenew || !bytes || bytes.length !== expected.length || !expected.every((byte, index) => byte === bytes[index])) {
        const oldEndpoint = subscription.endpoint;
        if (!await subscription.unsubscribe()) return false;
        await fetch("/api/push/subscribe", {
          method: "DELETE", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: oldEndpoint }),
        });
        subscription = null;
        existingSubscription = false;
      }
    }

    // If no subscription, create one
    if (!subscription) {
      const applicationServerKey = urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as unknown as BufferSource;
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }

    if (!subscription) {
      console.error("[WebPush] Failed to get subscription");
      return false;
    }

    // Extract keys — browser returns them as base64url strings.
    // We store them as-is in the database. web-push accepts them directly.
    const rawKey = subscription.getKey("p256dh");
    const rawAuth = subscription.getKey("auth");

    if (!rawKey || !rawAuth) {
      console.error("[WebPush] Missing subscription keys");
      return false;
    }

    // Convert ArrayBuffer to base64url string for transport/storage
    const p256dh = btoa(String.fromCharCode(...new Uint8Array(rawKey)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const auth = btoa(String.fromCharCode(...new Uint8Array(rawAuth)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    // POST to backend
    const response = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: subscription.endpoint,
        keys: { p256dh, auth },
        existingSubscription,
      }),
    });

    if (response.status === 409 && mayRetry) {
      return performSubscription(true, false);
    }
    if (!response.ok) {
      console.error("[WebPush] Subscribe API failed:", response.status);
      return false;
    }

    console.log("[WebPush] Subscription registered successfully");
    return true;
  } catch (error) {
    console.error("[WebPush] subscribeAndRegister error:", error);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Provider Component
// ---------------------------------------------------------------------------

export function WebPushProvider({ children }: { children: React.ReactNode }) {
  const { data: session } = useSession();
  const isNativeIOSApp = isTotemIOSAppUserAgent();
  const [showBanner, setShowBanner] = useState(false);
  const [showInstallHint, setShowInstallHint] = useState(false);

  // On mount: check permission state, show banner or re-subscribe
  useEffect(() => {
    if (typeof window === "undefined") return;
    // La app nativa usa APNs. Nunca debe registrarse como Web Push ni mostrar
    // instrucciones de instalación de PWA dentro de su WKWebView.
    if (isNativeIOSApp) {
      setShowBanner(false);
      setShowInstallHint(false);
      return;
    }

    let mounted = true;

    async function init() {
      // On iOS non-standalone: show "Add to Home Screen" hint
      if (isIOSSafari() && !isStandalone()) {
        console.log("[WebPush] iOS non-standalone — showing install hint");
        if (mounted) setShowInstallHint(true);
        return;
      }

      // Check if push is supported
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
        console.log("[WebPush] Push not supported");
        return;
      }

      // Register SW early (always safe, no permission needed)
      await registerServiceWorker();
      if (!mounted) return;

      // Determine permission state
      const hasNotification = typeof Notification !== "undefined";
      const permission = hasNotification ? Notification.permission : "unknown";

      console.log("[WebPush] Permission state:", permission);

      if (permission === "granted") {
        // Already granted — re-subscribe
        await subscribeAndRegister();
      } else if (permission === "default" || permission === "unknown") {
        // "default" = not yet asked. "unknown" = Notification API not available yet (some mobile WebViews).
        // Always show banner — the click handler will check again before requesting permission.
        if (!localStorage.getItem("webpush-permission-dismissed-v1")) {
          if (mounted) setShowBanner(true);
        }
      }
      // "denied" — nothing we can do
    }

    init();

    return () => {
      mounted = false;
    };
  }, [isNativeIOSApp]);

  // Listen for messages from the service worker (foreground notifications)
  useEffect(() => {
    if (isNativeIOSApp) return;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;

    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === "PUSH_NOTIFICATION") {
        const { title, body } = event.data;
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        playNotificationSound();
        if (document.visibilityState === "visible") {
          showInAppNotification(title || "Nueva notificación", body || "");
        }
      }
    };

    navigator.serviceWorker.addEventListener("message", handleMessage);
    return () => navigator.serviceWorker.removeEventListener("message", handleMessage);
  }, [isNativeIOSApp]);

  // When session is available and permission granted, ensure subscription is linked to user
  useEffect(() => {
    if (isNativeIOSApp) return;
    if (!session?.user?.id) return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;

    // Re-subscribe to update userId association in DB
    subscribeAndRegister().catch((err) =>
      console.error("[WebPush] Re-subscribe after login failed:", err)
    );
  }, [isNativeIOSApp, session?.user?.id]);

  // CRITICAL for Safari: requestPermission() must be called synchronously
  // inside a click handler — no await before it.
  const handleEnableNotifications = useCallback(async (): Promise<boolean> => {
    try {
      // On some mobile WebViews, Notification might not be available at mount
      // but becomes available by the time the user clicks.
      if (typeof Notification === "undefined") {
        console.warn("[WebPush] Notification API not available on click");
        return false;
      }

      // Safari requires requestPermission() as the FIRST call in the click handler.
      const permission = await Notification.requestPermission();
      if (permission === "granted") {
        setShowBanner(false);
        const success = await subscribeAndRegister();
        return success;
      }
      if (permission === "denied") {
        setShowBanner(false);
      }
      return false;
    } catch (error) {
      console.error("[WebPush] Permission request failed:", error);
      return false;
    }
  }, []);

  // Render banners via portal into document.body to bypass any parent CSS clipping
  const bannerPortal =
    !isNativeIOSApp && showBanner && session?.user?.id && typeof document !== "undefined"
      ? createPortal(
          <PushPermissionBanner onEnable={handleEnableNotifications} />,
          document.body
        )
      : null;

  const installPortal =
    !isNativeIOSApp && showInstallHint && typeof document !== "undefined"
      ? createPortal(
          <div
            style={{
              position: "fixed",
              bottom: 0,
              left: 0,
              right: 0,
              zIndex: 2147483647, // max z-index
              padding: "12px",
              pointerEvents: "none",
            }}
          >
            <div style={{ maxWidth: "32rem", margin: "0 auto", pointerEvents: "auto" }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "12px",
                  borderRadius: "var(--radius-xl)",
                  border: "1px solid hsl(var(--border))",
                  background: "hsl(var(--background) / 0.95)",
                  padding: "12px 16px",
                  backdropFilter: "blur(8px)",
                  WebkitBackdropFilter: "blur(8px)",
                }}
              >
                <span style={{ fontSize: "24px" }}></span>
                <p style={{ flex: 1, fontSize: "14px", color: "hsl(var(--foreground))" }}>
                  Para recibir notificaciones, añade esta app a tu pantalla de inicio:{" "}
                  <strong>Compartir → Añadir a pantalla de inicio</strong>.
                </p>
                <button
                  onClick={() => {
                    localStorage.setItem("webpush-install-dismissed", "1");
                    setShowInstallHint(false);
                  }}
                  style={{
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    fontSize: "18px",
                    padding: "4px 8px",
                    color: "hsl(var(--muted-foreground))",
                  }}
                >
                  ×
                </button>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      {children}
      {bannerPortal}
      {installPortal}
    </>
  );
}
