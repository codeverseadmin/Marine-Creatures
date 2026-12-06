'use client';

import { AdminView } from '@/components/admin/AdminView';

export default function SystemSecurityAdminRoute() {
  return <AdminView initialTab="system" initialSubtab="security" />;
}
