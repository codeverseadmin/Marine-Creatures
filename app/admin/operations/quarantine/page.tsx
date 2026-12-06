'use client';

import { AdminView } from '@/components/admin/AdminView';

export default function QuarantineAdminRoute() {
  return <AdminView initialTab="operations" initialSubtab="quarantine" />;
}
