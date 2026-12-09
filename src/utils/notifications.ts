import type { Soul } from '../types/soul';
import { isWithinQuietHours } from './memoryEngine';

export interface SoulNotificationPayload {
  title: string;
  body: string;
  icon: string;
  badge: string;
  tag: string;
  data: {
    soulId: string;
    url: string;
    messageId?: string;
  };
}

export function buildSoulNotificationPayload(params: {
  soul: Pick<Soul, 'id' | 'name' | 'avatarUrl'>;
  previewText: string;
  messageId?: string;
}): SoulNotificationPayload {
  const cleanPreview = params.previewText.replace(/\s+/g, ' ').trim();
  const body = cleanPreview.length > 140 ? `${cleanPreview.slice(0, 137)}...` : cleanPreview || 'Sent you a text';
  const icon =
    params.soul.avatarUrl && !params.soul.avatarUrl.startsWith('data:video/')
      ? params.soul.avatarUrl
      : '/pwa-192x192.png';

  return {
    title: params.soul.name,
    body,
    icon,
    badge: '/pwa-192x192.png',
    tag: `soul-msg-${params.soul.id}`,
    data: {
      soulId: params.soul.id,
      url: `/?soulId=${encodeURIComponent(params.soul.id)}`,
      ...(params.messageId ? { messageId: params.messageId } : {}),
    },
  };
}

export function shouldDispatchOutreachNotification(params: {
  notificationsEnabled: boolean;
  permission: NotificationPermission | 'unsupported';
  quietStart: string;
  quietEnd: string;
  forceTest?: boolean;
  now?: Date;
}): boolean {
  if (params.permission !== 'granted') return false;
  if (!params.notificationsEnabled && !params.forceTest) return false;
  if (!params.forceTest && isWithinQuietHours(params.quietStart, params.quietEnd, params.now)) {
    return false;
  }
  return true;
}

export function getNotificationPermissionState(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return window.Notification.permission;
}

export async function requestBrowserNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (window.Notification.permission === 'granted') {
    return 'granted';
  }
  try {
    return await window.Notification.requestPermission();
  } catch {
    return window.Notification.permission;
  }
}

export async function dispatchSoulNotification(
  payload: SoulNotificationPayload,
  onFallbackClick?: (soulId: string) => void
): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return false;
  }
  if (window.Notification.permission !== 'granted') {
    return false;
  }

  try {
    if ('serviceWorker' in navigator) {
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
      ]);
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(payload.title, {
          body: payload.body,
          icon: payload.icon,
          badge: payload.badge,
          tag: payload.tag,
          renotify: true,
          data: payload.data,
        } as NotificationOptions);
        return true;
      }
    }
  } catch {
    // Fall back to direct Notification constructor if SW is unavailable in dev
  }

  try {
    const n = new window.Notification(payload.title, {
      body: payload.body,
      icon: payload.icon,
      tag: payload.tag,
    });
    n.onclick = () => {
      window.focus();
      onFallbackClick?.(payload.data.soulId);
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}
