'use client';

import { AdminView } from '@/components/admin/AdminView';

export default function MediaAdminRoute() {
  return <AdminView initialTab="catalog" initialSubtab="media" />;
}
