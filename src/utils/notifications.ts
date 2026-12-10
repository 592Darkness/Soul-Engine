import type { Soul } from '../types/soul.ts';
import { getSupabaseClient } from '../services/supabaseClient.ts';
import { isWithinQuietHours } from './memoryEngine.ts';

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

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

/**
 * Registers the browser's PushManager subscription with the active Service Worker
 * and persists it to Supabase (`public.push_subscriptions`) + `/api/push/subscribe`
 * so the 24/7 server heartbeat can deliver background push notifications.
 */
export async function registerPushSubscription(): Promise<boolean> {
  if (
    typeof window === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !('Notification' in window) ||
    window.Notification.permission !== 'granted'
  ) {
    return false;
  }

  try {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
    ]);
    if (!reg || !reg.pushManager) return false;

    let subscription = await reg.pushManager.getSubscription();
    if (!subscription) {
      const keyRes = await fetch('/api/push/vapid-public-key');
      if (!keyRes.ok) return false;
      const { publicKey } = (await keyRes.json()) as { publicKey?: string };
      if (!publicKey) return false;

      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }

    const subJson = subscription.toJSON();
    const endpoint = subJson.endpoint || subscription.endpoint;
    if (!endpoint) return false;

    const supabase = getSupabaseClient();
    const sessionRes = supabase ? await supabase.auth.getSession() : null;
    const session = sessionRes?.data?.session || null;
    if (!session?.access_token || !session.user?.id) {
      return true;
    }

    const apiResp = await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        subscription: subJson,
        userAgent: navigator.userAgent,
      }),
    }).catch(() => null);

    if (apiResp && apiResp.ok) {
      return true;
    }

    // Fallback: save directly via authenticated Supabase client (RLS allows own user_id)
    if (supabase) {
      await supabase.from('push_subscriptions').upsert(
        {
          id: `push-${session.user.id.slice(0, 8)}-${btoa(endpoint).slice(0, 16).replace(/[^a-zA-Z0-9]/g, '')}`,
          user_id: session.user.id,
          endpoint,
          subscription: subJson,
          user_agent: navigator.userAgent.slice(0, 240),
        },
        { onConflict: 'user_id,endpoint' }
      );
    }

    return true;
  } catch {
    return false;
  }
}

export async function unregisterPushSubscription(): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
    if (!reg || !reg.pushManager) return;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return;
    const endpoint = sub.endpoint;
    await sub.unsubscribe().catch(() => {});

    const supabase = getSupabaseClient();
    const sessionRes = supabase ? await supabase.auth.getSession() : null;
    const session = sessionRes?.data?.session || null;
    if (session?.access_token && endpoint) {
      await fetch('/api/push/unsubscribe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ endpoint }),
      }).catch(() => {});
    }
    if (supabase && session?.user?.id && endpoint) {
      await supabase
        .from('push_subscriptions')
        .delete()
        .eq('user_id', session.user.id)
        .eq('endpoint', endpoint);
    }
  } catch {
    // fail soft
  }
}
