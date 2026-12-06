'use client';

import { AdminView } from '@/components/admin/AdminView';

export default function CustomersAdminRoute() {
  return <AdminView initialTab="sales" initialSubtab="customers" />;
}
