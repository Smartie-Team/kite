import {
  Archive, ArchiveRestore, AtSign, BarChart3, BatteryLow, Bell, BellOff, Bold, Bookmark, Calendar, Camera, Captions, Check, CheckCheck, ChevronDown,
  ChevronLeft, ChevronRight, ChevronUp, CircleAlert, CircleCheck, Clock, Code, Copy, Crop, CornerUpLeft, CornerUpRight, Database, Download, EllipsisVertical, GripHorizontal,
  Eye, EyeOff, File, Flag, Folder, Forward, Globe, Hash, Image, Inbox, Info, Italic, KeyRound, Keyboard, Laptop, Link, Lock, LogOut, MapPin, Maximize2, Megaphone,
  Menu, MessageCircle, MessageSquareReply, MessagesSquare, Mic, MicOff, Minimize2, Monitor, Moon, MoveRight, Music, Palette, Paperclip, Pause, Pencil, Phone, PhoneOff, Pin,
  PinOff, Play, Plus, QrCode, Quote, RefreshCw, RotateCw, Search, SendHorizontal, Settings, Share, Shield, ShieldCheck, Smile, Sparkles, SquarePen, Star, Sticker,
  Strikethrough, SwitchCamera, Timer, Trash2, User, UserPlus, Users, Video, VideoOff, Volume2, X, type LucideIcon,
  Delete, Fingerprint, Redo2, ScanFace, Undo2,
} from "lucide-react";

const ICONS = {
  archive: Archive, unarchive: ArchiveRestore, at: AtSign, poll: BarChart3, battery: BatteryLow, bell: Bell, mute: BellOff, bold: Bold, bookmark: Bookmark,
  calendar: Calendar, camera: Camera, captions: Captions, check: Check, checks: CheckCheck, down: ChevronDown, back: ChevronLeft, right: ChevronRight, up: ChevronUp,
  alert: CircleAlert, ok: CircleCheck, clock: Clock, code: Code, copy: Copy, crop: Crop, reply: CornerUpLeft, forward: CornerUpRight, database: Database, download: Download,
  more: EllipsisVertical, grip: GripHorizontal, eye: Eye, "eye-off": EyeOff, file: File, flag: Flag, folder: Folder, forwarded: Forward, globe: Globe, hash: Hash, image: Image,
  backspace: Delete, face: ScanFace, finger: Fingerprint, undo: Undo2, redo: Redo2, info: Info, italic: Italic, key: KeyRound, keyboard: Keyboard, laptop: Laptop, link: Link, lock: Lock, logout: LogOut, pinmap: MapPin, maximize: Maximize2,
  channel: Megaphone, menu: Menu, chat: MessageCircle, chats: MessagesSquare, inbox: Inbox, threads: MessageSquareReply, mic: Mic, "mic-off": MicOff, minimize: Minimize2, screen: Monitor, moon: Moon, move: MoveRight,
  music: Music, palette: Palette, attach: Paperclip, pause: Pause, edit: Pencil, phone: Phone, "phone-off": PhoneOff, pin: Pin, unpin: PinOff, play: Play,
  plus: Plus, qr: QrCode, quote: Quote, refresh: RefreshCw, rotate: RotateCw, search: Search, send: SendHorizontal, settings: Settings, share: Share,
  shield: Shield, "shield-ok": ShieldCheck, smile: Smile, sparkles: Sparkles, compose: SquarePen, star: Star, sticker: Sticker, strike: Strikethrough, flip: SwitchCamera,
  timer: Timer, trash: Trash2, user: User, "user-plus": UserPlus, users: Users, video: Video, "video-off": VideoOff, volume: Volume2, close: X,
} satisfies Record<string, LucideIcon>;
export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 22, stroke = 1.9, className }: { name: IconName; size?: number; stroke?: number; className?: string }) {
  const C = ICONS[name];
  return <C size={size} strokeWidth={stroke} className={className} aria-hidden />;
}
