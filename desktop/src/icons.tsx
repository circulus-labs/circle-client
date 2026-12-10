// Inline SVG icons. Stroke icons take their color from CSS (currentColor).

export const GearIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
    <path
      fill="currentColor"
      d="M12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7Zm7.43-2.53c.04-.32.07-.64.07-.97s-.03-.66-.07-1l2.11-1.63a.5.5 0 0 0 .12-.64l-2-3.46a.5.5 0 0 0-.61-.22l-2.49 1a7.3 7.3 0 0 0-1.69-.98l-.38-2.65A.49.49 0 0 0 14 2h-4a.49.49 0 0 0-.49.42l-.38 2.65c-.61.25-1.17.58-1.69.98l-2.49-1a.5.5 0 0 0-.61.22l-2 3.46a.49.49 0 0 0 .12.64L4.57 11c-.04.34-.07.67-.07 1s.03.65.07.97l-2.11 1.66a.49.49 0 0 0-.12.64l2 3.46c.12.22.39.3.61.22l2.49-1.01c.52.4 1.08.73 1.69.98l.38 2.65c.04.24.25.42.49.42h4c.24 0 .45-.18.49-.42l.38-2.65c.61-.25 1.17-.58 1.69-.98l2.49 1.01c.22.08.49 0 .61-.22l2-3.46a.5.5 0 0 0-.12-.64l-2.11-1.66Z"
    />
  </svg>
)

export const PlusIcon = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
)

export const ArrowUpIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" />
  </svg>
)

export const ArrowDownIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
    <path d="M12 5v14M5.5 12.5 12 19l6.5-6.5" />
  </svg>
)

export const StopIcon = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
    <rect x="6" y="6" width="12" height="12" rx="3" fill="currentColor" />
  </svg>
)

export const CloseIcon = ({ size = 16 }: { size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
)

export const SmallCloseIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M7.5 7.5l9 9M16.5 7.5l-9 9" />
  </svg>
)

export const UploadIcon = () => (
  <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
    <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" />
  </svg>
)

export const DocIcon = () => (
  <svg viewBox="0 0 32 32" aria-hidden="true">
    <path d="M10 4.5h9.5L25.5 10.5V25a2.5 2.5 0 0 1-2.5 2.5H10A2.5 2.5 0 0 1 7.5 25V7A2.5 2.5 0 0 1 10 4.5Z" />
    <path d="M19.5 4.5v6h6" />
  </svg>
)

export const BackIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
    <path d="m14.5 6-6 6 6 6" />
  </svg>
)

/** Two lines: opens the drawer on phones. */
export const MenuIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="22" height="22" aria-hidden="true">
    <path d="M4.5 9h15M4.5 15h15" />
  </svg>
)

export const MoreIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="5" cy="12" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="19" cy="12" r="1.6" />
  </svg>
)

export const SearchIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16 16 4.5 4.5" />
  </svg>
)

export const NavIcons = {
  general: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
    </svg>
  ),
  models: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="2.5" />
      <path d="M9.5 2.5v3.5M14.5 2.5v3.5M9.5 18v3.5M14.5 18v3.5M2.5 9.5H6M2.5 14.5H6M18 9.5h3.5M18 14.5h3.5" />
      <path d="M10 10h4v4h-4z" />
    </svg>
  ),
  context: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3.5 21 8l-9 4.5L3 8l9-4.5Z" />
      <path d="m3 12 9 4.5 9-4.5" />
      <path d="m3 16 9 4.5 9-4.5" />
    </svg>
  ),
  connectors: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
    </svg>
  ),
  plugins: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 4.5a2 2 0 0 1 4 0V6h3.5A1.5 1.5 0 0 1 18 7.5V11h1.5a2 2 0 0 1 0 4H18v3.5a1.5 1.5 0 0 1-1.5 1.5H13v-1.5a2 2 0 0 0-4 0V20H5.5A1.5 1.5 0 0 1 4 18.5V15h1.5a2 2 0 0 0 0-4H4V7.5A1.5 1.5 0 0 1 5.5 6H9V4.5Z" />
    </svg>
  ),
  permissions: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3 5 6v5c0 4.4 3 8.3 7 9.5 4-1.2 7-5.1 7-9.5V6l-7-3Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  ),
  secrets: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="8" cy="15" r="4.5" />
      <path d="m11.3 11.7 8.2-8.2M16.5 6.5l2.5 2.5M14 9l2 2" />
    </svg>
  ),
  browser: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2.5" y="4" width="19" height="16" rx="2.5" />
      <path d="M2.5 8.5h19M6 6.25h.01M8.5 6.25h.01" />
    </svg>
  ),
  notifications: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15L6 16.5Z" />
      <path d="M10 21h4" />
    </svg>
  ),
  devices: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2.5" y="4.5" width="14" height="10" rx="1.5" />
      <path d="M6 18.5h7" />
      <rect x="15.5" y="9.5" width="6" height="10" rx="1.5" />
    </svg>
  ),
  signOut: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" />
      <path d="M10 16 6 12l4-4" />
      <path d="M6 12h10" />
    </svg>
  ),
}

export const ConnectorIcon = ({ id }: { id: string }) => (
  <span className="conn-icon">
    {id === 'gmail' ? (
      // Google's Gmail logo (2020), used as-is to say "connects to Gmail", per Google's brand rules.
      <svg viewBox="-12 -44 280 280" aria-hidden="true">
        <path fill="#4285F4" d="M58.182 192.05V93.14L27.507 65.077 0 49.504v125.091c0 9.658 7.825 17.455 17.455 17.455h40.727Z" />
        <path fill="#34A853" d="M197.818 192.05h40.727c9.659 0 17.455-7.826 17.455-17.455V49.505l-31.156 17.837-27.026 25.798v98.91Z" />
        <path fill="#EA4335" d="m58.182 93.14-4.174-38.647 4.174-36.989L128 69.868l69.818-52.364 4.669 34.992-4.669 40.644L128 145.504z" />
        <path fill="#FBBC04" d="M197.818 17.504V93.14L256 49.504V26.231c0-21.585-24.64-33.89-41.89-20.945l-16.292 12.218Z" />
        <path fill="#C5221F" d="M0 49.504l26.759 20.07L58.182 93.14V17.504L41.89 5.286C24.61-7.66 0 4.646 0 26.23v23.273Z" />
      </svg>
    ) : MONOGRAMS[id] ? (
      // A plain monogram, not the service's logo.
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <rect x="3" y="3" width="26" height="26" rx="7" fill={MONOGRAMS[id]![1]} />
        <text x="16" y="21" textAnchor="middle" fontSize={MONOGRAMS[id]![0].length > 1 ? 11 : 15} fontWeight="700" fill="#fff" fontFamily="system-ui, sans-serif">
          {MONOGRAMS[id]![0]}
        </text>
      </svg>
    ) : (
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <rect x="6" y="6" width="20" height="20" rx="5" fill="none" stroke="#80868b" strokeWidth="2" />
      </svg>
    )}
  </span>
)

const MONOGRAMS: Record<string, [string, string]> = {
  github: ['GH', '#24292f'],
  notion: ['N', '#37352f'],
  huggingface: ['HF', '#e8a317'],
}

/**
 * The Circle mark: a disc drawn only by its highlight (upper left) and its shadow (lower
 * right). Colors come from --mark-light / --mark-shadow, so it is D1 on light and D2 on dark.
 */
export const Logo = ({ className = 'logo' }: { className?: string }) => (
  <svg className={className} viewBox="0 0 120 120" aria-hidden="true">
    <path className="mark-shadow" d="M35.72 89.23 A38 38 0 1 0 89.23 35.72 A38 38 0 0 1 35.72 89.23 Z" />
    <path className="mark-light" d="M89.23 35.72 A38 38 0 1 0 35.72 89.23 A38 38 0 0 1 89.23 35.72 Z" />
  </svg>
)

/** Sidebar and reminder icons: 24-unit strokes in currentColor (styled by .stroke-icon). */
export const PanelIcons = {
  chat: (
    <svg viewBox="0 0 24 24" className="stroke-icon" aria-hidden="true">
      <path d="M12 3.5c4.97 0 9 3.36 9 7.5s-4.03 7.5-9 7.5c-.98 0-1.92-.13-2.8-.37L4.5 20l1.06-3.7C4.07 14.97 3 13.08 3 11c0-4.14 4.03-7.5 9-7.5Z" />
    </svg>
  ),
  reminders: (
    <svg viewBox="0 0 24 24" className="stroke-icon" aria-hidden="true">
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
      <path d="m8 12.2 2.7 2.7L16 9.4" />
    </svg>
  ),
  tasks: (
    <svg viewBox="0 0 24 24" className="stroke-icon" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
      <path d="M17.5 3.5 20.5 6.5" />
    </svg>
  ),
  papers: (
    <svg viewBox="0 0 24 24" className="stroke-icon" aria-hidden="true">
      <path d="M5 4.5h9.5L19 9v10.5H5z" />
      <path d="M14.5 4.5V9H19" />
      <path d="M8.5 13h7M8.5 16.5h4.5" />
    </svg>
  ),
  feeds: (
    <svg viewBox="0 0 24 24" className="stroke-icon" aria-hidden="true">
      <rect x="3.5" y="3.5" width="7.5" height="10" rx="2" />
      <rect x="13" y="3.5" width="7.5" height="6" rx="2" />
      <rect x="3.5" y="15.5" width="7.5" height="5" rx="2" />
      <rect x="13" y="11.5" width="7.5" height="9" rx="2" />
    </svg>
  ),
  browser: (
    <svg viewBox="0 0 24 24" className="stroke-icon" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5S9.6 5.9 12 3.5Z" />
    </svg>
  ),
  settings: (
    <svg viewBox="0 0 24 24" className="stroke-icon" aria-hidden="true">
      <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="10" cy="17" r="2" />
    </svg>
  ),
}

export const CheckIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="14" height="14" aria-hidden="true">
    <path d="m6 12.5 4 4 8-9" />
  </svg>
)

export const ClockIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="14" height="14" aria-hidden="true">
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </svg>
)

export const MailIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="14" height="14" aria-hidden="true">
    <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
    <path d="m4.5 7 7.5 6 7.5-6" />
  </svg>
)

export const CalendarIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="14" height="14" aria-hidden="true">
    <rect x="3.5" y="5" width="17" height="15.5" rx="3" />
    <path d="M3.5 10h17M8 3v4M16 3v4" />
  </svg>
)

export const TrashIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="16" height="16" aria-hidden="true">
    <path d="M4.5 7h15M10 4h4M6.5 7l1 12.5A1.5 1.5 0 0 0 9 21h6a1.5 1.5 0 0 0 1.5-1.5l1-12.5M10 11v6M14 11v6" />
  </svg>
)

export const ChevronIcon = ({ open }: { open: boolean }) => (
  <svg viewBox="0 0 24 24" className="stroke-icon chevron" data-open={open} width="14" height="14" aria-hidden="true">
    <path d="m9 6 6 6-6 6" />
  </svg>
)

export const GlobeIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="18" height="18" aria-hidden="true">
    <circle cx="12" cy="12" r="8.5" />
    <path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5S9.6 5.9 12 3.5Z" />
  </svg>
)

/** A shield with a lock: the user's saved logins. */
export const VaultIcon = ({ size = 22 }: { size?: number }) => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width={size} height={size} aria-hidden="true">
    <path d="M12 3 5 6v5c0 4.4 3 8.3 7 9.5 4-1.2 7-5.1 7-9.5V6l-7-3Z" />
    <rect x="9.25" y="11" width="5.5" height="4.5" rx="1" />
    <path d="M10.5 11V9.6a1.5 1.5 0 0 1 3 0V11" />
  </svg>
)

export const EyeIcon = ({ off = false }: { off?: boolean }) => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="18" height="18" aria-hidden="true">
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
    <circle cx="12" cy="12" r="3" />
    {off && <path d="M4 4l16 16" />}
  </svg>
)

export const HeartIcon = ({ filled = false }: { filled?: boolean }) => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="16" height="16" aria-hidden="true">
    <path d="M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10Z" fill={filled ? 'currentColor' : 'none'} />
  </svg>
)

export const RefreshIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="16" height="16" aria-hidden="true">
    <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4" />
  </svg>
)

export const DiscussIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="16" height="16" aria-hidden="true">
    <path d="M12 4.5c4.4 0 8 2.9 8 6.5s-3.6 6.5-8 6.5c-.9 0-1.7-.1-2.5-.3L5 19l.9-3.2C4.7 14.6 4 12.9 4 11c0-3.6 3.6-6.5 8-6.5Z" />
  </svg>
)

export const HideIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="16" height="16" aria-hidden="true">
    <path d="M4 12s3-5.5 8-5.5S20 12 20 12s-3 5.5-8 5.5S4 12 4 12Z" />
    <circle cx="12" cy="12" r="2.3" />
    <path d="m5 19 14-14" />
  </svg>
)

export const PlayIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="14" height="14" aria-hidden="true">
    <path d="M8 5.5v13l10.5-6.5z" />
  </svg>
)

export const RepeatIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="14" height="14" aria-hidden="true">
    <path d="M4.5 11V9.5a3 3 0 0 1 3-3h11M15.5 3.5l3 3-3 3M19.5 13v1.5a3 3 0 0 1-3 3h-11M8.5 20.5l-3-3 3-3" />
  </svg>
)

/** Four-point spark: something the agent does by itself (a scheduled task, a subagent). */
export const SparkIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="14" height="14" aria-hidden="true">
    <path d="M12 3.5c.6 4.3 2.2 5.9 6.5 6.5-4.3.6-5.9 2.2-6.5 6.5-.6-4.3-2.2-5.9-6.5-6.5 4.3-.6 5.9-2.2 6.5-6.5Z" />
    <path d="M18.5 15.5c.3 1.7.8 2.2 2.5 2.5-1.7.3-2.2.8-2.5 2.5-.3-1.7-.8-2.2-2.5-2.5 1.7-.3 2.2-.8 2.5-2.5Z" />
  </svg>
)

/** Curved arrow back: reply to a message. */
export const ReplyIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="18" height="18" aria-hidden="true">
    <path d="M9.5 6 4 11.5 9.5 17M4.5 11.5H14a6 6 0 0 1 6 6V19" />
  </svg>
)

export const CopyIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="18" height="18" aria-hidden="true">
    <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" />
    <path d="M15.5 8.5V6.5A2 2 0 0 0 13.5 4.5h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" />
  </svg>
)

export const SmileIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="18" height="18" aria-hidden="true">
    <circle cx="12" cy="12" r="8.5" />
    <path d="M8.5 14.2a4.3 4.3 0 0 0 7 0" />
    <circle cx="9.2" cy="10" r="0.6" fill="currentColor" />
    <circle cx="14.8" cy="10" r="0.6" fill="currentColor" />
  </svg>
)

/** Angle brackets: the raw text a message was written in. */
export const SourceIcon = () => (
  <svg viewBox="0 0 24 24" className="stroke-icon" width="18" height="18" aria-hidden="true">
    <path d="m8.5 7.5-5 4.5 5 4.5M15.5 7.5l5 4.5-5 4.5M13.5 5l-3 14" />
  </svg>
)
