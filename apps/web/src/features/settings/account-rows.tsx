import { useState } from 'react'
import { toast } from 'sonner'

import { Download } from '@/components/icons'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { useLogout } from '@/features/auth/session'
import { installed, installHint, promptInstall, useInstallPrompt } from '@/lib/install'

/** Shown only where the browser can still put the app on the home screen or the dock. */
export function InstallRow() {
  const canPrompt = useInstallPrompt()
  const hint = installHint()
  if (!window.isSecureContext || installed() || (!canPrompt && hint === null)) return null
  const install = (): void => {
    if (canPrompt) void promptInstall()
    else toast(hint === 'mac' ? '在 Safari 的菜单栏里选“添加到程序坞”。' : '在 Safari 的分享里选“添加到主屏幕”。')
  }
  return (
    <button type="button" onClick={install} className="flex min-h-12 w-full items-center gap-3 rounded-xl border bg-card px-3 text-left text-sm transition-colors hover:bg-muted">
      <Download className="size-6 shrink-0" /> 安装到桌面
    </button>
  )
}

/** The way out sits last and asks once: a slip of the thumb must not sign anyone out. */
export function LogoutBar() {
  const logout = useLogout()
  const [asking, setAsking] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setAsking(true)} className="flex min-h-12 w-full items-center justify-center rounded-xl border bg-card text-sm text-destructive transition-colors hover:bg-muted">
        退出登录
      </button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>退出登录？</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction disabled={logout.isPending} onClick={() => logout.mutate()}>
              退出
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
