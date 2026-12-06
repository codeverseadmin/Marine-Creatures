'use client';

import { AdminView } from '@/components/admin/AdminView';

export default function SystemBackupsAdminRoute() {
  return <AdminView initialTab="system" initialSubtab="backups" />;
}
