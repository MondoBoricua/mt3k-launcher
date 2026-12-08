import { isThemeId, type ThemeId } from '../shared/ipc'

export function migrateMt3kTheme(
  storedTheme: unknown,
  migration: unknown
): { theme: ThemeId; mt3kThemeMigration: 1 } {
  const theme = isThemeId(storedTheme) && (storedTheme !== 'midnight' || migration === 1)
    ? storedTheme
    : 'mt3k'
  return { theme, mt3kThemeMigration: 1 }
}
