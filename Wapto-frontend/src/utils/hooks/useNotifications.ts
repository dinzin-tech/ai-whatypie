/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const PERMISSION_EVENT = "whatypie:notification-permission-changed";

const getLivePermission = (): NotificationPermission => {
  if (typeof window === "undefined" || !("Notification" in window)) return "default";
  return (window as any).Notification.permission;
};

export const useNotifications = () => {
  const [permission, setPermission] = useState<NotificationPermission>("default");
  const [isBlinking, setIsBlinking] = useState(false);
  const blinkingRef = useRef(false);
  const originalTitle = useRef<string>("");
  const blinkInterval = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const syncPermission = () => {
      setPermission(getLivePermission());
    };

    syncPermission();
    originalTitle.current = document.title;

    window.addEventListener("focus", syncPermission);
    document.addEventListener("visibilitychange", syncPermission);
    window.addEventListener(PERMISSION_EVENT, syncPermission);

    return () => {
      window.removeEventListener("focus", syncPermission);
      document.removeEventListener("visibilitychange", syncPermission);
      window.removeEventListener(PERMISSION_EVENT, syncPermission);
    };
  }, []);

  const requestPermission = useCallback(async () => {
    if (typeof window === "undefined" || !("Notification" in window)) return "default";
    const result = await (window as any).Notification.requestPermission();
    setPermission(result);
    window.dispatchEvent(new Event(PERMISSION_EVENT));
    return result;
  }, []);

  const sendNotification = useCallback((title: string, options?: NotificationOptions & { onClick?: () => void }) => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    if (getLivePermission() !== "granted") return;
    if (!document.hidden && document.hasFocus()) return;

    try {
      const notification = new (window as any).Notification(title, {
        icon: "/favicon.ico",
        ...options,
      });

      if (options?.onClick) {
        notification.onclick = () => {
          window.focus();
          options.onClick?.();
          notification.close();
        };
      }
    } catch (error) {
      console.error("Failed to send browser notification:", error);
    }
  }, []);

  const startBlinking = useCallback((messages: string[]) => {
    if (typeof document === "undefined" || (!document.hidden && document.hasFocus())) return;

    if (!blinkingRef.current) {
      originalTitle.current = document.title;
    }

    setIsBlinking(true);
    blinkingRef.current = true;
    if (blinkInterval.current) clearInterval(blinkInterval.current);

    let step = 0;
    const allMessages = [...messages];

    blinkInterval.current = setInterval(() => {
      document.title = allMessages[step % allMessages.length];
      step++;
    }, 2000);
  }, []);

  const stopBlinking = useCallback(() => {
    setIsBlinking(false);
    blinkingRef.current = false;
    if (blinkInterval.current) {
      clearInterval(blinkInterval.current);
      blinkInterval.current = null;
    }
    if (typeof document !== "undefined" && originalTitle.current) {
      document.title = originalTitle.current;
    }
  }, []);

  useEffect(() => {
    const handleFocus = () => stopBlinking();
    window.addEventListener("focus", handleFocus);
    return () => {
      window.removeEventListener("focus", handleFocus);
      if (blinkInterval.current) {
        clearInterval(blinkInterval.current);
        blinkInterval.current = null;
      }
    };
  }, [stopBlinking]);

  return {
    permission,
    isBlinking,
    requestPermission,
    sendNotification,
    startBlinking,
    stopBlinking,
    isSupported: typeof window !== "undefined" && "Notification" in window,
  };
};
