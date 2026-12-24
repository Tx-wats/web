'use client';

import { useAlertSyncAll } from '@/hooks/useAlertSyncAll';

/**
 * Mounts the alert sync loop for the whole app.
 * Renders nothing; exists so the root layout can start alert syncing
 * without pulling client-only hooks into the server layout.
 */
export default function AlertSyncRunner() {
  useAlertSyncAll();
  return null;
}
