/**
 * Every interface icon, in one place. Pages import from here, never from Kubai.
 *
 * Which style is a matter of place, not a rule to apply everywhere. Where a
 * few icons are the destinations themselves — the cards on 我的, the tab bar —
 * they work like desktop icons and are `layered` (colour + motion): the colour
 * is how the eye finds one among a handful. Controls that do one job together,
 * like the composer's attach, microphone, send and stop, share one style so
 * they read as a set. Long lists such as the settings rows and menus stay
 * `line` in the text colour: a dozen hues down a list looks busy and says
 * nothing. `line` is also for direction and chrome (arrows, chevrons, close)
 * and for anything at 16 px or below, where layered fills turn to mud. When
 * the layered set has no match, `duotone` stands in, then `line`. The only
 * lucide names left below are the purposes, not a dependency.
 *
 * Colour groups map to `--icon-…` in styles.css; change a meaning's tone there
 * or move an icon to another group here, nowhere else. Orange (`live`) only
 * marks work that is running and can be stopped.
 *
 * Motion plays on the nearest `[data-kubai-trigger]` ancestor (or the direct
 * parent), so icon buttons and rows carry that attribute. Everything follows
 * the in-app motion switch (lib/motion.ts): with motion off the icons attach no trigger at all.
 * The Kubai runtime only knows the system preference and has no hook for ours.
 */
import { forwardRef } from 'react'
import { useIconTrigger } from '@/lib/motion'
import type { KubaiIconComponent, KubaiIconProps } from 'kubai-icons-react'
import * as Kubai from 'kubai-icons-react'
import * as Duo from 'kubai-icons-react/duotone'
import * as Line from 'kubai-icons-react/line'

export type IconComponent = KubaiIconComponent
export type IconProps = KubaiIconProps

type Group = 'chat' | 'lulu' | 'work' | 'money' | 'people' | 'time' | 'system' | 'danger' | 'live'

function tinted(Component: KubaiIconComponent, group: Group, badge = 'semantic'): KubaiIconComponent {
  const Icon = forwardRef<SVGSVGElement, KubaiIconProps>((props, ref) => (
    <Component ref={ref} trigger={useIconTrigger()} color={`var(--icon-${group})`} badgeColor={badge} {...props} />
  ))
  Icon.displayName = Component.displayName
  return Icon as KubaiIconComponent
}

/** Line shapes that still carry a meaning colour: used where solid fills get muddy. */
function stroked(Component: KubaiIconComponent, group: Group): KubaiIconComponent {
  const Icon = forwardRef<SVGSVGElement, KubaiIconProps>((props, ref) => (
    <Component ref={ref} trigger={useIconTrigger()} strokeWidth={1.75} color={`var(--icon-${group})`} {...props} />
  ))
  Icon.displayName = Component.displayName
  return Icon as KubaiIconComponent
}

/** Small controls: currentColor, lucide's 1.75 stroke, motion from the parent. */
function control(Component: KubaiIconComponent): KubaiIconComponent {
  const Icon = forwardRef<SVGSVGElement, KubaiIconProps>((props, ref) => (
    <Component ref={ref} trigger={useIconTrigger()} strokeWidth={1.75} {...props} />
  ))
  Icon.displayName = Component.displayName
  return Icon as KubaiIconComponent
}

/* ── Line controls ─────────────────────────────────────────────────────── */

export const ArrowLeft = /*#__PURE__*/ control(Line.ArrowLeft)
export const ArrowUpRight = /*#__PURE__*/ control(Line.ArrowUpRight)
export const ArrowDown = /*#__PURE__*/ control(Line.ArrowDown)
export const AtSign = /*#__PURE__*/ control(Line.AtSign)
export const ArrowRightToLine = /*#__PURE__*/ control(Line.ArrowRightToLine)
export const Check = /*#__PURE__*/ control(Line.Check)
export const ChevronDown = /*#__PURE__*/ control(Line.ChevronDown)
export const ChevronLeft = /*#__PURE__*/ control(Line.ChevronLeft)
export const ChevronUp = /*#__PURE__*/ control(Line.ChevronUp)
export const ChevronsDown = /*#__PURE__*/ control(Line.ChevronsDown)
export const ChevronsUp = /*#__PURE__*/ control(Line.ChevronsUp)
export const ChevronsUpDown = /*#__PURE__*/ control(Line.ChevronsUpDown)
export const Circle = /*#__PURE__*/ control(Line.Circle)
export const Copy = /*#__PURE__*/ control(Line.Copy)
export const ExternalLink = /*#__PURE__*/ control(Line.ExternalLink)
export const GripVertical = /*#__PURE__*/ control(Line.GripVertical)
export const Menu = /*#__PURE__*/ control(Line.Menu)
export const List = /*#__PURE__*/ control(Line.List)
export const Minus = /*#__PURE__*/ control(Line.Minus)
export const MoreHorizontal = /*#__PURE__*/ control(Line.MoreHorizontal)
export const PanelLeftClose = /*#__PURE__*/ control(Line.PanelLeftClose)
export const PanelLeftOpen = /*#__PURE__*/ control(Line.PanelLeftOpen)
export const PanelRightClose = /*#__PURE__*/ control(Line.PanelRightClose)
export const PanelRightOpen = /*#__PURE__*/ control(Line.PanelRightOpen)
export const Pause = /*#__PURE__*/ control(Line.Pause)
export const Play = /*#__PURE__*/ control(Line.Play)
export const Plus = /*#__PURE__*/ control(Line.Plus)
export const Radio = /*#__PURE__*/ control(Line.Radio)
export const RotateCcw = /*#__PURE__*/ control(Line.RotateCcw)
export const Save = /*#__PURE__*/ control(Line.Save)
export const SkipBack = /*#__PURE__*/ control(Line.SkipBack)
export const SkipForward = /*#__PURE__*/ control(Line.SkipForward)
export const Square = /*#__PURE__*/ control(Line.Square)
export const X = /*#__PURE__*/ control(Line.X)

/* ── Chat: messages, notifications, mail, broadcasts ───────────────────── */

export const BellOff = /*#__PURE__*/ tinted(Kubai.BellOff, 'chat')
export const BellRing = /*#__PURE__*/ tinted(Kubai.BellRing, 'chat')
/** 16 px and below; no duotone. */
export const Brain = /*#__PURE__*/ control(Line.Brain)
/** 20 px settings rows; the 16 px control above stays a line. */
export const BrainTinted = /*#__PURE__*/ tinted(Kubai.Brain, 'chat')
/** No layered double check; the line set has one. */
export const CheckCheck = /*#__PURE__*/ control(Line.CheckCheck)
export const Mail = /*#__PURE__*/ tinted(Kubai.Mail, 'chat')
export const Megaphone = /*#__PURE__*/ tinted(Kubai.Megaphone, 'chat')
export const MessageCircle = /*#__PURE__*/ tinted(Kubai.MessageCircle, 'chat')
export const MessageSquarePlus = /*#__PURE__*/ tinted(Duo.MessageSquarePlus, 'chat')
export const MessageSquarePlusLine = /*#__PURE__*/ control(Line.MessageSquarePlus)
export const Mic = /*#__PURE__*/ tinted(Kubai.Mic, 'chat')
/** 16 px and below, inside chips and captions. */
export const Paperclip = /*#__PURE__*/ control(Line.Paperclip)
export const PaperclipTinted = /*#__PURE__*/ tinted(Kubai.Paperclip, 'chat')
export const Send = /*#__PURE__*/ tinted(Kubai.Send, 'chat')
/** Ends a recording or a running turn. */
export const Stop = /*#__PURE__*/ tinted(Kubai.Stop, 'live')
/* ── Lulu: pets, gifts, blind boxes, activities, stars, tickets ────────── */

/** 噜噜设置：用噜噜的爪印，不再用机器人。 */
export const Bot = /*#__PURE__*/ tinted(Duo.Paw, 'lulu')
/** The group bar's switch for the lulus in it, beside the layered settings gear. */
export const PauseLulus = /*#__PURE__*/ tinted(Kubai.Pause, 'lulu')
export const ResumeLulus = /*#__PURE__*/ tinted(Kubai.Play, 'lulu')

export const Flask = /*#__PURE__*/ tinted(Duo.Flask, 'lulu')
export const Cat = /*#__PURE__*/ tinted(Kubai.Cat, 'lulu')
export const Gift = /*#__PURE__*/ tinted(Duo.Gift, 'lulu')
export const Hammer = /*#__PURE__*/ tinted(Kubai.Hammer, 'lulu')
export const Sparkles = /*#__PURE__*/ tinted(Kubai.Sparkles, 'lulu')
export const Star = /*#__PURE__*/ stroked(Line.Star, 'lulu')
export const Ticket = /*#__PURE__*/ tinted(Kubai.Ticket, 'lulu')

/* ── Work: pages, files, projects, folders, presentations, code ────────── */

export const Briefcase = /*#__PURE__*/ tinted(Kubai.Briefcase, 'work')
export const BookmarkPlus = /*#__PURE__*/ tinted(Kubai.BookmarkPlus, 'work')
export const ChartBar = /*#__PURE__*/ tinted(Kubai.ChartBar, 'work')
export const Code = /*#__PURE__*/ tinted(Kubai.Code, 'work')
export const Download = /*#__PURE__*/ tinted(Kubai.Download, 'work')
export const Eye = /*#__PURE__*/ stroked(Line.Eye, 'work')
export const EyeLine = /*#__PURE__*/ control(Line.Eye)
export const EyeOffLine = /*#__PURE__*/ control(Line.EyeOff)
export const File = /*#__PURE__*/ tinted(Duo.File, 'work')
export const FileArchive = /*#__PURE__*/ tinted(Duo.FileArchive, 'work')
export const FileChart = /*#__PURE__*/ tinted(Duo.FileChart, 'work')
export const FileCode = /*#__PURE__*/ tinted(Duo.FileCode, 'work')
export const FileImage = /*#__PURE__*/ tinted(Duo.FileImage, 'work')
export const FilePlus = /*#__PURE__*/ tinted(Duo.FilePlus, 'work')
export const FileSpreadsheet = /*#__PURE__*/ tinted(Duo.FileSpreadsheet, 'work')
export const Folder = /*#__PURE__*/ tinted(Duo.Folder, 'work')
export const FolderPlus = /*#__PURE__*/ tinted(Duo.FolderPlus, 'work')
export const ListTodo = /*#__PURE__*/ tinted(Duo.ListTodo, 'work')
/** Only the line set has a video list. */
export const ListVideo = /*#__PURE__*/ control(Line.ListVideo)
export const Languages = /*#__PURE__*/ tinted(Kubai.Languages, 'work')
export const MonitorPlay = /*#__PURE__*/ tinted(Duo.MonitorPlay, 'work')
export const Presentation = /*#__PURE__*/ tinted(Kubai.Presentation, 'work')
export const Table = /*#__PURE__*/ tinted(Kubai.Table, 'work')
export const Share = /*#__PURE__*/ tinted(Kubai.Share, 'work')
export const ShareLine = /*#__PURE__*/ control(Line.Share)
/** Two-tone stands in for the missing layered upload. */
export const Upload = /*#__PURE__*/ tinted(Duo.Upload, 'work')
/** Two-tone: the layered crosshair is missing and it reads at 14 px. */
export const Crosshair = /*#__PURE__*/ tinted(Duo.Crosshair, 'work')

/* ── Money: points, shop, tags, trades ─────────────────────────────────── */

export const ArrowLeftRight = /*#__PURE__*/ tinted(Duo.ArrowLeftRight, 'money')
export const Coins = /*#__PURE__*/ tinted(Kubai.Coins, 'money')
export const Tag = /*#__PURE__*/ tinted(Kubai.Tag, 'money')

/* ── People: people, friends, cards, accounts ──────────────────────────── */

export const Contact = /*#__PURE__*/ tinted(Duo.Contact, 'people')
export const IdCard = /*#__PURE__*/ tinted(Duo.IdCard, 'people')
export const LogIn = /*#__PURE__*/ tinted(Kubai.LogIn, 'people')
export const LogOut = /*#__PURE__*/ tinted(Kubai.LogOut, 'people')
export const UserPlus = /*#__PURE__*/ tinted(Kubai.UserPlus, 'people')
export const UserRound = /*#__PURE__*/ tinted(Kubai.UserRound, 'people')
export const UserRoundPlus = /*#__PURE__*/ tinted(Kubai.UserRoundPlus, 'people')
/* ── Time: dates, clocks, history ─────────────────────────────────────── */

export const CalendarCheck = /*#__PURE__*/ tinted(Kubai.CalendarCheck, 'time')
export const CalendarOff = /*#__PURE__*/ tinted(Kubai.CalendarX, 'time')
export const CircleDashed = /*#__PURE__*/ control(Line.CircleDashed)
export const Clock = /*#__PURE__*/ stroked(Line.Clock, 'time')
export const History = /*#__PURE__*/ tinted(Duo.History, 'time')

/* ── System: settings, security, servers, connectors, tools, keys ──────── */

export const Archive = /*#__PURE__*/ tinted(Kubai.Archive, 'system')
export const ArchiveUp = /*#__PURE__*/ tinted(Kubai.ArchiveUp, 'system')
/** 16 px and below; no duotone. */
export const Hand = /*#__PURE__*/ control(Line.Hand)
export const KeyRound = /*#__PURE__*/ tinted(Kubai.KeyRound, 'system')
export const Link = /*#__PURE__*/ tinted(Kubai.Link, 'system')
export const LinkOff = /*#__PURE__*/ tinted(Kubai.LinkOff, 'system')
/** 16 px and below, so it stays a line symbol. */
export const Lock = /*#__PURE__*/ control(Line.Lock)
export const LockKeyhole = /*#__PURE__*/ tinted(Kubai.LockKeyhole, 'system')
export const Monitor = /*#__PURE__*/ tinted(Kubai.Monitor, 'system')
export const Moon = /*#__PURE__*/ tinted(Kubai.Moon, 'system')
export const Pin = /*#__PURE__*/ tinted(Kubai.Pin, 'system')
export const PinOff = /*#__PURE__*/ tinted(Kubai.PinOff, 'system')
export const PlugBolt = /*#__PURE__*/ tinted(Kubai.PlugBolt, 'system')
export const Server = /*#__PURE__*/ stroked(Line.Server, 'system')
export const ShieldCheck = /*#__PURE__*/ control(Line.ShieldCheck)
/** No layered shield question; the line set has one. */
export const ShieldQuestionMark = /*#__PURE__*/ control(Line.ShieldQuestionMark)
export const Sliders = /*#__PURE__*/ tinted(Kubai.Sliders, 'system')
export const Sun = /*#__PURE__*/ tinted(Kubai.Sun, 'system')

/* ── Danger: delete, block, warning ────────────────────────────────────── */

export const Ban = /*#__PURE__*/ tinted(Kubai.Ban, 'danger')
export const ImageOff = /*#__PURE__*/ tinted(Duo.ImageOff, 'danger')
export const ShieldX = /*#__PURE__*/ stroked(Line.ShieldX, 'danger')
export const Trash = /*#__PURE__*/ tinted(Kubai.Trash, 'danger')


/* ── List rows: one weight, the text colour, no per-purpose hue ────────── */

export const GlobeRow = /*#__PURE__*/ control(Line.Globe)
export const FoldersRow = /*#__PURE__*/ control(Line.Folders)
export const ListTodoRow = /*#__PURE__*/ control(Line.ListTodo)
export const PinRow = /*#__PURE__*/ control(Line.Pin)
export const CalendarClockRow = /*#__PURE__*/ control(Line.CalendarClock)
export const PawRow = /*#__PURE__*/ control(Line.Paw)
export const PlugRow = /*#__PURE__*/ control(Line.Plug)
export const GiftRow = /*#__PURE__*/ control(Line.Gift)
export const SettingsRow = /*#__PURE__*/ control(Line.Settings)
export const DownloadRow = /*#__PURE__*/ control(Line.Download)
export const BookOpenRow = /*#__PURE__*/ control(Line.BookOpen)
export const ShieldRow = /*#__PURE__*/ control(Line.Shield)
export const UsersRow = /*#__PURE__*/ control(Line.Users)
export const ThumbsUpRow = /*#__PURE__*/ control(Line.ThumbsUp)
export const MessageSquareRow = /*#__PURE__*/ control(Line.MessageSquare)
export const FlagRow = /*#__PURE__*/ control(Line.Flag)
export const VoteRow = /*#__PURE__*/ control(Line.Vote)
export const LogOutRow = /*#__PURE__*/ control(Line.LogOut)
export const IdCardRow = /*#__PURE__*/ control(Line.IdBadge)
export const BrainRow = /*#__PURE__*/ control(Line.Brain)
export const ChartBarRow = /*#__PURE__*/ control(Line.ChartBar)
export const BellRow = /*#__PURE__*/ control(Line.Bell)
export const MoonRow = /*#__PURE__*/ control(Line.Moon)
export const MonitorRow = /*#__PURE__*/ control(Line.Monitor)
export const SlidersRow = /*#__PURE__*/ control(Line.Sliders)
export const CpuRow = /*#__PURE__*/ control(Line.Cpu)
/* What a step did, at 14 px in the status capsule and the process lines. */
export const FileTextRow = /*#__PURE__*/ control(Line.FileText)
export const PencilRow = /*#__PURE__*/ control(Line.Pencil)
export const MessageSquareQuoteRow = /*#__PURE__*/ control(Line.MessageSquareQuote)
export const ImageRow = /*#__PURE__*/ control(Line.Image)
export const VideoRow = /*#__PURE__*/ control(Line.Video)
export const PuzzleRow = /*#__PURE__*/ control(Line.Puzzle)
export const ListChecksRow = /*#__PURE__*/ control(Line.ListChecks)
export const WrenchRow = /*#__PURE__*/ control(Line.Wrench)
// Entry-critical icons stay in icons-core; re-export so route code keeps one import.
export {
  AppWindow,
  Camera,
  Cpu,
  Pencil,
  FileSearch,
  FileText,
  FolderOpen,
  Globe,
  Keyboard,
  LayoutTemplate,
  ListChecks,
  MessageCircleQuestion,
  MousePointerClick,
  Package,
  Rocket,
  Search,
  Smartphone,
  SquareTerminal,
  Wrench,
  ArrowRight,
  ChevronRight,
  RotateCw,
  LoaderCircle,
  CircleAlert,
  CircleCheck,
  Info,
  OctagonX,
  TriangleAlert,
  Bell,
  BookOpen,
  CalendarClock,
  Folders,
  Paw,
  Plug,
  Settings,
  Shield,
  Users,
  MessagesSquare,
  FourTiles,
  Scale,
  Scroll,
} from './icons-core'
