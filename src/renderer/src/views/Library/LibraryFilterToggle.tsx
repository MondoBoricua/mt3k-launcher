import type { ReactNode } from 'react'

interface LibraryFilterToggleProps {
  pressed: boolean
  title: string
  detail: string
  description: string
  icon: ReactNode
  onToggle: () => void
}

/** Switch-style chip used in the Library filter row. */
export function LibraryFilterToggle({
  pressed,
  title,
  detail,
  description,
  icon,
  onToggle
}: LibraryFilterToggleProps) {
  return (
    <button
      data-focusable
      type="button"
      aria-pressed={pressed}
      aria-label={`${title}. ${description}`}
      title={description}
      onClick={onToggle}
      className={`flex h-[3.05rem] w-full items-center gap-2.5 rounded-xl border px-3.5 text-left transition-colors sm:w-auto ${
        pressed
          ? 'border-accent/35 bg-accent/10 text-white'
          : 'border-white/[0.08] bg-white/[0.035] text-white/55 hover:bg-white/[0.07] hover:text-white'
      }`}
    >
      <span className={pressed ? 'text-accent' : 'text-white/45'}>{icon}</span>
      <span className="min-w-0">
        <span className="block text-xs font-bold">{title}</span>
        <span className="block text-[10px] text-white/45">{detail}</span>
      </span>
      <span
        aria-hidden="true"
        className={`relative ml-auto h-5 w-9 rounded-full transition-colors ${
          pressed ? 'bg-accent' : 'bg-white/15'
        }`}
      >
        <span
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
            pressed ? 'translate-x-[1.125rem]' : 'translate-x-0.5'
          }`}
        />
      </span>
    </button>
  )
}
