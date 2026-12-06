/**
 * Every interface icon, in one place. Pages import from here, never from Kubai.
 *
 * Layers: meaningful icons are `layered` (colour + motion, tone from a group
 * below); small control symbols are `line` and inherit the text colour. When
 * the layered set has no match, `duotone` stands in, then `line`. The only
 * lucide names left below are the purposes, not a dependency.
 *
 * Colour groups map to `--icon-…` in styles.css; change a meaning's tone there
 * or move an icon to another group here, nowhere else. Orange is not used.
 *
 * Motion plays on the nearest `[data-kubai-trigger]` ancestor (or the direct
 * parent), so icon buttons and rows carry that attribute. Everything follows
 * `prefers-reduced-motion` through the Kubai runtime.
 */
import { forwardRef } from 'react'
import type { KubaiIconComponent, KubaiIconProps } from 'kubai-icons-react'
import * as Kubai from 'kubai-icons-react'
import * as Duo from 'kubai-icons-react/duotone'
import * as Line from 'kubai-icons-react/line'

export type IconComponent = KubaiIconComponent
export type IconProps = KubaiIconProps

type Group = 'chat' | 'lulu' | 'work' | 'money' | 'people' | 'time' | 'system' | 'danger'

function tinted(Component: KubaiIconComponent, group: Group, badge = 'semantic'): KubaiIconComponent {
  const Icon = forwardRef<SVGSVGElement, KubaiIconProps>((props, ref) => (
    <Component ref={ref} trigger="parent" color={`var(--icon-${group})`} badgeColor={badge} {...props} />
  ))
  Icon.displayName = Component.displayName
  return Icon as KubaiIconComponent
}

/** Line shapes that still carry a meaning colour: used where solid fills get muddy. */
function stroked(Component: KubaiIconComponent, group: Group): KubaiIconComponent {
  const Icon = forwardRef<SVGSVGElement, KubaiIconProps>((props, ref) => (
    <Component ref={ref} trigger="parent" strokeWidth={1.75} color={`var(--icon-${group})`} {...props} />
  ))
  Icon.displayName = Component.displayName
  return Icon as KubaiIconComponent
}

/** Small controls: currentColor, lucide's 1.75 stroke, motion from the parent. */
function control(Component: KubaiIconComponent): KubaiIconComponent {
  const Icon = forwardRef<SVGSVGElement, KubaiIconProps>((props, ref) => (
    <Component ref={ref} trigger="parent" strokeWidth={1.75} {...props} />
  ))
  Icon.displayName = Component.displayName
  return Icon as KubaiIconComponent
}

/* ── Line controls ─────────────────────────────────────────────────────── */

export const ArrowLeft = control(Line.ArrowLeft)
export const ArrowRight = control(Line.ArrowRight)
export const ArrowUpRight = control(Line.ArrowUpRight)
export const ArrowDown = control(Line.ArrowDown)
export const ArrowRightToLine = control(Line.ArrowRightToLine)
export const Check = control(Line.Check)
export const ChevronDown = control(Line.ChevronDown)
export const ChevronLeft = control(Line.ChevronLeft)
export const ChevronRight = control(Line.ChevronRight)
export const ChevronUp = control(Line.ChevronUp)
export const ChevronsDown = control(Line.ChevronsDown)
export const ChevronsUp = control(Line.ChevronsUp)
export const ChevronsUpDown = control(Line.ChevronsUpDown)
export const Circle = control(Line.Circle)
export const Copy = control(Line.Copy)
export const ExternalLink = control(Line.ExternalLink)
export const GripVertical = control(Line.GripVertical)
export const LoaderCircle = control(Line.LoaderCircle)
export const Menu = control(Line.Menu)
export const Minus = control(Line.Minus)
export const MoreHorizontal = control(Line.MoreHorizontal)
export const PanelLeftClose = control(Line.PanelLeftClose)
export const PanelLeftOpen = control(Line.PanelLeftOpen)
export const PanelRightClose = control(Line.PanelRightClose)
export const PanelRightOpen = control(Line.PanelRightOpen)
export const Pause = control(Line.Pause)
export const Play = control(Line.Play)
export const Plus = control(Line.Plus)
export const Radio = control(Line.Radio)
export const RotateCcw = control(Line.RotateCcw)
/** Also stands in for lucide's RefreshCw. */
export const RotateCw = control(Line.RotateCw)
export const Save = control(Line.Save)
export const Search = control(Line.Search)
export const SkipBack = control(Line.SkipBack)
export const SkipForward = control(Line.SkipForward)
export const Square = control(Line.Square)
export const X = control(Line.X)

/* ── Chat: messages, notifications, mail, broadcasts ───────────────────── */

export const Bell = tinted(Kubai.Bell, 'chat')
export const BellOff = tinted(Kubai.BellOff, 'chat')
export const BellRing = tinted(Kubai.BellRing, 'chat')
/** 16 px and below; no duotone. */
export const Brain = control(Line.Brain)
/** 20 px settings rows; the 16 px control above stays a line. */
export const BrainTinted = tinted(Kubai.Brain, 'chat')
/** No layered double check; the line set has one. */
export const CheckCheck = control(Line.CheckCheck)
export const Mail = tinted(Kubai.Mail, 'chat')
export const Megaphone = tinted(Kubai.Megaphone, 'chat')
export const MessageCircle = tinted(Kubai.MessageCircle, 'chat')
export const MessageSquarePlus = tinted(Duo.MessageSquarePlus, 'chat')
export const MessagesSquare = tinted(Kubai.MessagesSquare, 'chat')
/** 16 px and below; no duotone. */
export const Paperclip = control(Line.Paperclip)
export const Send = tinted(Kubai.Send, 'chat')
/** No layered question bubble; the line set has one. */
export const MessageCircleQuestion = control(Line.MessageCircleQuestion)

/* ── Lulu: pets, gifts, blind boxes, activities, stars, tickets ────────── */

/** 噜噜设置：用噜噜的爪印，不再用机器人。 */
export const Bot = tinted(Duo.Paw, 'lulu')

export const Flask = tinted(Duo.Flask, 'lulu')
export const Cat = tinted(Kubai.Cat, 'lulu')
export const Gift = tinted(Duo.Gift, 'lulu')
export const Hammer = tinted(Kubai.Hammer, 'lulu')
export const Paw = tinted(Duo.Paw, 'lulu')
export const Sparkles = tinted(Kubai.Sparkles, 'lulu')
export const Star = stroked(Line.Star, 'lulu')
export const Ticket = tinted(Kubai.Ticket, 'lulu')

/* ── Work: pages, files, projects, folders, presentations, code ────────── */

export const AppWindow = tinted(Kubai.AppWindow, 'work')
export const Briefcase = tinted(Kubai.Briefcase, 'work')
export const Camera = tinted(Kubai.Camera, 'work')
export const BookmarkPlus = tinted(Kubai.BookmarkPlus, 'work')
export const ChartBar = tinted(Kubai.ChartBar, 'work')
export const Code = tinted(Kubai.Code, 'work')
export const Download = tinted(Kubai.Download, 'work')
export const Eye = stroked(Line.Eye, 'work')
export const File = tinted(Duo.File, 'work')
export const FileArchive = tinted(Duo.FileArchive, 'work')
export const FileChart = tinted(Duo.FileChart, 'work')
export const FileCode = tinted(Duo.FileCode, 'work')
export const FileImage = tinted(Duo.FileImage, 'work')
export const FilePlus = tinted(Duo.FilePlus, 'work')
export const FileSearch = tinted(Duo.FileSearch, 'work')
export const FileSpreadsheet = tinted(Duo.FileSpreadsheet, 'work')
export const FileText = tinted(Duo.FileText, 'work')
export const Folder = tinted(Duo.Folder, 'work')
export const FolderOpen = tinted(Duo.FolderOpen, 'work')
export const FolderPlus = tinted(Duo.FolderPlus, 'work')
export const Folders = tinted(Duo.Folders, 'work')
export const Globe = tinted(Kubai.Globe, 'work')
export const ListChecks = tinted(Kubai.ListChecks, 'work')
export const ListTodo = tinted(Duo.ListTodo, 'work')
/** Only the line set has a video list. */
export const ListVideo = control(Line.ListVideo)
export const Languages = tinted(Kubai.Languages, 'work')
export const LayoutTemplate = tinted(Duo.LayoutTemplate, 'work')
export const MonitorPlay = tinted(Duo.MonitorPlay, 'work')
export const Package = tinted(Kubai.Package, 'work')
export const Pencil = tinted(Kubai.Pencil, 'work')
export const Presentation = tinted(Kubai.Presentation, 'work')
export const Rocket = tinted(Kubai.Rocket, 'work')
export const Scale = tinted(Kubai.Scale, 'work')
/** The terminal only exists as a line icon. */
export const SquareTerminal = control(Line.SquareTerminal)
export const Table = tinted(Kubai.Table, 'work')
export const Share = tinted(Kubai.Share, 'work')
/** Two-tone stands in for the missing layered upload. */
export const Upload = tinted(Duo.Upload, 'work')
/** Two-tone: the layered crosshair is missing and it reads at 14 px. */
export const Crosshair = tinted(Duo.Crosshair, 'work')

/* ── Money: points, shop, tags, trades ─────────────────────────────────── */

export const ArrowLeftRight = tinted(Duo.ArrowLeftRight, 'money')
export const Coins = tinted(Kubai.Coins, 'money')
export const Scroll = tinted(Kubai.Scroll, 'money')
export const Tag = tinted(Kubai.Tag, 'money')

/* ── People: people, friends, cards, accounts ──────────────────────────── */

export const Contact = tinted(Duo.Contact, 'people')
export const IdCard = tinted(Duo.IdCard, 'people')
export const LogIn = tinted(Kubai.LogIn, 'people')
export const LogOut = tinted(Kubai.LogOut, 'people')
export const UserPlus = tinted(Kubai.UserPlus, 'people')
export const UserRound = tinted(Kubai.UserRound, 'people')
export const UserRoundPlus = tinted(Kubai.UserRoundPlus, 'people')
export const Users = tinted(Duo.Users, 'people')

/* ── Time: time, calendars, schedules, history ─────────────────────────── */

export const CalendarCheck = tinted(Kubai.CalendarCheck, 'time')
/** Calendar clock blobs at 16 px; the alarm clock line reads and keeps the meaning. */
export const CalendarClock = stroked(Line.AlarmClock, 'time')
export const CalendarOff = tinted(Kubai.CalendarX, 'time')
export const CircleCheck = tinted(Kubai.CircleCheck, 'time')
export const CircleDashed = control(Line.CircleDashed)
export const Clock = stroked(Line.Clock, 'time')
export const History = tinted(Duo.History, 'time')

/* ── System: settings, security, servers, connectors, tools, keys ──────── */

export const Archive = tinted(Kubai.Archive, 'system')
export const ArchiveUp = tinted(Kubai.ArchiveUp, 'system')
export const BookOpen = tinted(Kubai.BookOpen, 'system')
export const Cpu = tinted(Kubai.Cpu, 'system')
/** 16 px and below; no duotone. */
export const Hand = control(Line.Hand)
export const Info = tinted(Kubai.Info, 'system')
export const KeyRound = tinted(Kubai.KeyRound, 'system')
export const Keyboard = tinted(Kubai.Keyboard, 'system')
export const Link = tinted(Kubai.Link, 'system')
export const LinkOff = tinted(Kubai.LinkOff, 'system')
/** 16 px and below, so it stays a line symbol. */
export const Lock = control(Line.Lock)
export const Monitor = tinted(Kubai.Monitor, 'system')
export const Moon = tinted(Kubai.Moon, 'system')
export const MousePointerClick = stroked(Line.MousePointerClick, 'system')
export const Pin = tinted(Kubai.Pin, 'system')
export const PinOff = tinted(Kubai.PinOff, 'system')
export const Plug = tinted(Kubai.Plug, 'system')
export const PlugBolt = tinted(Kubai.PlugBolt, 'system')
export const Server = stroked(Line.Server, 'system')
export const Settings = tinted(Kubai.Settings, 'system')
export const Shield = tinted(Kubai.Shield, 'system')
/** 12–16 px; no duotone. */
export const ShieldCheck = control(Line.ShieldCheck)
/** No layered shield question; the line set has one. */
export const ShieldQuestionMark = control(Line.ShieldQuestionMark)
export const Sliders = tinted(Kubai.Sliders, 'system')
export const Sun = tinted(Kubai.Sun, 'system')
export const Smartphone = tinted(Kubai.Smartphone, 'system')
export const Wrench = tinted(Kubai.Wrench, 'system')

/* ── Danger: delete, block, warning ────────────────────────────────────── */

export const Ban = tinted(Kubai.Ban, 'danger')
export const CircleAlert = tinted(Kubai.CircleAlert, 'danger')
export const ImageOff = tinted(Duo.ImageOff, 'danger')
export const OctagonX = tinted(Duo.OctagonX, 'danger')
export const ShieldX = stroked(Line.ShieldX, 'danger')
export const Trash = tinted(Kubai.Trash, 'danger')
export const TriangleAlert = tinted(Kubai.TriangleAlert, 'danger')
