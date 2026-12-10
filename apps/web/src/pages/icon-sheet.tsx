import * as I from '@/components/icons'
import type { IconComponent } from '@/components/icons'

/** Temporary contact sheet for the R14 icon review. */

type Row = [string, IconComponent]

function Board({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <section className="mb-6">
      <h2 className="mb-2 font-mono text-xs text-muted-foreground">{title} · {rows.length}</h2>
      <div className="grid grid-cols-6 gap-1 sm:grid-cols-10">
        {rows.map(([name, Icon]) => (
          <div key={name} className="flex flex-col items-center gap-1 rounded border bg-card px-1 py-2">
            <Icon className="size-6" />
            <span className="w-full truncate text-center text-[9px] text-muted-foreground">{name}</span>
          </div>
        ))}
      </div>
    </section>
  )
}

const GROUPS: { title: string; rows: Row[] }[] = [
  { title: '--icon-chat', rows: [
        ['Bell', I.Bell],
        ['BellOff', I.BellOff],
        ['BellRing', I.BellRing],
        ['Mail', I.Mail],
        ['Megaphone', I.Megaphone],
        ['MessageCircle', I.MessageCircle],
        ['MessageSquarePlus', I.MessageSquarePlus],
        ['MessagesSquare', I.MessagesSquare],
        ['Mic', I.Mic],
        ['PaperclipTinted', I.PaperclipTinted],
        ['Send', I.Send],
  ] },
  { title: '--icon-live', rows: [
        ['Stop', I.Stop],
  ] },
  { title: '--icon-lulu', rows: [
        ['Bot', I.Bot],
        ['Flask', I.Flask],
        ['Gift', I.Gift],
        ['Hammer', I.Hammer],
        ['Paw', I.Paw],
        ['PauseLulus', I.PauseLulus],
        ['ResumeLulus', I.ResumeLulus],
        ['Sparkles', I.Sparkles],
        ['Star', I.Star],
        ['Ticket', I.Ticket],
  ] },
  { title: '--icon-work', rows: [
        ['AppWindow', I.AppWindow],
        ['Briefcase', I.Briefcase],
        ['Camera', I.Camera],
        ['BookmarkPlus', I.BookmarkPlus],
        ['ChartBar', I.ChartBar],
        ['Code', I.Code],
        ['Download', I.Download],
        ['Eye', I.Eye],
        ['File', I.File],
        ['FileArchive', I.FileArchive],
        ['FileChart', I.FileChart],
        ['FileCode', I.FileCode],
        ['FileImage', I.FileImage],
        ['FilePlus', I.FilePlus],
        ['FileSearch', I.FileSearch],
        ['FileSpreadsheet', I.FileSpreadsheet],
        ['FileText', I.FileText],
        ['Folder', I.Folder],
        ['FolderOpen', I.FolderOpen],
        ['FolderPlus', I.FolderPlus],
        ['Folders', I.Folders],
        ['Globe', I.Globe],
        ['ListChecks', I.ListChecks],
        ['ListTodo', I.ListTodo],
        ['Languages', I.Languages],
        ['LayoutTemplate', I.LayoutTemplate],
        ['MonitorPlay', I.MonitorPlay],
        ['Package', I.Package],
        ['Pencil', I.Pencil],
        ['Presentation', I.Presentation],
        ['Rocket', I.Rocket],
        ['Scale', I.Scale],
        ['Table', I.Table],
        ['Share', I.Share],
        ['Upload', I.Upload],
        ['Crosshair', I.Crosshair],
  ] },
  { title: '--icon-money', rows: [
        ['ArrowLeftRight', I.ArrowLeftRight],
        ['Coins', I.Coins],
        ['Scroll', I.Scroll],
        ['Tag', I.Tag],
  ] },
  { title: '--icon-people', rows: [
        ['Contact', I.Contact],
        ['IdCard', I.IdCard],
        ['LogIn', I.LogIn],
        ['LogOut', I.LogOut],
        ['UserPlus', I.UserPlus],
        ['UserRound', I.UserRound],
        ['UserRoundPlus', I.UserRoundPlus],
        ['Users', I.Users],
  ] },
  { title: '--icon-time', rows: [
        ['CalendarCheck', I.CalendarCheck],
        ['CalendarClock', I.CalendarClock],
        ['CalendarOff', I.CalendarOff],
        ['CircleCheck', I.CircleCheck],
        ['Clock', I.Clock],
        ['History', I.History],
  ] },
  { title: '--icon-system', rows: [
        ['Archive', I.Archive],
        ['ArchiveUp', I.ArchiveUp],
        ['BookOpen', I.BookOpen],
        ['Cpu', I.Cpu],
        ['Info', I.Info],
        ['KeyRound', I.KeyRound],
        ['Keyboard', I.Keyboard],
        ['Link', I.Link],
        ['LinkOff', I.LinkOff],
        ['Monitor', I.Monitor],
        ['Moon', I.Moon],
        ['MousePointerClick', I.MousePointerClick],
        ['Pin', I.Pin],
        ['PinOff', I.PinOff],
        ['Plug', I.Plug],
        ['PlugBolt', I.PlugBolt],
        ['Server', I.Server],
        ['Settings', I.Settings],
        ['Shield', I.Shield],
        ['Sliders', I.Sliders],
        ['Sun', I.Sun],
        ['Smartphone', I.Smartphone],
        ['Wrench', I.Wrench],
  ] },
  { title: '--icon-danger', rows: [
        ['Ban', I.Ban],
        ['CircleAlert', I.CircleAlert],
        ['ImageOff', I.ImageOff],
        ['OctagonX', I.OctagonX],
        ['ShieldX', I.ShieldX],
        ['Trash', I.Trash],
        ['TriangleAlert', I.TriangleAlert],
  ] },
]
const CONTROLS: Row[] = [
        ['ArrowLeft', I.ArrowLeft],
        ['ArrowRight', I.ArrowRight],
        ['ArrowUpRight', I.ArrowUpRight],
        ['ArrowDown', I.ArrowDown],
        ['ArrowRightToLine', I.ArrowRightToLine],
        ['Check', I.Check],
        ['ChevronDown', I.ChevronDown],
        ['ChevronLeft', I.ChevronLeft],
        ['ChevronRight', I.ChevronRight],
        ['ChevronUp', I.ChevronUp],
        ['ChevronsDown', I.ChevronsDown],
        ['ChevronsUp', I.ChevronsUp],
        ['ChevronsUpDown', I.ChevronsUpDown],
        ['Circle', I.Circle],
        ['Copy', I.Copy],
        ['ExternalLink', I.ExternalLink],
        ['GripVertical', I.GripVertical],
        ['LoaderCircle', I.LoaderCircle],
        ['Menu', I.Menu],
        ['Minus', I.Minus],
        ['MoreHorizontal', I.MoreHorizontal],
        ['PanelLeftClose', I.PanelLeftClose],
        ['PanelLeftOpen', I.PanelLeftOpen],
        ['PanelRightClose', I.PanelRightClose],
        ['PanelRightOpen', I.PanelRightOpen],
        ['Pause', I.Pause],
        ['Play', I.Play],
        ['Plus', I.Plus],
        ['Radio', I.Radio],
        ['RotateCcw', I.RotateCcw],
        ['RotateCw', I.RotateCw],
        ['Save', I.Save],
        ['Search', I.Search],
        ['SkipBack', I.SkipBack],
        ['SkipForward', I.SkipForward],
        ['Square', I.Square],
        ['X', I.X],
        ['Brain', I.Brain],
        ['CheckCheck', I.CheckCheck],
        ['Paperclip', I.Paperclip],
        ['MessageCircleQuestion', I.MessageCircleQuestion],
        ['ListVideo', I.ListVideo],
        ['SquareTerminal', I.SquareTerminal],
        ['CircleDashed', I.CircleDashed],
        ['Hand', I.Hand],
        ['Lock', I.Lock],
        ['ShieldCheck', I.ShieldCheck],
        ['ShieldQuestionMark', I.ShieldQuestionMark],
]

export function IconSheet() {
  return (
    <main className="mx-auto max-w-6xl p-6">
      <h1 className="mb-4 text-base font-semibold">图标总表</h1>
      {GROUPS.map((group) => <Board key={group.title} title={group.title} rows={group.rows} />)}
      <Board title="line 控件" rows={CONTROLS} />
    </main>
  )
}
