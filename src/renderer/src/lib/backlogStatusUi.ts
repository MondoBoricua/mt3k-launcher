import { Ban, Bookmark, CheckCircle2, Clock, Play, type LucideIcon } from 'lucide-react'
import type { GameBacklogStatus } from '@shared/gameBacklog'
import type { TranslationKey } from '@renderer/i18n/translations'

/** Presentation order for the status editor: the natural play lifecycle. */
export const BACKLOG_STATUS_ORDER: readonly GameBacklogStatus[] = [
  'backlog',
  'playing',
  'completed',
  'abandoned',
  'later'
]

export interface BacklogStatusPresentation {
  status: GameBacklogStatus
  icon: LucideIcon
  labelKey: TranslationKey
}

const STATUS_PRESENTATION: Record<GameBacklogStatus, BacklogStatusPresentation> = {
  backlog: { status: 'backlog', icon: Bookmark, labelKey: 'backlog.status.backlog' },
  playing: { status: 'playing', icon: Play, labelKey: 'backlog.status.playing' },
  completed: { status: 'completed', icon: CheckCircle2, labelKey: 'backlog.status.completed' },
  abandoned: { status: 'abandoned', icon: Ban, labelKey: 'backlog.status.abandoned' },
  later: { status: 'later', icon: Clock, labelKey: 'backlog.status.later' }
}

export function backlogStatusPresentation(
  status: GameBacklogStatus
): BacklogStatusPresentation {
  return STATUS_PRESENTATION[status]
}

export function backlogStatusEntries(): readonly BacklogStatusPresentation[] {
  return BACKLOG_STATUS_ORDER.map((status) => STATUS_PRESENTATION[status])
}
