'use client';

import { AdminView } from '@/components/admin/AdminView';

export default function MaintenanceAdminRoute() {
  return <AdminView initialTab="operations" initialSubtab="maintenance" />;
}
