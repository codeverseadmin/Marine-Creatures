'use client';

import { AdminView } from '@/components/admin/AdminView';

export default function SystemSettingsAdminRoute() {
  return <AdminView initialTab="system" initialSubtab="settings" />;
}
