import type { ReactNode } from 'react'

import { Spinner } from '@/components/ui/spinner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'

import { InlineError } from './frame'

/**
 * A short confirmation or one short input. The dialog stays open until the
 * request has gone through, so a refusal is read where the button was.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  confirm,
  onConfirm,
  busy,
  error,
  disabled,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  confirm: string
  onConfirm: () => void
  busy?: boolean
  error?: unknown
  disabled?: boolean
  children?: ReactNode
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-left">{children}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <InlineError error={error} /> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>再想想</AlertDialogCancel>
          <AlertDialogAction
            disabled={disabled || busy}
            onClick={(event) => {
              event.preventDefault()
              onConfirm()
            }}
          >
            {busy && <Spinner />} {confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
