/**
 * The handful of icons the shell, auth pages and toasts need before any route
 * chunk loads. Everything else stays in `icons.tsx`, out of the entry graph.
 * Same wrappers as there, imported from the package's per-icon modules.
 */
import { forwardRef } from 'react'
import { useIconTrigger } from '@/lib/motion'
import type { KubaiIconComponent, KubaiIconProps } from 'kubai-icons-react'

export type IconProps = KubaiIconProps
export type IconComponent = KubaiIconComponent

import ArrowRightIcon from 'kubai-icons-react/line/icons/arrow-right'
import ChevronRightIcon from 'kubai-icons-react/line/icons/chevron-right'
import RotateCwIcon from 'kubai-icons-react/line/icons/rotate-cw'
import CircleAlertIcon from 'kubai-icons-react/icons/circle-alert'
import CircleCheckIcon from 'kubai-icons-react/icons/circle-check'
import LoaderCircleIcon from 'kubai-icons-react/line/icons/loader-circle'
import InfoIcon from 'kubai-icons-react/icons/info'
import MailLineIcon from 'kubai-icons-react/line/icons/mail'
import OctagonXIcon from 'kubai-icons-react/duotone/icons/octagon-x'
import TriangleAlertIcon from 'kubai-icons-react/icons/triangle-alert'
import BellIcon from 'kubai-icons-react/icons/bell'
import BookOpenIcon from 'kubai-icons-react/icons/book-open'
import CalendarClockLineIcon from 'kubai-icons-react/line/icons/alarm-clock'
import FoldersIcon from 'kubai-icons-react/duotone/icons/folders'
import PawIcon from 'kubai-icons-react/duotone/icons/paw'
import PlugIcon from 'kubai-icons-react/icons/plug'
import SettingsIcon from 'kubai-icons-react/icons/settings'
import ShieldIcon from 'kubai-icons-react/icons/shield'
import UsersIcon from 'kubai-icons-react/duotone/icons/users'
import MessagesSquareIcon from 'kubai-icons-react/icons/messages-square'
import AppWindowIcon from 'kubai-icons-react/icons/app-window'
import CameraIcon from 'kubai-icons-react/icons/camera'
import CpuIcon from 'kubai-icons-react/icons/cpu'
import PencilIcon from 'kubai-icons-react/icons/pencil'
import FileSearchIcon from 'kubai-icons-react/duotone/icons/file-search'
import FileTextIcon from 'kubai-icons-react/duotone/icons/file-text'
import FolderOpenIcon from 'kubai-icons-react/duotone/icons/folder-open'
import GlobeIcon from 'kubai-icons-react/icons/globe'
import KeyboardIcon from 'kubai-icons-react/icons/keyboard'
import LayoutTemplateIcon from 'kubai-icons-react/duotone/icons/layout-template'
import ListChecksIcon from 'kubai-icons-react/icons/list-checks'
import MessageCircleQuestionIcon from 'kubai-icons-react/line/icons/message-circle-question'
import MousePointerClickIcon from 'kubai-icons-react/line/icons/mouse-pointer-click'
import PackageIcon from 'kubai-icons-react/icons/package'
import ScaleIcon from 'kubai-icons-react/icons/scale'
import ScrollIcon from 'kubai-icons-react/icons/scroll'
import RocketIcon from 'kubai-icons-react/icons/rocket'
import SearchIcon from 'kubai-icons-react/line/icons/search'
import SmartphoneIcon from 'kubai-icons-react/icons/smartphone'
import SquareTerminalIcon from 'kubai-icons-react/line/icons/square-terminal'
import WrenchIcon from 'kubai-icons-react/icons/wrench'
import CloudCheckIcon from 'kubai-icons-react/icons/cloud-check'
import CloudOffIcon from 'kubai-icons-react/icons/cloud-off'
import ServerAlertIcon from 'kubai-icons-react/icons/server-alert'
import SignalAlertIcon from 'kubai-icons-react/icons/signal-alert'
import WifiOffIcon from 'kubai-icons-react/icons/wifi-off'
import BlocksIcon from 'kubai-icons-react/icons/blocks'

type Group = 'chat' | 'lulu' | 'work' | 'money' | 'people' | 'time' | 'system' | 'danger' | 'live'

function tinted(Component: KubaiIconComponent, group: Group, badge = 'semantic'): KubaiIconComponent {
  const Icon = forwardRef<SVGSVGElement, KubaiIconProps>((props, ref) => (
    <Component ref={ref} trigger={useIconTrigger()} color={`var(--icon-${group})`} badgeColor={badge} {...props} />
  ))
  Icon.displayName = Component.displayName
  return Icon as KubaiIconComponent
}

function stroked(Component: KubaiIconComponent, group: Group): KubaiIconComponent {
  const Icon = forwardRef<SVGSVGElement, KubaiIconProps>((props, ref) => <Component ref={ref} trigger={useIconTrigger()} strokeWidth={1.75} color={`var(--icon-${group})`} {...props} />)
  Icon.displayName = Component.displayName
  return Icon as KubaiIconComponent
}

function control(Component: KubaiIconComponent): KubaiIconComponent {
  const Icon = forwardRef<SVGSVGElement, KubaiIconProps>((props, ref) => <Component ref={ref} trigger={useIconTrigger()} strokeWidth={1.75} {...props} />)
  Icon.displayName = Component.displayName
  return Icon as KubaiIconComponent
}

export const ArrowRight = control(ArrowRightIcon as KubaiIconComponent)
export const ChevronRight = control(ChevronRightIcon as KubaiIconComponent)
export const RotateCw = control(RotateCwIcon as KubaiIconComponent)
export const LoaderCircle = control(LoaderCircleIcon as KubaiIconComponent)
export const CircleAlert = tinted(CircleAlertIcon as KubaiIconComponent, 'danger')
export const CircleCheck = tinted(CircleCheckIcon as KubaiIconComponent, 'time')
export const Info = tinted(InfoIcon as KubaiIconComponent, 'system')
export const OctagonX = tinted(OctagonXIcon as KubaiIconComponent, 'danger')
export const TriangleAlert = tinted(TriangleAlertIcon as KubaiIconComponent, 'danger')

export const Bell = tinted(BellIcon as KubaiIconComponent, 'chat')
export const BookOpen = tinted(BookOpenIcon as KubaiIconComponent, 'system')
export const CalendarClock = stroked(CalendarClockLineIcon as KubaiIconComponent, 'time')
export const Folders = tinted(FoldersIcon as KubaiIconComponent, 'work')
export const Paw = tinted(PawIcon as KubaiIconComponent, 'lulu')
export const Plug = tinted(PlugIcon as KubaiIconComponent, 'system')
export const Settings = tinted(SettingsIcon as KubaiIconComponent, 'system')
export const Shield = tinted(ShieldIcon as KubaiIconComponent, 'system')
export const MailLine = control(MailLineIcon as KubaiIconComponent)
export const Users = tinted(UsersIcon as KubaiIconComponent, 'people')
export const Blocks = tinted(BlocksIcon as KubaiIconComponent, 'people')
export const MessagesSquare = tinted(MessagesSquareIcon as KubaiIconComponent, 'chat')

export const Scroll = tinted(ScrollIcon as KubaiIconComponent, 'money')
export const Scale = tinted(ScaleIcon as KubaiIconComponent, 'work')
export const AppWindow = tinted(AppWindowIcon as KubaiIconComponent, 'work')
export const Camera = tinted(CameraIcon as KubaiIconComponent, 'work')
export const Cpu = tinted(CpuIcon as KubaiIconComponent, 'system')
export const Pencil = tinted(PencilIcon as KubaiIconComponent, 'work')
export const FileSearch = tinted(FileSearchIcon as KubaiIconComponent, 'work')
export const FileText = tinted(FileTextIcon as KubaiIconComponent, 'work')
export const FolderOpen = tinted(FolderOpenIcon as KubaiIconComponent, 'work')
export const Globe = tinted(GlobeIcon as KubaiIconComponent, 'work')
export const Keyboard = tinted(KeyboardIcon as KubaiIconComponent, 'system')
export const LayoutTemplate = tinted(LayoutTemplateIcon as KubaiIconComponent, 'work')
export const ListChecks = tinted(ListChecksIcon as KubaiIconComponent, 'work')
export const MessageCircleQuestion = control(MessageCircleQuestionIcon as KubaiIconComponent)
export const MousePointerClick = stroked(MousePointerClickIcon as KubaiIconComponent, 'system')
export const Package = tinted(PackageIcon as KubaiIconComponent, 'work')
export const Rocket = tinted(RocketIcon as KubaiIconComponent, 'work')
export const Search = control(SearchIcon as KubaiIconComponent)
export const Smartphone = tinted(SmartphoneIcon as KubaiIconComponent, 'system')
export const SquareTerminal = control(SquareTerminalIcon as KubaiIconComponent)
export const Wrench = tinted(WrenchIcon as KubaiIconComponent, 'system')
// The link icon in the top bar: what is wrong, and that it is back.
export const CloudCheck = tinted(CloudCheckIcon as KubaiIconComponent, 'time')
export const CloudOff = tinted(CloudOffIcon as KubaiIconComponent, 'system')
export const ServerAlert = tinted(ServerAlertIcon as KubaiIconComponent, 'danger')
export const SignalAlert = tinted(SignalAlertIcon as KubaiIconComponent, 'system')
export const WifiOff = tinted(WifiOffIcon as KubaiIconComponent, 'system')

/** The cards tab: four tiles. Kubai's grid is three by three, which reads as a keypad at tab size. */
export const FourTiles = ({ className }: { className?: string }): React.JSX.Element => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden style={{ color: 'var(--icon-work)' }}>
    <rect x="3" y="3" width="8" height="8" rx="2.6" fill="currentColor" />
    <rect x="13" y="3" width="8" height="8" rx="2.6" fill="currentColor" opacity="0.55" />
    <rect x="3" y="13" width="8" height="8" rx="2.6" fill="currentColor" opacity="0.55" />
    <rect x="13" y="13" width="8" height="8" rx="2.6" fill="currentColor" />
  </svg>
)
