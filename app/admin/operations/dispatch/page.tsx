'use client';

import { AdminView } from '@/components/admin/AdminView';

export default function DispatchAdminRoute() {
  return <AdminView initialTab="operations" initialSubtab="dispatch" />;
}
