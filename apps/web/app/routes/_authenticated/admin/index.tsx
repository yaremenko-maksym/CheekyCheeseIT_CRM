import { createFileRoute, Navigate, redirect } from '@tanstack/react-router'
import { ByDevice, getDeviceClass } from '@/hooks/use-device-class'
import { AdminHub } from './components/AdminHub'

// Exact /admin: the list of sections on the phone; from 640 px the strip names them all, so the
// first one opens instead of an empty page.
export const Route = createFileRoute('/_authenticated/admin/')({
  beforeLoad: () => {
    if (getDeviceClass() !== 'mobile') throw redirect({ to: '/admin/contracts' })
  },
  component: AdminIndex,
})

function AdminIndex() {
  return (
    <ByDevice
      mobile={<AdminHub />}
      // A phone turned sideways while the list is open.
      desktop={<Navigate to="/admin/contracts" replace />}
    />
  )
}
