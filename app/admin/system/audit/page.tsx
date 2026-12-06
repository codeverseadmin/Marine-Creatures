'use client';

import { AdminView } from '@/components/admin/AdminView';

export default function SystemAuditAdminRoute() {
  return <AdminView initialTab="system" initialSubtab="audit" />;
}
