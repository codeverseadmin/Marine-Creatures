'use client';

import { AdminView } from '@/components/admin/AdminView';

export default function OrdersAdminRoute() {
  return <AdminView initialTab="sales" initialSubtab="orders" />;
}
