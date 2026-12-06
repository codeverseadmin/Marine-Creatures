'use client';

import { AdminView } from '@/components/admin/AdminView';

export default function SystemHealthAdminRoute() {
  return <AdminView initialTab="system" initialSubtab="health" />;
}
