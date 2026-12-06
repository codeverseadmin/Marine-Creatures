'use client';

import { AdminView } from '@/components/admin/AdminView';

export default function InventoryAdminRoute() {
  return <AdminView initialTab="catalog" initialSubtab="inventory" />;
}
